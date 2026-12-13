"""Small, structured traces for an explicit set of Spoon HTTP operations."""
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from datetime import datetime, timezone
import logging
import re
from threading import Lock
from time import monotonic
from urllib.parse import urlsplit
from uuid import uuid4

MAX_STEPS = 32
MAX_ROWS = 1000
RETENTION_SECONDS = 7 * 86400
MAX_LIST = 100

ROUTES = {
    ("POST", "/api/login"), ("POST", "/api/logout"),
    ("POST", "/api/devices"), ("GET", "/download/extension.zip"),
}
MAX_ACTIVE = 32
DEVICE_DOWNLOAD = re.compile(r"/download/devices/[1-9][0-9]{0,17}/extension\.zip")
DEVICE_ITEM = re.compile(r"/api/devices/([1-9][0-9]{0,17})")
TRACE_PATH = re.compile(r"/api/traces/([0-9a-f]{32})")
PHASES = {
    "http.decode": ("Decode the JSON request.", "Accepted a JSON object.", {}),
    "auth.access": ("Check the panel session.", "Finished checking access.", {"valid": bool}),
    "auth.verify_credentials": ("Verify the supplied credentials.", "Finished credential verification.", {"valid": bool}),
    "auth.session": ("Apply the session operation.", "Finished applying the session operation.", {}),
    "devices.create": ("Validate and register a device.", "Finished processing device registration.", {"created": bool, "status": int}),
    "devices.delete": ("Remove the device and revoke its connection.", "Finished processing device removal.",
                       {"removed": bool, "socket_closed": bool}),
    "devices.package_config": ("Look up the registered device for packaging.", "Finished looking up the device.", {"matched": bool}),
    "extension.build": ("Build an extension ZIP.", "Built the ZIP in memory.", {"bytes": int}),
}
PHASE_INPUTS = {"auth.session": {"operation": {"sign_in", "sign_out"}},
                "extension.build": {"kind": {"generic", "device"}}}
OUTCOMES = {"ok", "rejected", "failed", "client_disconnected"}
REASON_MESSAGES = {
    "device_delete_missing": "The requested device was not found. Nothing was removed.",
    "device_delete_unavailable": "The device could not be removed at this time.",
    "device_not_found": "The requested device was not found. No device ZIP was built.",
    "invalid_credentials": "The supplied credentials were rejected.",
    "login_rate_limited": "Sign-in is temporarily limited after too many recent attempts.",
    "session_required": "This operation needs a valid panel session.",
    "invalid_json": "The request body was not an accepted JSON object.",
    "invalid_device_name": "A valid device name is required.",
    "duplicate_device_name": "A device with that name already exists.",
    "origin_mismatch": "The request origin did not match the panel host.",
    "unsupported_content_type": "The operation accepts JSON requests only.",
}
REASONS = REASON_MESSAGES.keys()
CURRENT = ContextVar("spoon_request_trace", default=None)
LOG = logging.getLogger(__name__)


def safe_route(method, target):
    try:
        path = urlsplit(target).path
    except ValueError:
        return None
    if (method, path) in ROUTES:
        return path
    if method == "DELETE" and DEVICE_ITEM.fullmatch(path):
        return "/api/devices/{id}"
    if method == "GET" and DEVICE_DOWNLOAD.fullmatch(path):
        return "/download/devices/{id}/extension.zip"
    return None


def current_trace():
    return CURRENT.get()


def trace_reason(reason):
    # Call sites choose from fixed diagnostic codes, never from input or exceptions.
    trace = current_trace()
    if trace is not None and reason in REASONS:
        trace.add("request.reason", reason, message=REASON_MESSAGES[reason])


def _noop_result(**values):
    pass


@contextmanager
def span(name, **inputs):
    """Record only explicitly permitted input labels and typed observed results."""
    trace = current_trace()
    if trace is None or name not in PHASES:
        yield _noop_result
        return
    opening, completed, outputs = PHASES[name]
    allowed = PHASE_INPUTS.get(name, {})
    safe_inputs = {key: value for key, value in inputs.items()
                   if type(value) is str and value in allowed.get(key, ())}
    result = {}

    def record_result(**values):
        for key, value in values.items():
            if type(value) is outputs.get(key) and (type(value) is bool or 0 <= value <= 2**53 - 1):
                result[key] = value

    trace.add(name + ".start", message=opening, inputs=safe_inputs)
    try:
        yield record_result
    except Exception:
        trace.add(name + ".end", "failed", message="The operation stopped before returning a result.")
        raise
    else:
        trace.add(name + ".end", "ok", message=completed, outputs=result)


class RequestTrace:
    def __init__(self, method, route):
        self.id = uuid4().hex
        self.method, self.route = method, route
        self.started_at = datetime.now(timezone.utc)
        self.start = monotonic()
        self.status = None
        self.steps = []
        self.lock = Lock()
        self.add("request.start", message="Received a request on a tracked route.",
                 inputs={"method": method, "route": route})

    def elapsed(self):
        return round((monotonic() - self.start) * 1000)

    def add(self, name, detail=None, *, terminal=False, message=None, inputs=None, outputs=None):
        with self.lock:
            if len(self.steps) >= MAX_STEPS - (not terminal):
                return
            step = {"name": name, "elapsed_ms": self.elapsed()}
            if detail in OUTCOMES or detail in REASONS:
                step["detail"] = detail
            if message:
                step["message"] = message
            if inputs:
                step["input"] = inputs.copy()
            if outputs:
                step["output"] = outputs.copy()
            self.steps.append(step)

    def running(self, *, detail=False):
        with self.lock:
            row = {
                "id": self.id, "method": self.method, "route": self.route, "status": None,
                "duration_ms": None, "started_at": self.started_at.isoformat(timespec="milliseconds"),
            }
            if detail:
                row["steps"] = list(self.steps)
            else:
                row["steps_count"] = len(self.steps)
            return row

    def finish(self, status, outcome):
        self.add("request.response" if outcome == "ok" else "request.failure",
                 outcome, terminal=True, outputs={"status": status},
                 message={"ok": "Finished handling the HTTP response.",
                          "rejected": "The request was rejected.",
                          "failed": "The request did not complete normally.",
                          "client_disconnected": "The connection closed before handling finished."}[outcome])
        return {
            "id": self.id, "method": self.method, "route": self.route, "status": status,
            "duration_ms": self.steps[-1]["elapsed_ms"],
            "started_at": self.started_at.isoformat(timespec="milliseconds"),
            "started_epoch": self.started_at.timestamp(), "steps": self.steps,
        }


class Traces:
    def __init__(self, database, *, max_rows=MAX_ROWS, retention_seconds=RETENTION_SECONDS):
        self.database = database
        self.max_rows = max_rows
        self.retention_seconds = retention_seconds
        self.lock = Lock()
        self.active = {}

    def request(self, method, target):
        route = safe_route(method, target)
        return self._record(method, route) if route else nullcontext()

    @contextmanager
    def _record(self, method, route):
        trace = RequestTrace(method, route)
        with self.lock:
            if len(self.active) < MAX_ACTIVE:
                self.active[trace.id] = trace
        token = CURRENT.set(trace)
        outcome = "ok"
        try:
            yield
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            outcome = "client_disconnected"
            raise
        except Exception:
            outcome = "failed"
            raise
        finally:
            CURRENT.reset(token)
            status = trace.status or (499 if outcome == "client_disconnected" else 500)
            if outcome == "ok" and status >= 400:
                outcome = "rejected" if status < 500 else "failed"
            entry = trace.finish(status, outcome)
            try:
                self.database.save_trace(entry, retention=self.retention_seconds, max_rows=self.max_rows)
            except Exception:
                # A trace storage problem must never change the request result.
                LOG.warning("Could not save request trace %s", trace.id)
            finally:
                with self.lock:
                    self.active.pop(trace.id, None)

    def list(self, limit):
        with self.lock:
            running = list(self.active.values())
        rows = self.database.list_traces(limit, retention=self.retention_seconds)
        by_id = {trace.id: trace.running() for trace in running}
        by_id.update((row["id"], row) for row in rows)
        return sorted(by_id.values(), key=lambda row: (row["started_at"], row["id"]), reverse=True)[:limit]

    def get(self, trace_id):
        row = self.database.get_trace(trace_id, retention=self.retention_seconds)
        if row is not None:
            return row
        with self.lock:
            trace = self.active.get(trace_id)
        return trace.running(detail=True) if trace else None
