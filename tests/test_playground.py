import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path
from uuid import uuid4

from test_device_connection import Client, ROOT
from auth.credentials import Credentials
from auth.sessions import Sessions
from connection import Connections
from database import Database
from devices import Devices
from extension_package import ExtensionPackage
from playground import Playground
from routes import Routes
from server import WebServer
from tracing import Traces


class TestPlayground(unittest.TestCase):
    def test_scoped_live_publication_review_and_privatized_trace(self):
        with tempfile.TemporaryDirectory() as temp:
            db = Database(Path(temp) / "db")
            db.initialize()
            devices = Devices(db)
            sessions = Sessions(db, "fixture")
            owner, other = (sessions.create().split(";", 1)[0] for _ in range(2))
            device = devices.create("Fixture")[1]["id"]
            settings, _ = devices.package_config(device, "wss://fixture.test/ws/devices")
            queue = Playground(db)
            connections = Connections(devices.verify_secret, playground=queue)
            routes = Routes(ExtensionPackage(ROOT / "extension", ROOT / "web/assets/icons"),
                            Credentials("fixture"), sessions, devices, "wss://fixture.test/ws/devices")
            server = WebServer(("127.0.0.1", 0), ROOT / "web", routes, connections, traces=Traces(db))
            worker = threading.Thread(target=server.serve_forever)
            worker.start()

            def request(method, path, cookie=None, data=None, origin="https://localhost"):
                c = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
                try:
                    headers = {"Host": "localhost", "Cookie": cookie or "", "Content-Type": "application/json"}
                    if origin is not None:
                        headers["Origin"] = origin
                    c.request(method,path,body=json.dumps(data) if data is not None else None,headers=headers)
                    response = c.getresponse()
                    payload = response.read()
                    return response.status, json.loads(payload) if response.getheader("Content-Type") == "application/json" else {}
                finally:
                    c.close()

            def exchange(ws, kind, publication, **params):
                key = uuid4().hex
                ws.send({"type": kind, "publication": publication, "request": key, **params})
                result = ws.json()
                assert result.pop("type") == "playground-result"
                assert result.pop("request") == key
                return result

            try:
                model = {"origin": "https://fixture.test", "name": "Fixture model"}
                payload = {"device": device, "model": model, "prompt": "private fixture prompt"}
                path = "/api/playground"
                self.assertEqual(request("POST", path, owner, payload, None)[0], 403)
                self.assertEqual(request("POST", path, owner, payload, "https://evil.invalid")[0], 403)
                self.assertEqual(request("POST", path, data=payload)[0], 401)
                self.assertEqual(request("POST", path, owner, payload)[0], 409)
                owner_id = sessions.digest(sessions.token(owner))
                publication = str(uuid4())
                with Client(server.server_port) as ws:
                    ws.send({"type": "auth", "id": device, "secret": settings["secret"]})
                    self.assertEqual(ws.json()["playground"], 1)
                    ws.send({"type": "publish-model", "request": publication, **model})
                    self.assertEqual(ws.json()["request"], publication)
                    self.assertEqual(request("POST", path, owner, payload)[0], 409)
                    self.assertEqual(exchange(ws, "playground-poll", publication), {})
                    self.assertEqual(request("POST", path, owner, payload)[0], 409)
                    self.assertEqual(exchange(ws, "playground-standby", str(uuid4())), {})
                    self.assertEqual(exchange(ws, "playground-standby", publication), {"standby": True})
                    device_row = request("GET", "/api/devices", owner)[1]["devices"][0]
                    self.assertTrue(device_row["playground_ready"])
                    self.assertEqual(device_row["playground_state"], "standby")
                    self.assertEqual(request("POST", path, owner, {**payload, "model": {**model, "name": "stale"}})[0], 409)

                    status, created = request("POST", path, owner, payload)
                    self.assertEqual(status, 201)
                    job = created["id"]
                    self.assertEqual(request("GET", path+"/"+job, other)[0], 404)
                    self.assertEqual(exchange(ws, "playground-pull", str(uuid4())), {})
                    self.assertEqual(exchange(ws, "playground-standby", publication), {"standby": True})
                    self.assertEqual(request("GET", path+"/"+job, owner)[1]["state"], "waiting")
                    self.assertEqual(exchange(ws, "playground-claim", publication, id=job), {})
                    self.assertEqual(exchange(ws, "playground-finish", publication, id=job,state="answered",answer="cannot skip claim"), {})
                    self.assertEqual(exchange(ws, "playground-pull", publication), {"id": job, "prompt": payload["prompt"]})
                    self.assertEqual(exchange(ws, "playground-pull", publication), {})
                    self.assertFalse(queue.cancel_waiting(owner_id, job))
                    self.assertEqual(exchange(ws, "playground-finish", publication,id=job,state="answered",answer="private fixture reply")["state"], "answered")
                    outcome = request("GET", path+"/"+job, owner)[1]
                    self.assertEqual(outcome, {"id": job, "state": "answered", "answer": "private fixture reply", "trace_id": job})
                    trace = request("GET", "/api/traces/"+job, owner)[1]
                    encoded = json.dumps(trace)
                    self.assertIn("playground.claimed-on-device", encoded)
                    self.assertNotIn("private fixture", encoded)
                    self.assertNotIn(model["origin"], encoded)

                    status, api = connections.start_playground("api:key-id", device, model, "API prompt", authorize=lambda: True)
                    self.assertEqual(status, 201)
                    self.assertEqual(exchange(ws, "playground-pull", publication), {"id": api["id"], "prompt": "API prompt"})
                    self.assertEqual(exchange(ws, "playground-pull", publication), {})
                    self.assertEqual(exchange(ws, "playground-finish", publication, id=api["id"], state="blocked")["state"], "blocked")

                    for state in ("sent-no-reply", "sent-but-reply-unavailable"):
                        status, created = request("POST", path, owner, payload)
                        self.assertEqual(status, 201)
                        self.assertEqual(exchange(ws, "playground-pull", publication)["id"], created["id"])
                        self.assertEqual(exchange(ws, "playground-finish", publication,
                                                  id=created["id"], state=state,
                                                  answer="private and must not be stored")["state"], state)
                        outcome = request("GET", path+"/"+created["id"], owner)[1]
                        self.assertEqual(outcome, {"id": created["id"], "state": state, "trace_id": created["id"]})
                        raw_trace = json.dumps(request("GET", "/api/traces/"+created["id"], owner)[1])
                        self.assertIn(state, raw_trace)
                        self.assertNotIn("private and must not be stored", raw_trace)

                    status, waiting = connections.start_playground("api:key-id", device, model, "API prompt", authorize=lambda: False)
                    self.assertEqual(status, 201)
                    self.assertEqual(exchange(ws, "playground-pull", publication), {})
                    self.assertFalse(queue.cancel_waiting("api:wrong", waiting["id"]))
                    self.assertTrue(queue.cancel_waiting("api:key-id", waiting["id"]))
                    self.assertEqual(queue.snapshot("api:key-id", waiting["id"])["state"], "cancelled")
                    status, another = request("POST", path, owner, payload)
                    self.assertEqual(status, 201)
                    self.assertEqual(exchange(ws, "playground-unarm", publication), {"unarmed": True})
                    device_row = request("GET", "/api/devices", owner)[1]["devices"][0]
                    self.assertNotIn("playground_ready", device_row)
                    self.assertEqual(device_row["playground_state"], "unarmed")
                    self.assertEqual(request("GET", path+"/"+another["id"], owner)[1]["state"], "stale")
                    self.assertEqual(request("POST", path, owner, payload)[0], 409)

            finally:
                server.shutdown()
                worker.join()
                server.server_close()
