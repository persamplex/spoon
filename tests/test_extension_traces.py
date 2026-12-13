import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import time
import unittest

from test_device_connection import Client, ROOT, request
from auth.credentials import Credentials
from auth.sessions import Sessions
from connection import Connections
from database import Database
from devices import Devices
from extension_package import ExtensionPackage
from extension_traces import ExtensionTraces, build_trace
from routes import Routes
from server import WebServer
from tracing import Traces


def sample():
    return {"id": "1" * 32, "operation": "elements:validate", "duration": 900, "state": "validated",
            "detail": {"attempted": 1, "completed": 1, "stoppedAt": "before-write",
                       "secret": "fixture secret", "events": [
                           {"event": "reply-matched", "atMs": 850, "turn": 1, "answer": "fixture answer"},
                           {"event": "interaction-blocked", "atMs": 900, "turn": 2, "cause": "native-modal",
                            "native": True, "hasEmailOrPasswordField": True, "field": "fixture email"}
                       ]}}


class TestExtensionTraces(unittest.TestCase):
    def test_ingest_and_retry_persist_one_redacted_trace(self):
        with TemporaryDirectory() as root:
            db = Database(Path(root) / "trace.db")
            db.initialize()
            devices = Devices(db)
            device = devices.create("Fixture")[1]["id"]
            cfg, _ = devices.package_config(device, "wss://fixture.test/ws/devices")
            sessions = Sessions(db, "fixture")
            cookie = sessions.create().split(";", 1)[0]
            routes = Routes(ExtensionPackage(ROOT / "extension", ROOT / "web/assets/icons"),
                            Credentials("fixture"), sessions, devices, cfg["wss_url"])
            server = WebServer(("127.0.0.1", 0), ROOT / "web", routes,
                               Connections(devices.verify_secret, ExtensionTraces(db)), traces=Traces(db))
            worker = threading.Thread(target=server.serve_forever)
            worker.start()
            try:
                trace = sample()
                with Client(server.server_port) as ws:
                    ws.send({"type": "auth", "id": device, "secret": cfg["secret"]})
                    self.assertEqual(ws.json()["studio_trace"], 1)
                    ws.send({"type": "studio-trace", "trace": trace})
                    ack = ws.json()
                    self.assertEqual(ack["id"], trace["id"])
                    self.assertFalse(ack["retry"])
                    trace_id = ack["trace_id"]
                    self.assertRegex(trace_id, "^[0-9a-f]{32}$")
                    ws.send({"type": "studio-trace", "trace": trace})
                    self.assertTrue(ws.json()["retry"])
                    time.sleep(.28)
                    ws.send({"type": "studio-trace", "trace": trace})
                    self.assertEqual(ws.json()["trace_id"], trace_id)
                self.assertEqual(request(server.server_port, "/api/traces", None)[0], 401)
                status, raw = request(server.server_port, "/api/traces/" + trace_id, cookie)
                self.assertEqual(status, 200)
                row = json.loads(raw)["trace"]
                self.assertEqual((row["method"], row["status"]), ("STUDIO", 422))
                self.assertEqual(row["steps"][2]["output"]["cause"], "native-modal")
                self.assertEqual(row["steps"][2]["output"]["turn"], 2)
                self.assertNotIn(b"fixture", raw)
                _, raw = request(server.server_port, "/api/traces", cookie)
                self.assertEqual([x["id"] for x in json.loads(raw)["traces"]], [trace_id])
            finally:
                server.shutdown()
                worker.join()
                server.server_close()

    def test_model_diagnostics_keep_counts_not_raw_keys(self):
        data = {"id": "2" * 32, "operation": "models:test", "state": "failed", "duration": 3800,
                "detail": {"steps": [{"step": 2, "result": "missing", "elapsedMs": 3600, "lastLookup": {
                    "reason": "exact-match-not-rendered", "exact": 1, "hints": ["aria-label", "1:class", "secret"],
                    "controls": [{"target": {"tag": "input", "type": "range", "text": "secret",
                                             "reasons": ["css-opacity-zero"]}}]}}]}}
        entry = build_trace(7, data, time.time())
        lookup = entry["steps"][1]["output"]["lookup"]
        self.assertEqual(lookup["hints"], ["aria-label", "1:class"])
        self.assertEqual(lookup["controls"][0]["target"]["reasons"], ["css-opacity-zero"])
        self.assertNotIn("secret", json.dumps(entry))
        self.assertNotEqual(entry["id"], build_trace(8, data, time.time())["id"])

    def test_playground_traces_redact_values_and_bound_steps(self):
        diagnostic = {"id": "3" * 32, "operation": "playground:dispatch", "state": "answered", "duration": 30,
                      "detail": {"jobId": "f" * 32, "prompt": "private prompt", "steps": [
                          {"phase": "locate", "input": "passed", "send": "missing", "answer": "private string", "elapsedMs": 15},
                          {"phase": "reply", "outcome": "matched", "reply": "private reply", "elapsedMs": 1000}
                      ] + [{"phase": "echo", "elapsedMs": 18}] * 30}}
        entry = build_trace(7, diagnostic, time.time())
        self.assertEqual(entry["status"], 200)
        self.assertEqual(len(entry["steps"]), 14)
        self.assertEqual(entry["steps"][1]["name"], "playground.locate")
        self.assertEqual(entry["steps"][1]["output"], {
            "phase": "locate", "input": "passed", "send": "missing", "answer": "other"
        })
        self.assertEqual(entry["steps"][2]["elapsed_ms"], 30)
        self.assertEqual(entry["steps"][-1]["output"]["job_id"], "f" * 32)
        self.assertNotIn("private", json.dumps(entry))
        ready = build_trace(7, {"id": "4" * 32, "operation": "playground:readiness",
                            "state": "blocked", "reason": "window-unfocused", "detail": {"stage": "binding",
                            "origin": "https://private.example"}}, time.time())
        self.assertEqual(ready["steps"][-1]["output"], {
            "state": "blocked", "reason": "window-unfocused", "stage": "binding"
        })
        self.assertNotIn("private", json.dumps(ready))

    def test_playground_only_safe_build_and_counts_cross_server_boundary(self):
        value = {"id": "5" * 32, "operation": "playground:dispatch", "state": "input-mismatch",
                 "detail": {"build": "0.0.65", "steps": [{"phase": "insert", "outcome": "input-mismatch",
                  "requestedLines": 2, "observedLines": 1, "paragraphCount": True, "breakCount": 129,
                  "inputKind": "p", "layoutChoice": "inline-pre-wrap", "blankLines": 1, "renderedLines": 2,
                  "echoRows": 3, "echoEligible": 2, "echoPublic": 0, "echoExact": 0, "echoReason": "echo-not-public",
                  "text": "never retained"}]}}
        entry = build_trace(7, value, 100000)
        self.assertEqual(entry["steps"][1]["output"]["requestedLines"], 2)
        self.assertEqual(entry["steps"][1]["output"]["observedLines"], 1)
        self.assertEqual(entry["steps"][1]["output"]["inputKind"], "p")
        self.assertEqual(entry["steps"][1]["output"]["layoutChoice"], "inline-pre-wrap")
        self.assertEqual(entry["steps"][1]["output"]["blankLines"], 1)
        self.assertEqual(entry["steps"][1]["output"]["renderedLines"], 2)
        self.assertEqual(entry["steps"][1]["output"]["echoEligible"], 2)
        self.assertEqual(entry["steps"][1]["output"]["echoReason"], "echo-not-public")
        self.assertNotIn("paragraphCount", entry["steps"][1]["output"])
        self.assertNotIn("breakCount", entry["steps"][1]["output"])
        self.assertEqual(entry["steps"][-1]["output"]["build"], "0.0.65")
        value["detail"]["build"] = "private content"
        value["detail"]["steps"][0]["inputKind"] = "private input kind"
        value["detail"]["steps"][0]["layoutChoice"] = "private layout"
        entry = build_trace(7, value, 100000)
        self.assertNotIn("build", entry["steps"][-1]["output"])
        self.assertNotIn("inputKind", entry["steps"][1]["output"])
        self.assertNotIn("layoutChoice", entry["steps"][1]["output"])
        self.assertNotIn("never retained", str(entry))

    def test_playground_terminal_diagnostics_are_redacted(self):
        data = {"id": "3" * 32, "operation": "playground:dispatch", "state": "blocked", "duration": 2500,
                "detail": {"jobId": "4" * 32, "steps": [
                    {"phase": "insert", "outcome": "blocked", "elapsedMs": 2400,
                     "cause": "send-still-disabled", "inputMatches": True, "sendDisabled": True,
                     "destinationAllowed": True, "dispatchAttempted": False, "inputSurface": "exposed",
                     "documentFocused": "private text", "prompt": "private prompt", "outerHTML": "private HTML"}
                ]}}
        entry = build_trace(7, data, time.time())
        step = entry["steps"][1]["output"]
        self.assertEqual(step["cause"], "send-still-disabled")
        self.assertIs(step["destinationAllowed"], True)
        self.assertIs(step["dispatchAttempted"], False)
        self.assertNotIn("private", json.dumps(entry))
        self.assertEqual(entry["steps"][-1]["output"]["job_id"], "4" * 32)
