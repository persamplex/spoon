import json
from contextlib import nullcontext
from sqlite3 import Error as SQLiteError
from connection import PATH as DEVICE_SOCKET_PATH
from io import BytesIO
from live_reload import LiveReload
from playground import plain, valid_id
from openai_api import path_matches as openai_path, safe_log_path as openai_log_path
from urllib.parse import parse_qs, urlsplit, unquote
import posixpath
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from tracing import DEVICE_ITEM, MAX_LIST, TRACE_PATH, current_trace, span, trace_reason


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == DEVICE_SOCKET_PATH:
            self.protocol_version = "HTTP/1.1"
            self.server.connections.handle(self)
        else:
            with self.track_request():
                super().do_GET()

    def track_request(self):
        traces = self.server.traces
        return traces.request(self.command, self.path) if traces else nullcontext()

    def send_response(self, code, message=None):
        super().send_response(code, message)
        trace = current_trace()
        if trace is not None:
            trace.status = code
            self.send_header("X-Trace-ID", trace.id)

    def log_request(self, code="-", size="-"):
        trace = current_trace()
        path = getattr(self, "path", "").split("?", 1)[0]
        if openai_path(path):
            self.log_message('"%s %s" %s %s', self.command, openai_log_path(path), code, size)
            return
        if trace is not None:
            self.log_message('"%s %s" %s %s trace=%s', trace.method, trace.route, code, size, trace.id)
        elif getattr(self, "path", "").split("?", 1)[0].split("/")[1:3] == ["api", "traces"]:
            self.log_message('"%s /api/traces" %s %s', self.command, code, size)
        elif self.command == "DELETE":
            self.log_message('"DELETE [unmatched route]" %s %s', code, size)
        else:
            super().log_request(code, size)

    def list_directory(self, path):
        self.send_error(404)
        return None

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def openai_response(self, path):
        if not self.server.openai_api or not openai_path(path):
            return None
        status, payload = self.server.openai_api.handle(self, path)
        return self.json_response(status, payload)

    def do_POST(self):
        with self.track_request():
            response = self.openai_response(self.path.split("?", 1)[0])
            if response is not None:
                self.wfile.write(response.getvalue())
                return
            self.post_json()

    def _same_panel_origin(self):
        origin = self.headers.get("Origin")
        if origin and origin != "https://" + self.headers.get("Host", ""):
            trace_reason("origin_mismatch")
            self.send_error(403)
            return False
        return True

    def do_DELETE(self):
        with self.track_request():
            response = self.openai_response(self.path.split("?", 1)[0])
            if response is not None:
                self.wfile.write(response.getvalue())
                return
            match = DEVICE_ITEM.fullmatch(self.path)
            if not match:
                self.send_error(404)
                return
            if not self._same_panel_origin():
                return
            cookie = self.headers.get("Cookie")
            with span("auth.access") as result:
                valid = self.server.routes.sessions.valid(cookie)
                result(valid=bool(valid))
            if not valid:
                trace_reason("session_required")
                self.wfile.write(self.json_response(401, {"error": "Unauthorized"}).getvalue())
                return
            try:
                with span("devices.delete") as result:
                    removed, socket_closed = self.server.connections.revoke(
                        int(match.group(1)), self.server.routes.devices.delete
                    )
                    result(removed=removed, socket_closed=socket_closed)
            except SQLiteError:
                trace_reason("device_delete_unavailable")
                self.wfile.write(self.json_response(503, {"error": "Device removal unavailable"}).getvalue())
                return
            if not removed:
                trace_reason("device_delete_missing")
                self.wfile.write(self.json_response(404, {"error": "Device not found"}).getvalue())
                return
            self.send_response(204)
            self.end_headers()

    def post_json(self):
        route = urlsplit(self.path).path
        if route not in ("/api/login", "/api/logout", "/api/devices", "/api/playground"):
            self.send_error(404)
            return
        if route == "/api/playground" and self.headers.get("Origin") != "https://" + self.headers.get("Host", ""):
            self.send_error(403)
            return
        if not self._same_panel_origin():
            return
        if self.headers.get("Content-Type", "").split(";")[0] != "application/json":
            trace_reason("unsupported_content_type")
            self.send_error(415)
            return
        try:
            with span("http.decode"):
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 4096:
                    raise ValueError()
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict):
                    raise ValueError()
        except (ValueError, UnicodeError):
            trace_reason("invalid_json")
            self.send_error(400)
            return
        cookie = self.headers.get("Cookie")
        if route == "/api/devices":
            with span("auth.access") as result:
                valid = self.server.routes.sessions.valid(cookie)
                result(valid=bool(valid))
            if not valid:
                trace_reason("session_required")
                self.wfile.write(self.json_response(401, {"error": "Unauthorized"}).getvalue())
                return
            with span("devices.create") as result:
                status, payload = self.server.routes.devices.create(data.get("name"))
                result(created=status == 201, status=status)
            reason = {400: "invalid_device_name", 409: "duplicate_device_name"}.get(status)
            if reason:
                trace_reason(reason)
            self.wfile.write(self.json_response(status, payload).getvalue())
            return
        if route == "/api/playground":
            sessions = self.server.routes.sessions
            if not sessions.valid(cookie):
                self.wfile.write(self.json_response(401, {"error": "Unauthorized"}).getvalue())
                return
            device = data.get("device")
            model = data.get("model")
            prompt = plain(data.get("prompt"), 600, 2400)
            if (set(data) != {"device", "model", "prompt"} or type(device) is not int or device <= 0 or not prompt
                    or not isinstance(model, dict) or set(model) != {"origin", "name"}
                    or not all(isinstance(item, str) for item in model.values())):
                self.wfile.write(self.json_response(400, {"error": "Invalid Playground request"}).getvalue())
                return
            status, payload = self.server.connections.start_playground(sessions.digest(sessions.token(cookie)), device, model, prompt)
            self.wfile.write(self.json_response(status, payload).getvalue())
            return
        if route == "/api/login":
            status, new_cookie = self.server.routes.login(data.get("password"), cookie)
        else:
            with span("auth.session", operation="sign_out"):
                status, new_cookie = 200, self.server.routes.sessions.revoke(cookie)
        self.wfile.write(self.json_response(status, {"ok": status == 200}, cookie=new_cookie).getvalue())

    def json_response(self, status, payload, *, cookie=None):
        body = json.dumps(payload).encode()
        self.send_response(status)
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        return BytesIO(body)

    def traces_response(self, query, cookie):
        if not self.server.routes.sessions.valid(cookie):
            return self.json_response(401, {"error": "Unauthorized"})
        if not self.server.traces:
            return self.json_response(503, {"error": "Tracing unavailable"})
        try:
            if self.path == "/api/traces":
                try:
                    if len(query) > 1024:
                        raise ValueError()
                    values = parse_qs(query, keep_blank_values=True, max_num_fields=8)
                    raw = values.get("limit", ["50"])
                    if len(raw) != 1 or not 1 <= int(raw[0]) <= MAX_LIST:
                        raise ValueError()
                    limit = int(raw[0])
                except ValueError:
                    return self.json_response(400, {"error": "Invalid trace limit"})
                return self.json_response(200, {"traces": self.server.traces.list(limit)})
            match = TRACE_PATH.fullmatch(self.path)
            trace = self.server.traces.get(match.group(1)) if match else None
            if trace is None:
                return self.json_response(404, {"error": "Trace not found"})
            return self.json_response(200, {"trace": trace})
        except SQLiteError:
            return self.json_response(503, {"error": "Tracing unavailable"})

    def send_head(self):
        response = self.openai_response(self.path.split("?", 1)[0])
        if response is not None:
            return response
        target = urlsplit(self.path)
        path = unquote(target.path)
        if any(part in (".", "..") for part in path.split("/")) or "\\" in path or "%" in path:
            self.send_error(404)
            return None
        self.path = "/" + posixpath.normpath(path).lstrip("/")
        if self.path == "/api/traces" or self.path.startswith("/api/traces/"):
            return self.traces_response(target.query, self.headers.get("Cookie"))
        if self.path == "/__live_reload":
            return self.json_response(200, {"revision": self.server.live_reload.revision()})
        if self.path == "/api/session":
            valid = self.server.routes.sessions.valid(self.headers.get("Cookie"))
            return self.json_response(200, {"authenticated": bool(valid)})
        if self.path.startswith("/api/playground/"):
            sessions = self.server.routes.sessions
            cookie = self.headers.get("Cookie")
            if not sessions.valid(cookie):
                return self.json_response(401, {"error": "Unauthorized"})
            job = self.path.removeprefix("/api/playground/")
            playground = self.server.connections.playground
            payload = playground.snapshot(sessions.digest(sessions.token(cookie)), job) if playground and valid_id(job) else None
            return self.json_response(200, payload) if payload else self.json_response(404, {"error": "Test not found"})
        if self.path == "/api/devices":
            if not self.server.routes.sessions.valid(self.headers.get("Cookie")):
                return self.json_response(401, {"error": "Unauthorized"})
            presence = self.server.connections.presence()
            offline = {"online": False, "ping_ms": None, "ping_at": None}
            return self.json_response(200, {"devices": [{**d, **presence.get(d["id"], offline)} for d in self.server.routes.devices.list()]})
        with span("auth.access") as result:
            redirect = self.server.routes.access(self.path, self.headers.get("Cookie"))
            result(valid=not redirect)
        if redirect:
            trace_reason("session_required")
            self.send_response(303)
            self.send_header("Location", redirect)
            self.end_headers()
            return None
        if self.path == "/api/extension":
            return self.json_response(200, {"version": self.server.routes.extension.version()})
        buffer = self.server.routes.download(self.path)
        if buffer is not None:
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            filename = "spoon-extension.zip"
            if self.path.startswith("/download/devices/"):
                filename = "spoon-device-" + self.path.split("/")[3] + ".zip"
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.send_header("Content-Length", str(buffer.tell()))
            self.end_headers()
            buffer.seek(0)
            return buffer
        self.path = self.server.routes.resolve(self.path)
        return super().send_head()


class WebServer(ThreadingHTTPServer):
    def __init__(self, address, web_root, routes, connections, *, traces=None, openai_api=None):
        self.openai_api = openai_api
        self.traces = traces
        self.connections = connections
        self.routes = routes
        self.live_reload = LiveReload(web_root)
        super().__init__(address, partial(Handler, directory=str(web_root)))
