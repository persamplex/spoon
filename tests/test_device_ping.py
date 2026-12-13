from pathlib import Path
import sys
import threading
import time
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "main/code"))
from connection import Connections, HEARTBEAT, Presence
from server import WebServer
from test_device_connection import Client, request


class TestDevicePing(unittest.TestCase):
    def test_native_ping_and_api(self):
        connections = Connections(lambda device_id, secret: device_id == 1 and secret == "A" * 43)
        routes = SimpleNamespace(
            sessions=SimpleNamespace(valid=lambda cookie: cookie == "fixture"),
            devices=SimpleNamespace(list=lambda: [{"id": 1, "name": "Fixture"}]),
        )
        server = WebServer(("127.0.0.1", 0), Path("main/web"), routes, connections)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

        def state(online, has_ping):
            for _ in range(50):
                code, payload = request(server.server_port, "/api/devices", "fixture")
                self.assertEqual(code, 200)
                import json
                device = json.loads(payload)["devices"][0]
                if device["online"] == online and (device["ping_ms"] is not None) == has_ping:
                    self.assertEqual(device["ping_at"] is not None, has_ping)
                    return device
                time.sleep(.02)
            self.fail("Unexpected presence")

        self.assertEqual(request(server.server_port, "/api/devices")[0], 401)
        state(False, False)
        for cycle in range(2):
            with Client(server.server_port) as client:
                client.send({"type": "auth", "id": 1, "secret": "A" * 43})
                self.assertEqual(client.json(), {"type": "ready", "heartbeat": HEARTBEAT})
                state(True, False)
                opcode, nonce = client.receive()
                self.assertEqual(opcode, 9)
                self.assertEqual(len(nonce), 12)
                if cycle == 0:
                    client.send_pong(b"wrong nonce")
                    time.sleep(.05)
                    state(True, False)
                    client.send_pong(nonce)
                    reading = state(True, True)
                    self.assertGreaterEqual(reading["ping_ms"], 45)
                # A client that hasn't answered the probe keeps working.
                client.send({"type": "heartbeat"})
                self.assertEqual(client.json(), {"type": "heartbeat"})
            state(False, False)

    def test_stale_samples_are_hidden(self):
        session = Presence(None)
        session.sample = (20, 100, 100)
        self.assertEqual(session.snapshot(100 + HEARTBEAT * 2)["ping_ms"], 20)
        self.assertIsNone(session.snapshot(101 + HEARTBEAT * 2)["ping_ms"])


if __name__ == "__main__":
    unittest.main()
