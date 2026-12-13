import http.client
import json
import socket
from pathlib import Path
import tempfile
import threading
import time
import unittest

from test_device_connection import (
    Client, Connections, Credentials, Database, Devices, ExtensionPackage, ROOT,
    Routes, Sessions, WebServer, request,
)
from tracing import Traces


class TestDeviceDelete(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Database(Path(temp.name) / "test.db")
        self.db.initialize()
        self.devices = Devices(self.db)
        self.sessions = Sessions(self.db, "fixture")
        self.cookie = self.sessions.create().split(";", 1)[0]
        self.lower = self.device("Other device")
        # Delete the largest row ID, so a stale endpoint cannot target a replacement.
        self.higher = self.device("Removed device")
        self.cfg = self.devices.package_config(self.higher, "wss://example.test")[0]
        self.sibling = self.devices.package_config(self.lower, "wss://example.test")[0]
        self.connections = Connections(self.devices.verify_secret)
        routes = Routes(ExtensionPackage(ROOT / "extension", ROOT / "web/assets/icons"),
                        Credentials("fixture"), self.sessions, self.devices, "wss://example.test/ws/devices")
        self.server = WebServer(("127.0.0.1", 0), ROOT / "web", routes, self.connections, traces=Traces(self.db))
        self.worker = threading.Thread(target=self.server.serve_forever)
        self.worker.start()
        self.addCleanup(self.tear_server_down)
        self.path = f"/api/devices/{self.higher}"

    def tear_server_down(self):
        self.server.shutdown()
        self.worker.join()
        self.server.server_close()

    def device(self, name):
        status, device = self.devices.create(name)
        self.assertEqual(status, 201)
        return device["id"]

    def http(self, path, *, method="DELETE", auth=True, origin="https://spoon.test"):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            headers = {"Host": "spoon.test"}
            if origin is not None:
                headers["Origin"] = origin
            if auth:
                headers["Cookie"] = self.cookie
            conn.request(method, path, headers=headers)
            response = conn.getresponse()
            return response.status, response.read(), response.getheader("X-Trace-ID")
        finally:
            conn.close()

    def test_exact_authenticated_request(self):
        self.assertEqual(self.http(self.path, auth=False)[0], 401)
        self.assertEqual(self.http(self.path, origin="https://elsewhere.test")[0], 403)
        for path in (self.path + "/", self.path + "?x=private", "/api/devices/0", "/api/devices/%32",
                     "/api/devices/00", "/api/devices/9999999999999999999", "/api/devices"):
            self.assertEqual(self.http(path)[0], 404)
        self.assertEqual(self.http(self.path, method="POST")[0], 404)
        self.assertEqual(self.http(self.path, method="PUT")[0], 501)
        self.assertTrue(self.devices.get(self.higher))

    def test_revocation_cascade_and_no_id_reuse(self):
        port = self.server.server_port
        with Client(port) as removed, Client(port) as sibling:
            for ws, device in ((removed, self.cfg), (sibling, self.sibling)):
                ws.send({"type": "auth", "id": device["id"], "secret": device["secret"]})
                self.assertEqual(ws.json()["type"], "ready")
            status, body, trace = self.http(self.path)
            self.assertEqual((status, body), (204, b""))
            with self.assertRaises((ValueError, EOFError, OSError)):
                removed.json()
            sibling.send({"type": "heartbeat"})
            self.assertEqual(sibling.json(), {"type": "heartbeat"})
            self.assertEqual(set(self.connections.presence()), {self.lower})
            with Client(port) as retry:
                retry.send({"type": "auth", "id": self.higher, "secret": self.cfg["secret"]})
                self.assertEqual(retry.receive(), (8, b"\x03\xf0"))
            repeat = self.http(self.path)
            self.assertEqual(repeat[0], 404)
            self.assertEqual(request(port, f"/download/devices/{self.higher}/extension.zip", self.cookie)[0], 404)
            self.assertEqual(request(port, f"/download/devices/{self.lower}/extension.zip", self.cookie)[0], 200)

        replacement = self.device("Removed device")
        self.assertGreater(replacement, self.higher)
        self.assertEqual(self.http(self.path)[0], 404)
        with self.db.connect() as db:
            for table in ("device_credentials", "extension_identities"):
                self.assertIsNone(db.execute(f"SELECT 1 FROM {table} WHERE device_id=?", (self.higher,)).fetchone())
            self.assertIsNone(db.execute("PRAGMA foreign_key_check").fetchone())

        for _ in range(50):
            logged = self.server.traces.get(trace)
            if logged and logged["status"] is not None:
                break
            time.sleep(.01)
        self.assertEqual(logged["route"], "/api/devices/{id}")
        self.assertEqual(logged["status"], 204)
        self.assertIn({"removed": True, "socket_closed": True}, [s.get("output") for s in logged["steps"]])
        self.assertNotIn(self.cfg["secret"], json.dumps(logged))
        self.assertNotIn(self.cfg["name"], json.dumps(logged))


    def test_authentication_cannot_publish_presence_after_delete(self):
        verifying, release, deleting = threading.Event(), threading.Event(), threading.Event()
        peer, server = socket.socketpair()
        self.addCleanup(peer.close)
        self.addCleanup(server.close)
        results = {}

        def verify(device_id, secret):
            result = self.devices.verify_secret(device_id, secret)
            verifying.set()
            if not release.wait(5):
                raise TimeoutError
            return result

        def remove(device_id):
            deleting.set()
            return self.devices.delete(device_id)

        registry = Connections(verify)
        auth = threading.Thread(target=lambda: results.update(
            registration=registry._register(self.higher, self.cfg["secret"], server)))
        revoker = threading.Thread(target=lambda: results.update(
            deletion=registry.revoke(self.higher, remove)))
        auth.start()
        self.assertTrue(verifying.wait(5))
        revoker.start()
        try:
            self.assertFalse(deleting.wait(.05))
        finally:
            release.set()
            auth.join(5)
            revoker.join(5)
        self.assertIsNotNone(results.get("registration"))
        self.assertEqual(results.get("deletion"), (True, True))
        self.assertEqual(registry.presence(), {})
        self.assertEqual(peer.recv(1), b"")


if __name__ == "__main__":
    unittest.main()
