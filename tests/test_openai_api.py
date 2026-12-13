import concurrent.futures
import http.client
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from uuid import uuid4

from test_device_connection import Client, ROOT
from auth.credentials import Credentials
from auth.sessions import Sessions
from connection import Connections
from database import Database
from devices import Devices
from extension_package import ExtensionPackage
from openai_api import OpenAIAPI, STORE
from playground import Playground
from routes import Routes
from server import WebServer
from tracing import Traces


class TestOpenAIAPI(unittest.TestCase):
    def test_api_uses_authenticated_live_published_device_without_mock_fallback(self):
        with tempfile.TemporaryDirectory() as temp:
            db = Database(Path(temp) / "db")
            db.initialize()
            self.assertEqual(len(db.MIGRATIONS), 6)
            devices = Devices(db)
            sessions = Sessions(db, "fixture")
            owner = sessions.create().split(";", 1)[0]
            device = devices.create("Fixture")[1]["id"]
            settings, _ = devices.package_config(device, "wss://fixture.test/ws/devices")
            queue = Playground(db)
            connections = Connections(devices.verify_secret, playground=queue)
            routes = Routes(ExtensionPackage(ROOT / "extension", ROOT / "web/assets/icons"),
                            Credentials("fixture"), sessions, devices, "wss://fixture.test/ws/devices")
            server = WebServer(("127.0.0.1", 0), ROOT / "web", routes, connections, traces=Traces(db),
                               openai_api=OpenAIAPI(db, connections, devices, wait_seconds=3))
            worker = threading.Thread(target=server.serve_forever)
            worker.start()

            def request(method, path, *, cookie=None, key=None, data=None, origin="https://localhost"):
                c = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
                try:
                    headers = {"Host": "localhost", "Content-Type": "application/json"}
                    if cookie:
                        headers["Cookie"] = cookie
                    if origin is not None:
                        headers["Origin"] = origin
                    if key:
                        headers["Authorization"] = "Bearer " + key
                    c.request(method, path, body=json.dumps(data) if data is not None else None, headers=headers)
                    response = c.getresponse()
                    return response.status, json.loads(response.read()), response.getheader("Cache-Control")
                finally:
                    c.close()

            def exchange(ws, kind, publication, **params):
                request_id = uuid4().hex
                ws.send({"type": kind, "publication": publication, "request": request_id, **params})
                result = ws.json()
                assert result.pop("type") == "playground-result"
                assert result.pop("request") == request_id
                return result

            try:
                keys = "/api/openai/keys"
                models = "/v1/models"
                chat = "/v1/chat/completions"
                self.assertEqual(request("GET", keys)[0], 401)
                self.assertEqual(request("GET", models, cookie=owner)[0], 401)
                for origin in (None, "https://evil.invalid"):
                    self.assertEqual(request("POST", keys, cookie=owner, data={"label": "Fixture key"}, origin=origin)[0], 403)
                status, created, cache = request("POST", keys, cookie=owner, data={"label": "Fixture key"})
                self.assertEqual((status, cache), (201, "no-store"))
                secret = created["key"]
                self.assertTrue(secret.startswith("spn_api_"))
                self.assertNotIn(secret, db.get_setting(STORE))
                self.assertNotIn(secret, json.dumps(request("GET", keys, cookie=owner)[1]))
                self.assertNotIn("digest", json.dumps(request("GET", keys, cookie=owner)[1]))
                self.assertEqual(request("GET", models, key=secret)[1]["data"], [])
                publication = str(uuid4())
                with Client(server.server_port) as ws, concurrent.futures.ThreadPoolExecutor(1) as tasks:
                    ws.send({"type": "auth", "id": device, "secret": settings["secret"]})
                    self.assertEqual(ws.json()["playground"], 1)
                    ws.send({"type": "publish-model", "request": publication, "origin": "https://fixture.test", "name": "Fixture"})
                    self.assertEqual(ws.json()["request"], publication)
                    self.assertEqual(request("GET", models, key=secret)[1]["data"], [])
                    self.assertEqual(exchange(ws, "playground-pull", publication), {})
                    model = request("GET", models, key=secret)[1]["data"][0]["id"]
                    self.assertEqual(request("GET", "/api/openai/models", cookie=owner)[1]["models"][0]["id"], model)
                    body = {"model": model, "messages": [{"role": "user", "content": "private fixture prompt"}]}
                    self.assertEqual(request("POST", chat, key=secret, data={**body, "stream": True})[0], 400)
                    self.assertEqual(request("POST", chat, key=secret, data={**body, "messages": body["messages"]*2})[0], 400)
                    call = tasks.submit(request, "POST", chat, key=secret, data=body)
                    deadline = time.monotonic() + 2
                    result = None
                    while time.monotonic() < deadline:
                        result = exchange(ws, "playground-pull", publication)
                        if result:
                            break
                        time.sleep(.025)
                    self.assertEqual(result["prompt"], "private fixture prompt")
                    job = result["id"]
                    self.assertEqual(exchange(ws, "playground-pull", publication), {})
                    self.assertEqual(exchange(ws, "playground-claim", publication, id=job), {})
                    self.assertEqual(exchange(ws, "playground-finish", publication, id=job,
                                              state="answered", answer="actual fixture response")["state"], "answered")
                    result_status, output, _ = call.result()
                    self.assertEqual(result_status, 200)
                    self.assertEqual(output["choices"][0]["message"]["content"], "actual fixture response")
                    trace = request("GET", "/api/traces/"+job, cookie=owner)[1]
                    self.assertNotIn("private fixture", json.dumps(trace))
                    self.assertNotIn("actual fixture response", json.dumps(trace))
                    denied, timeout, _ = request("POST", chat, key=secret, data=body)
                    self.assertEqual((denied, timeout["error"]["code"]), (504, "device_timeout"))
                    self.assertEqual(exchange(ws, "playground-pull", publication), {})
                    self.assertEqual(request("DELETE", keys+"/"+created["metadata"]["id"], cookie=owner)[0], 200)
                    self.assertEqual(request("GET", models, key=secret)[0], 401)
            finally:
                server.shutdown()
                worker.join()
                server.server_close()
