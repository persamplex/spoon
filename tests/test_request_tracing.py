from datetime import datetime, timedelta, timezone
import http.client
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest

from test_device_connection import ROOT, Connections, Credentials, Database, Devices, ExtensionPackage, Routes, Sessions, WebServer
from tracing import MAX_STEPS, RequestTrace, Traces, span


class TestRequestTracing(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.database = Database(Path(temp.name) / "trace.db")
        self.database.initialize()
        self.traces = Traces(self.database, max_rows=5)
        password = "fixture-test-password"
        self.devices = Devices(self.database)
        self.sessions = Sessions(self.database, password)
        self.cookie = self.sessions.create().split(";", 1)[0]
        self.device = self.devices.create("Fixture")[1]
        extension = ExtensionPackage(ROOT / "extension", ROOT / "web/assets/icons")
        routes = Routes(extension, Credentials(password), self.sessions, self.devices, "wss://example.test/ws/devices")
        self.server = WebServer(("127.0.0.1", 0), ROOT / "web", routes, Connections(self.devices.verify_secret), traces=self.traces)
        worker = threading.Thread(target=self.server.serve_forever)
        worker.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)

    def call(self, method, path, *, payload=None, authenticated=True):
        headers = {"Content-Type": "application/json"}
        if authenticated:
            headers["Cookie"] = self.cookie
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            conn.request(method, path, json.dumps(payload) if payload is not None else None, headers)
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    def detail(self, trace_id):
        status, _, body = self.call("GET", "/api/traces/" + trace_id)
        self.assertEqual(status, 200)
        return json.loads(body)["trace"]

    def list(self):
        status, _, body = self.call("GET", "/api/traces?limit=50")
        self.assertEqual(status, 200)
        return json.loads(body)["traces"]

    def completed(self, trace_id):
        for _ in range(60):
            trace = self.detail(trace_id)
            if trace["status"] is not None:
                return trace
            time.sleep(.02)
        self.fail("Trace still running")

    def test_auth_failure_and_device_download_are_correlated_without_sensitive_values(self):
        password = "keep-this-test-password-out"
        status, headers, _ = self.call("POST", "/api/login?token=forbidden-query", payload={"password":password})
        self.assertEqual(status, 401)
        bad = self.completed(headers["X-Trace-ID"])
        self.assertEqual(bad["route"], "/api/login")
        self.assertEqual(bad["status"], 401)
        self.assertEqual(bad["steps"][0]["name"], "request.start")
        terminal = bad["steps"][-1]
        self.assertEqual(terminal["name"], "request.failure")
        self.assertEqual(terminal["elapsed_ms"], bad["duration_ms"])
        self.assertEqual(terminal["detail"], "rejected")
        self.assertEqual(terminal["output"], {"status": 401})
        steps = {step["name"]: step for step in bad["steps"]}
        self.assertEqual(steps["auth.verify_credentials.end"]["output"], {"valid": False})
        self.assertIn("rejected", steps["request.reason"]["message"])

        status, headers, package = self.call("GET", f"/download/devices/{self.device['id']}/extension.zip?cookie=private")
        self.assertEqual(status, 200)
        self.assertTrue(package.startswith(b"PK"))
        trace = self.completed(headers["X-Trace-ID"])
        self.assertEqual(trace["route"], "/download/devices/{id}/extension.zip")
        self.assertEqual([x["name"] for x in trace["steps"]], [
            "request.start", "auth.access.start", "auth.access.end", "devices.package_config.start",
            "devices.package_config.end", "extension.build.start", "extension.build.end", "request.response"
        ])
        self.assertEqual([x["elapsed_ms"] for x in trace["steps"]], sorted(x["elapsed_ms"] for x in trace["steps"]))
        steps = {step["name"]: step for step in trace["steps"]}
        self.assertEqual(steps["devices.package_config.end"]["output"], {"matched": True})
        self.assertEqual(steps["extension.build.start"]["input"], {"kind": "device"})
        self.assertEqual(steps["extension.build.end"]["output"], {"bytes": len(package)})
        self.assertEqual(steps["request.response"]["output"], {"status": 200})
        self.assertTrue(all(step.get("message") for step in trace["steps"]))
        self.assertEqual(datetime.fromisoformat(trace["started_at"]).utcoffset(), timedelta())
        self.assertEqual(len(self.list()), 2)
        serialized = json.dumps([bad, trace])
        for value in (password, "forbidden-query", "private", self.cookie, "secret", "Fixture"):
            self.assertNotIn(value, serialized)

    def test_unavailable_device_has_explicit_reason(self):
        missing = "999999999999999999"
        status, headers, _ = self.call("GET", f"/download/devices/{missing}/extension.zip")
        self.assertEqual(status, 404)
        trace = self.completed(headers["X-Trace-ID"])
        self.assertEqual(trace["steps"][-2]["name"], "request.reason")
        self.assertEqual(trace["steps"][-2]["detail"], "device_not_found")
        self.assertNotIn(missing, json.dumps(trace))
        steps = {step["name"]: step for step in trace["steps"]}
        self.assertEqual(steps["devices.package_config.end"]["output"], {"matched": False})
        self.assertNotIn("extension.build.start", steps)

    def test_device_registration_projection_and_legacy_steps(self):
        for expected, created in ((201, True), (409, False)):
            status, headers, _ = self.call("POST", "/api/devices", payload={"name": "User-visible name"})
            self.assertEqual(status, expected)
            trace = self.completed(headers["X-Trace-ID"])
            steps = {step["name"]: step for step in trace["steps"]}
            self.assertEqual(steps["devices.create.end"]["output"], {"created": created, "status": expected})
            self.assertNotIn("User-visible name", json.dumps(trace))
        original = {"name": "request.response", "elapsed_ms": 1, "detail": "ok"}
        trace_id = "1" * 32
        now = time.time()
        self.server.traces.database.save_trace(
            {"id": trace_id, "method": "POST", "route": "/api/logout", "status": 200, "duration_ms": 1,
             "started_at": datetime.fromtimestamp(now).isoformat(), "started_epoch": now, "steps": [original]},
            retention=86400, max_rows=100)
        self.assertEqual(self.completed(trace_id)["steps"], [original])

    def test_no_passive_poll_traces_and_private_trace_reads(self):
        for path in ("/api/devices", "/api/session", "/api/traces", "/api/traces/" + "f" * 32):
            _, headers, _ = self.call("GET", path)
            self.assertNotIn("X-Trace-ID", headers)
        for endpoint in ("/api/traces", "/api/traces/" + "f" * 32):
            self.assertEqual(self.call("GET", endpoint, authenticated=False)[0], 401)
        self.assertEqual(self.call("GET", "/api/traces?limit=101")[0], 400)
        self.assertEqual(self.call("GET", "/api/traces?limit=")[0], 400)
        self.assertEqual(self.call("GET", "/api/traces/does-not-exist")[0], 404)
        self.assertEqual(self.list(), [])

    def test_live_overlay_completion_and_independent_threads(self):
        started = threading.Event()
        unblock = threading.Event()
        old_create = self.devices.create
        answers = []
        def slow_create(name):
            started.set()
            unblock.wait(3)
            return old_create(name)
        self.devices.create = slow_create
        worker = threading.Thread(target=lambda: answers.append(self.call("POST", "/api/devices", payload={"name":"Pending"})))
        worker.start()
        try:
            self.assertTrue(started.wait(3))
            listed = self.list()
            self.assertEqual(len(listed), 1)
            live = self.detail(listed[0]["id"])
            self.assertIsNone(live["status"])
            self.assertIsNone(live["duration_ms"])
            self.assertEqual(live["steps"][-1]["name"], "devices.create.start")
            status, headers, _ = self.call("GET", "/download/extension.zip")
            self.assertEqual(status, 200)
            other = self.completed(headers["X-Trace-ID"])
            self.assertNotEqual(other["id"], live["id"])
            self.assertNotIn("devices.create.start", [x["name"] for x in other["steps"]])
        finally:
            unblock.set()
            worker.join(4)
        self.assertEqual(answers[0][0], 201)
        self.assertEqual(answers[0][1]["X-Trace-ID"], live["id"])
        self.assertEqual(self.completed(live["id"])["status"], 201)
        restarted = Traces(Database(self.database.path))
        self.assertEqual(len(restarted.list(50)), 2)

    def test_bounds_and_retention(self):
        expired = RequestTrace("GET", "/download/extension.zip")
        expired.started_at = datetime.now(timezone.utc) - timedelta(days=8)
        entry = expired.finish(200, "ok")
        self.database.save_trace(entry, retention=30*86400, max_rows=20)
        self.assertIsNone(self.traces.get(expired.id))
        self.assertEqual(self.list(), [])
        with self.traces.request("GET", "/download/extension.zip"):
            from tracing import current_trace
            trace = current_trace()
            trace.status = 200
            for _ in range(50):
                with span("extension.build"):
                    pass
        result = self.detail(trace.id)
        self.assertEqual(len(result["steps"]), MAX_STEPS)
        self.assertEqual(result["steps"][-1]["name"], "request.response")
        for _ in range(8):
            with self.traces.request("GET", "/download/extension.zip"):
                current_trace().status = 200
        self.assertEqual(len(self.list()), 5)
        with self.database.connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM request_traces").fetchone()[0], 5)


if __name__ == "__main__":
    unittest.main()
