"""OpenAI-shaped API backed only by explicitly requested, device-bound Spoon Playground jobs."""
from hashlib import sha256
from hmac import compare_digest
import json
import re
import secrets
from sqlite3 import Error as SQLiteError
from threading import BoundedSemaphore
from time import monotonic, sleep, time
import unicodedata
from uuid import uuid4

KEYS = "/api/openai/keys"
PANEL_MODELS = "/api/openai/models"
MODELS = "/v1/models"
CHAT = "/v1/chat/completions"
ITEM = re.compile(KEYS + r"/([a-f0-9]{32})")
BEARER = re.compile(r"Bearer (spn_api_[a-zA-Z0-9_-]{43})", re.IGNORECASE)
STORE = "openai.api_keys.v1"
MAX_KEYS = 32


class InvalidBody(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def path_matches(path):
    return path in (KEYS, PANEL_MODELS, MODELS, CHAT) or path.startswith(KEYS + "/")


def safe_log_path(path):
    return KEYS + "/{id}" if path.startswith(KEYS + "/") else path


def error(message, code, kind="invalid_request_error"):
    return {"error": {"message": message, "type": kind, "param": None, "code": code}}


def read_body(handler, limit):
    if handler.headers.get_content_type() != "application/json":
        raise InvalidBody(415, "unsupported_content_type", "Send JSON with Content-Type: application/json.")
    lengths = handler.headers.get_all("Content-Length", ())
    if handler.headers.get("Transfer-Encoding") or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,6}", lengths[0]):
        raise InvalidBody(400, "invalid_body", "A valid JSON request body is required.")
    size = int(lengths[0])
    if not 0 < size <= limit:
        raise InvalidBody(413, "body_too_large", "The JSON request exceeds the API limit.")
    try:
        data = json.loads(handler.rfile.read(size).decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError()
    except (ValueError, RecursionError):
        raise InvalidBody(400, "invalid_json", "The body must be a JSON object.") from None
    return data


def masked(row):
    return {key: row[key] for key in ("id", "label", "prefix", "created_at")}


class OpenAIAPI:
    def __init__(self, database, connections, devices, *, wait_seconds=48):
        self.database = database
        self.connections = connections
        self.devices = devices
        self.wait_seconds = wait_seconds
        self.slots = BoundedSemaphore(8)

    def rows(self):
        return json.loads(self.database.get_setting(STORE, "[]"))

    def list(self):
        return [masked(row) for row in reversed(self.rows())]

    def create(self, label):
        if not isinstance(label, str):
            return 400, error("A key name is required.", "invalid_name")
        label = unicodedata.normalize("NFC", label).strip()
        if not 1 <= len(label) <= 48 or any(unicodedata.category(char).startswith("C") for char in label):
            return 400, error("Enter a key name between 1 and 48 characters.", "invalid_name")
        secret = "spn_api_" + secrets.token_urlsafe(32)
        row = dict(id=uuid4().hex, label=label, prefix=secret[:15], created_at=int(time()), digest=sha256(secret.encode()).hexdigest())

        def change(rows):
            if len(rows) >= MAX_KEYS:
                return False
            rows.append(row)
            return True

        if not self.database.update_setting_list(STORE, change):
            return 409, error("Revoke an existing key before creating another (32 maximum).", "key_limit")
        return 201, {"key": secret, "metadata": masked(row)}

    def revoke(self, key_id):
        def change(rows):
            index = next((index for index, row in enumerate(rows) if row["id"] == key_id), None)
            if index is None:
                return False
            rows.pop(index)
            return True

        if not self.database.update_setting_list(STORE, change):
            return 404, error("API key not found.", "key_not_found")
        return 200, {"revoked": True}

    def authorized(self, headers):
        values = headers.get_all("Authorization", ())
        raw = values[0] if len(values) == 1 else ""
        if len(raw) != 58:
            return None
        match = BEARER.fullmatch(raw)
        if not match:
            return None
        digest = sha256(match[1].encode()).hexdigest()
        return next((row["id"] for row in self.rows() if compare_digest(digest, row["digest"])), None)

    def active_key(self, key_id):
        try:
            return any(row["id"] == key_id for row in self.rows())
        except (SQLiteError, ValueError, KeyError):
            return False

    def catalog(self):
        if not self.connections.playground:
            return []
        presence = self.connections.presence()
        catalog = []
        for device in self.devices.list():
            live = presence.get(device["id"], {})
            model = live.get("published_model")
            if not live.get("playground_ready") or not model:
                continue
            identity = sha256(json.dumps([device["id"], model["origin"], model["name"]]).encode()).hexdigest()[:20]
            catalog.append({"id": "spoon-" + identity, "device": device["id"], "device_name": device["name"], "model": model})
        return catalog

    def completion(self, key_id, body):
        if set(body) - {"model", "messages", "stream", "n"}:
            return 400, error("Only model, messages, stream:false and n:1 are supported.", "unsupported_parameter")
        if "stream" in body and body["stream"] is not False:
            return 400, error("Streaming is not supported.", "unsupported_stream")
        if "n" in body and (type(body["n"]) is not int or body["n"] != 1):
            return 400, error("Spoon supports one choice per request.", "unsupported_n")
        messages = body.get("messages")
        if not isinstance(messages, list) or len(messages) != 1 or not isinstance(messages[0], dict) or set(messages[0]) != {"role", "content"} or messages[0]["role"] != "user":
            return 400, error("Send exactly one text message with role user.", "invalid_messages")
        prompt = messages[0]["content"]
        if not isinstance(prompt, str) or not prompt.strip() or "\0" in prompt or len(prompt) > 600:
            return 400, error("The user message must contain 1–600 characters.", "invalid_messages")
        try:
            if len(prompt.encode("utf-8")) > 2400:
                raise UnicodeError()
        except UnicodeError:
            return 400, error("The user message must be valid UTF-8 and at most 2,400 bytes.", "invalid_messages")
        model_id = body.get("model")
        selected = next((item for item in self.catalog() if item["id"] == model_id), None)
        if not selected:
            return 404, error("No online device is serving that model. Publish it from the site tab first.", "model_not_found")
        if not self.slots.acquire(blocking=False):
            return 429, error("Too many pending completions.", "capacity", "rate_limit_error")
        try:
            return self.wait_for_completion(key_id, selected, prompt)
        finally:
            self.slots.release()

    def wait_for_completion(self, key_id, selected, prompt):
        owner = "api:" + key_id
        playground = self.connections.playground
        if not playground:
            return 503, error("Studio execution is unavailable.", "unavailable", "server_error")
        status, payload = self.connections.start_playground(
            owner, selected["device"], selected["model"], prompt, authorize=lambda: self.active_key(key_id))
        if status != 201:
            return 409, error(payload["error"], "studio_not_ready")
        job = payload["id"]
        deadline = monotonic() + self.wait_seconds
        while monotonic() < deadline:
            if not self.active_key(key_id):
                playground.cancel_waiting(owner, job)
                return 401, error("The API key is no longer active.", "invalid_api_key", "authentication_error")
            result = playground.snapshot(owner, job)
            state = result["state"] if result else "expired"
            if state == "answered":
                return 200, {"id": "chatcmpl-" + job, "object": "chat.completion", "created": int(time()),
                             "model": selected["id"], "choices": [{"index": 0, "message": {"role": "assistant",
                                 "content": result["answer"]}, "finish_reason": "stop"}]}
            if state not in ("waiting", "running"):
                codes = {"blocked": 409, "declined": 409, "disconnected": 503, "stale": 409,
                         "unsupported": 409, "draft-present": 409, "draft-unsupported": 409,
                         "input-mismatch": 409, "send-disabled": 409, "answer-timeout": 504,
                         "send-unconfirmed": 504, "expired": 504, "sent-no-reply": 504,
                         "sent-but-reply-unavailable": 409}
                safe_state = state if state in codes else "unavailable"
                messages = {
                    "sent-no-reply": "The message was sent; no fresh reply arrived in time. Check the conversation before sending again.",
                    "sent-but-reply-unavailable": "The message was sent, but its reply was not available to read. Check the conversation before sending again.",
                }
                return codes.get(state, 503), error(messages.get(state, "Studio stopped the request: " + safe_state + "."),
                                                   safe_state.replace("-", "_"))
            sleep(.25)
        if playground.cancel_waiting(owner, job):
            return 504, error("The published site tab did not pick up the request. Nothing was sent.", "device_timeout")
        return 504, error("Studio did not return an answer in time. Check the original request before retrying.", "answer_unconfirmed")

    def handle(self, handler, path):
        method = handler.command
        try:
            if path in (MODELS, CHAT):
                key_id = self.authorized(handler.headers)
                if not key_id:
                    return 401, error("A valid Spoon Bearer key is required.", "invalid_api_key", "authentication_error")
                if path == MODELS and method in ("GET", "HEAD"):
                    models = [{"id": item["id"], "object": "model", "created": 0, "owned_by": "spoon"} for item in self.catalog()]
                    return 200, {"object": "list", "data": models}
                if path == CHAT and method == "POST":
                    return self.completion(key_id, read_body(handler, 8192))
                return 405, error("Method not allowed.", "method_not_allowed")

            if not handler.server.routes.sessions.valid(handler.headers.get("Cookie")):
                return 401, error("Sign in to manage API keys.", "session_required", "authentication_error")
            if method in ("POST", "DELETE") and handler.headers.get_all("Origin", ()) != [
                "https://" + handler.headers.get("Host", "")
            ]:
                return 403, error("A same-origin panel request is required.", "origin_mismatch")
            if path == PANEL_MODELS and method in ("GET", "HEAD"):
                return 200, {"models": self.catalog()}
            if path == KEYS and method in ("GET", "HEAD"):
                return 200, {"keys": self.list()}
            if path == KEYS and method == "POST":
                return self.create(read_body(handler, 1024).get("label"))
            match = ITEM.fullmatch(path)
            if match and method == "DELETE":
                return self.revoke(match[1])
            return 404, error("Spoon API route not found.", "not_found")
        except InvalidBody as issue:
            return issue.status, error(issue.message, issue.code)
        except (SQLiteError, ValueError, KeyError):
            return 503, error("The Spoon API is temporarily unavailable.", "unavailable", "server_error")
