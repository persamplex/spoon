import base64
import http.client
import io
import json
import os
from pathlib import Path
import socket
import ssl
import sys
import tempfile
import threading
import time
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1] / "main"
sys.path.insert(0, str(ROOT / "code"))
from auth.credentials import Credentials
from auth.sessions import Sessions
from connection import Connections
from database import Database
from devices import Devices
from extension_package import ExtensionPackage
from routes import Routes
from server import WebServer


class Client:
    def __init__(self, port, tls_host=None):
        self.socket = socket.create_connection(("127.0.0.1", port), timeout=5)
        if tls_host:
            self.socket = ssl.create_default_context().wrap_socket(self.socket, server_hostname=tls_host)
        self.stream = self.socket.makefile("rb")
        key = base64.b64encode(os.urandom(16)).decode()
        self.socket.sendall((f"GET /ws/devices HTTP/1.1\r\nHost: {tls_host or 'localhost'}\r\n"
                             f"Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
                             f"Sec-WebSocket-Key: {key}\r\n\r\n").encode())
        assert self.stream.readline().startswith(b"HTTP/1.1 101")
        while self.stream.readline() not in (b"\r\n", b""):
            pass

    def send(self, obj):
        payload = json.dumps(obj).encode()
        mask = os.urandom(4)
        head = bytes((0x81, 128 + len(payload))) if len(payload) < 126 else b"\x81\xfe" + len(payload).to_bytes(2, "big")
        self.socket.sendall(head + mask + bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload)))

    def receive(self):
        opcode, flags = self.stream.read(2)
        size = flags & 127
        if size in (126, 127):
            size = int.from_bytes(self.stream.read(2 if size == 126 else 8), "big")
        return opcode & 15, self.stream.read(size)

    def send_pong(self, payload):
        mask = os.urandom(4)
        self.socket.sendall(bytes((0x8A, 128 + len(payload))) + mask + bytes(
            value ^ mask[i % 4] for i, value in enumerate(payload)
        ))

    def json(self):
        for _ in range(8):
            opcode, data = self.receive()
            if opcode == 9:
                self.send_pong(data)
                continue
            assert opcode == 1
            return json.loads(data)
        raise AssertionError("Expected an application message")

    def close(self):
        self.stream.close()
        self.socket.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def request(port, path, cookie=None, tls_host=None):
    if tls_host:
        conn = http.client.HTTPSConnection(tls_host, port, timeout=5)
        conn._create_connection = lambda *a, **k: socket.create_connection(("127.0.0.1", port), timeout=5)
    else:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("GET", path, headers={"Cookie": cookie} if cookie else {})
        result = conn.getresponse()
        return result.status, result.read()
    finally:
        conn.close()


def check_cycle(port, cookie, device_id, tls_host=None, interval=0):
    def status(expected):
        for _ in range(25):
            code, data = request(port, "/api/devices", cookie, tls_host)
            assert code == 200 and b'"secret"' not in data and b'"wss_url"' not in data
            device = next(x for x in json.loads(data)["devices"] if x["id"] == device_id)
            if device["online"] == expected:
                return device
            time.sleep(.15)
        raise AssertionError(f"Device did not become online={expected}")

    status(False)
    path = f"/download/devices/{device_id}/extension.zip"
    code, body = request(port, path, cookie, tls_host)
    assert code == 200
    with ZipFile(io.BytesIO(body)) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["background"]["service_worker"] == "background.js"
        assert b"import './connection.js'" in archive.read("background.js")
        cfg = json.loads(archive.read("device-config.json"))
        assert cfg["id"] == device_id and cfg["name"] and cfg["wss_url"].startswith("wss://")
        if tls_host:
            assert cfg["wss_url"] == f"wss://{tls_host}/ws/devices"
    with Client(port, tls_host) as ws:
        ws.send({"type": "auth", "id": device_id, "secret": "z"*43})
        opcode, response = ws.receive()
        assert opcode == 8 and int.from_bytes(response[:2], "big") == 1008
    for wait in (interval, 0):
        with Client(port, tls_host) as ws:
            ws.send({"type": "auth", "id": device_id, "secret": cfg["secret"]})
            assert ws.json() == {"type": "ready", "heartbeat": 20}
            status(True)
            time.sleep(wait)
            ws.send({"type": "heartbeat"})
            assert ws.json() == {"type": "heartbeat"}
            assert request(port, "/api/devices", None, tls_host)[0] == 401
            payload = {"type": "publish-model", "request": "3ddb35bd-d15c-41d9-bddb-ada1ee8c7378",
                       "origin": "https://fixture.test", "name": "Fixture model"}
            ws.send(payload)
            assert ws.json() == {"type": "model-published", "request": payload["request"]}
            assert status(True)["published_model"] == {"origin": payload["origin"], "name": payload["name"]}
            ws.send({**payload, "origin": "https://fixture.test/private?token=redacted"})
            opcode, response = ws.receive()
            assert opcode == 8 and int.from_bytes(response[:2], "big") == 1002
        assert "published_model" not in status(False)
    assert request(port, path, None, tls_host)[0] == 303


class TestConnection(unittest.TestCase):
    def test_device_presence_and_private_zip(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "test.db"
            legacy = Database(path)
            legacy.MIGRATIONS = legacy.MIGRATIONS[:3]
            legacy.initialize()
            device_id = Devices(legacy).create("Existing device")[1]["id"]
            db = Database(path)
            db.initialize()
            devices = Devices(db)
            sessions = Sessions(db, "fixture")
            cookie = sessions.create().split(";", 1)[0]
            extension = ExtensionPackage(ROOT / "extension", ROOT / "web/assets/icons")
            routes = Routes(extension, Credentials("fixture"), sessions, devices, "wss://example.test/ws/devices")
            server = WebServer(("127.0.0.1", 0), ROOT / "web", routes, Connections(devices.verify_secret))
            worker = threading.Thread(target=server.serve_forever)
            worker.start()
            try:
                check_cycle(server.server_port, cookie, device_id)
                with ZipFile(extension.build()) as generic:
                    self.assertNotIn("device-config.json", generic.namelist())
                first = devices.package_config(device_id, "wss://x")
                second = Devices(Database(path)).package_config(device_id, "wss://x")
                self.assertEqual(first, second)
                other_id = devices.create("Another device")[1]["id"]
                self.assertNotEqual(devices.package_config(other_id, "wss://x")[1], first[1])
                with ZipFile(extension.build(*first)) as archive:
                    archive_manifest = json.loads(archive.read("manifest.json"))
                    self.assertEqual(archive_manifest["key"], first[1])
                    self.assertNotIn("key", json.loads(archive.read("device-config.json")))
            finally:
                server.shutdown()
                worker.join()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
