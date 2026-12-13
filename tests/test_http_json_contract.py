import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest

from test_device_connection import ROOT, Connections, Credentials, Database, Devices
from test_device_connection import ExtensionPackage, Routes, Sessions, WebServer


class TestHttpJsonContract(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        database = Database(Path(temp.name) / "fixture.db")
        database.initialize()
        password = "fixture"
        extension = ExtensionPackage(ROOT / "extension", ROOT / "web/assets/icons")
        devices = Devices(database)
        credentials = Credentials(password)
        sessions = Sessions(database, password)
        routes = Routes(extension, credentials, sessions, devices, "wss://example.test/ws/devices")
        self.server = WebServer(("127.0.0.1", 0), ROOT / "web", routes, Connections(devices.verify_secret))
        worker = threading.Thread(target=self.server.serve_forever)
        worker.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)

    def call(self, method, path, *, payload=None, cookie=None):
        headers = {"Content-Type": "application/json"}
        if cookie:
            headers["Cookie"] = cookie
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            conn.request(method, path, json.dumps(payload) if payload is not None else None, headers)
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    def check_json(self, result, status, payload=None):
        code, headers, body = result
        self.assertEqual(code, status)
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(int(headers["Content-Length"]), len(body))
        data = json.loads(body)
        if payload is not None:
            self.assertEqual(data, payload)
        return headers, data

    def test_auth_json_and_cookie_contract(self):
        result = self.call("GET", "/api/extension")
        self.assertEqual(result[0], 303)
        self.assertEqual(result[1]["Location"], "/")
        self.check_json(self.call("GET", "/api/session"), 200, {"authenticated": False})
        headers, _ = self.check_json(self.call("POST", "/api/login", payload={"password": "no"}), 401, {"ok": False})
        self.assertNotIn("Set-Cookie", headers)
        headers, _ = self.check_json(self.call("POST", "/api/login", payload={"password": "fixture"}), 200, {"ok": True})
        cookie = headers["Set-Cookie"].split(";", 1)[0]
        self.assertIn("HttpOnly; Secure; SameSite=Strict", headers["Set-Cookie"])
        self.check_json(self.call("GET", "/api/session", cookie=cookie), 200, {"authenticated": True})
        self.check_json(self.call("GET", "/api/extension", cookie=cookie), 200, {"version": self.server.routes.extension.version()})
        headers, _ = self.check_json(self.call("POST", "/api/logout", payload={}, cookie=cookie), 200, {"ok": True})
        self.assertIn("Max-Age=0", headers["Set-Cookie"])
        self.check_json(self.call("GET", "/api/session", cookie=cookie), 200, {"authenticated": False})

    def test_get_head_lengths_match(self):
        for path in ("/__live_reload", "/api/session"):
            with self.subTest(path=path):
                headers, payload = self.check_json(self.call("GET", path), 200)
                code, head_headers, body = self.call("HEAD", path)
                self.assertEqual((code, body), (200, b""))
                for key in ("Content-Type", "Content-Length", "Cache-Control"):
                    self.assertEqual(head_headers[key], headers[key])
                if path == "/__live_reload":
                    self.assertRegex(payload["revision"], r"^[0-9a-f]{64}$")
