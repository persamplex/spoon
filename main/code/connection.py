"""Authenticated device presence and the small, bounded WebSocket protocol."""
import base64
import hashlib
import json
import secrets
from sqlite3 import Error as SQLiteError
from re import fullmatch
import socket
import struct
import threading
import time
from device_model import shared_model

PATH = "/ws/devices"
GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
HEARTBEAT = 20
TIMEOUT = 55
MAX_MESSAGE = 512
PLAYGROUND_BINDING_SECONDS = 100
PLAYGROUND_READY_SECONDS = 6


class ProtocolError(Exception):
    pass


def read_frame(stream, max_message=MAX_MESSAGE):
    head = stream.read(2)
    if len(head) != 2:
        raise EOFError
    first, second = head
    opcode = first & 15
    size = second & 127
    if first != 128 + opcode or opcode not in (1, 8, 9, 10) or not second & 128:
        raise ProtocolError
    if size == 127:
        raise ProtocolError
    if size == 126 and opcode == 1:
        raw = stream.read(2)
        if len(raw) != 2:
            raise EOFError
        size = int.from_bytes(raw, "big")
        if size < 126:
            raise ProtocolError
    if size > max_message or opcode != 1 and size > 125:
        raise ProtocolError
    mask, payload = stream.read(4), stream.read(size)
    if len(mask) != 4 or len(payload) != size:
        raise EOFError
    return opcode, bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))


def write_frame(stream, opcode, payload):
    size = len(payload)
    head = bytes((128 | opcode, size)) if size < 126 else bytes((128 | opcode, 126)) + struct.pack("!H", size)
    stream.write(head + payload)
    stream.flush()


def send_json(stream, obj):
    write_frame(stream, 1, json.dumps(obj, separators=(",", ":")).encode())


def read_json(stream, output, on_pong=None, max_message=MAX_MESSAGE):
    # Bound control frames for each application message as well.
    for _ in range(8):
        opcode, payload = read_frame(stream, max_message)
        if opcode == 8:
            write_frame(output, 8, struct.pack("!H", 1000))
            raise EOFError
        if opcode == 9:
            write_frame(output, 10, payload)
        if opcode == 10 and on_pong is not None:
            on_pong(payload)
        if opcode == 1:
            try:
                obj = json.loads(payload.decode("utf-8"))
            except RecursionError as exc:
                raise ProtocolError from exc
            if not isinstance(obj, dict):
                raise ProtocolError
            return obj
    raise ProtocolError


class Presence:
    """Only samples on the current socket can update its presence."""
    def __init__(self, sock):
        self.socket = sock
        self.deadline = time.monotonic() + TIMEOUT
        self.pending = None
        self.sample = None
        self.model = None
        self.publication = None
        self.playground_at = None
        self.playground_ready_at = None
        self.trace_at = 0

    def probe(self, output):
        nonce = secrets.token_bytes(12)
        self.pending = (nonce, time.monotonic())
        write_frame(output, 9, nonce)

    def pong(self, payload):
        if self.pending is None or payload != self.pending[0]:
            return
        _, started = self.pending
        self.pending = None
        received = time.monotonic()
        if received - started < HEARTBEAT:
            self.sample = (round((received - started) * 1000), int(time.time()), received)

    def snapshot(self, now):
        sample = self.sample
        status = {"online": True, "ping_ms": None, "ping_at": None}
        if sample is not None and now - sample[2] <= 2 * HEARTBEAT:
            status.update(ping_ms=sample[0], ping_at=sample[1])
        if self.model is not None:
            status["published_model"] = self.model
            ready = self.playground_bound(now)
            status["playground_state"] = "unarmed" if not ready else (
                "ready" if self.playground_ready_at is not None
                and now - self.playground_ready_at < PLAYGROUND_READY_SECONDS else "standby"
            )
            if ready:
                status["playground_ready"] = True
        return status

    def playground_bound(self, now):
        return self.playground_at is not None and now - self.playground_at < PLAYGROUND_BINDING_SECONDS


class Connections:
    def __init__(self, verify, trace_sink=None, playground=None):
        self.verify = verify
        self.trace_sink = trace_sink
        self.playground = playground
        self.lock = threading.Lock()
        self.registration_lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(32)
        self.sessions = {}

    def presence(self):
        with self.lock:
            now = time.monotonic()
            return {key: session.snapshot(now) for key, session in self.sessions.items() if session.deadline > now}

    def start_playground(self, owner, device, model, prompt, *, authorize=None):
        with self.lock:
            session = self.sessions.get(device)
            now = time.monotonic()
            if (self.playground is None or session is None or session.deadline <= now
                    or session.publication is None or session.model != model or not session.playground_bound(now)):
                return 409, {"error": "The selected publication is no longer online."}
            job = self.playground.start(owner, device, session.publication, prompt, authorize)
            return (201, {"id": job}) if job else (409, {"error": "A test is already pending on this device."})

    @staticmethod
    def _disconnect(session):
        if session is not None:
            try:
                session.socket.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    def _register(self, device_id, secret, sock):
        with self.registration_lock:
            if not self.verify(device_id, secret):
                return None
            session = Presence(sock)
            with self.lock:
                previous = self.sessions.get(device_id)
                self.sessions[device_id] = session
            self._disconnect(previous)
            if self.playground and previous and previous.publication:
                self.playground.disconnect(device_id, previous.publication)
            return session

    def revoke(self, device_id, remove_device):
        """Remove credentials and presence across a single registration boundary."""
        with self.registration_lock:
            if not remove_device(device_id):
                return False, False
            with self.lock:
                previous = self.sessions.pop(device_id, None)
            self._disconnect(previous)
            if self.playground and previous and previous.publication:
                self.playground.disconnect(device_id, previous.publication)
            return True, previous is not None

    def handle(self, request):
        headers = request.headers
        request.close_connection = True
        key = headers.get("Sec-WebSocket-Key", "")
        try:
            valid_key = len(base64.b64decode(key, validate=True)) == 16
        except ValueError:
            valid_key = False
        if (not valid_key or headers.get("Sec-WebSocket-Version") != "13"
                or headers.get("Upgrade", "").lower() != "websocket"
                or "upgrade" not in {x.strip() for x in headers.get("Connection", "").lower().split(",")}):
            request.send_error(400)
            return
        if not self.slots.acquire(blocking=False):
            request.send_error(503)
            return
        device_id = None
        sock = request.connection
        session = None
        try:
            request.send_response(101)
            request.send_header("Upgrade", "websocket")
            request.send_header("Connection", "Upgrade")
            request.send_header("Sec-WebSocket-Accept", base64.b64encode(hashlib.sha1((key + GUID).encode("ascii")).digest()).decode())
            request.end_headers()
            sock.settimeout(5)
            auth = read_json(request.rfile, request.wfile)
            device_id = auth.get("id")
            secret = auth.get("secret")
            if (auth.get("type") != "auth" or type(device_id) is not int or not 0 < device_id < 10**18
                    or not isinstance(secret, str) or not secret.isascii() or len(secret) != 43):
                write_frame(request.wfile, 8, struct.pack("!H", 1008))
                return
            session = self._register(device_id, secret, sock)
            if session is None:
                write_frame(request.wfile, 8, struct.pack("!H", 1008))
                return
            ready = {"type": "ready", "heartbeat": HEARTBEAT}
            if self.trace_sink is not None:
                ready["studio_trace"] = 1
            if self.playground:
                ready["playground"] = 1
            send_json(request.wfile, ready)
            sock.settimeout(TIMEOUT)
            def on_pong(payload):
                with self.lock:
                    if self.sessions.get(device_id) is session:
                        session.pong(payload)

            session.probe(request.wfile)
            next_probe = time.monotonic() + HEARTBEAT - 1
            while True:
                message = read_json(request.rfile, request.wfile, on_pong, 8192 if self.trace_sink or self.playground else MAX_MESSAGE)
                if message.get("type") == "studio-trace" and self.trace_sink:
                    if set(message) != {"type", "trace"} or not isinstance(message["trace"], dict):
                        raise ProtocolError
                    trace = message["trace"]
                    local_id = trace.get("id")
                    if not isinstance(local_id, str) or fullmatch(r"[0-9a-f]{32}", local_id) is None:
                        raise ProtocolError
                    with self.lock:
                        now = time.monotonic()
                        if self.sessions.get(device_id) is not session or now >= session.deadline:
                            return
                        busy = now - session.trace_at < .25
                        if not busy:
                            session.trace_at = now
                    try:
                        stored = None if busy else self.trace_sink.store(device_id, trace)
                    except SQLiteError:
                        stored, busy = None, True
                    send_json(request.wfile, {"type": "studio-trace-result", "id": local_id,
                                             "trace_id": stored, "retry": busy})
                    continue
                kind = message.get("type")
                if isinstance(kind, str) and kind in {"playground-pull", "playground-standby", "playground-unarm", "playground-poll", "playground-claim", "playground-finish"} and self.playground:
                    request_id = message.get("request")
                    if not isinstance(request_id, str) or not fullmatch(r"[a-f0-9]{32}", request_id):
                        raise ProtocolError
                    with self.lock:
                        if self.sessions.get(device_id) is not session or session.deadline <= time.monotonic():
                            return
                        active = session.publication == message.get("publication") and session.publication is not None
                        result = {}
                        if active:
                            now = time.monotonic()
                            if kind in {"playground-pull", "playground-standby"}:
                                session.playground_at = now
                                session.playground_ready_at = now if kind == "playground-pull" else None
                            if kind == "playground-standby":
                                result = {"standby": True}
                            elif kind == "playground-unarm":
                                session.playground_at = session.playground_ready_at = None
                                self.playground.disconnect(device_id, session.publication, state="stale")
                                result = {"unarmed": True}
                            else:
                                result = self.playground.exchange(device_id, session.publication, message)
                    send_json(request.wfile, {"type": "playground-result", "request": request_id, **result})
                    continue
                heartbeat = message == {"type": "heartbeat"}
                published = None if heartbeat else shared_model(message)
                if not heartbeat and published is None:
                    raise ProtocolError
                with self.lock:
                    if self.sessions.get(device_id) is not session:
                        return
                    now = time.monotonic()
                    if heartbeat:
                        session.deadline = now + TIMEOUT
                    else:
                        if self.playground and session.publication:
                            self.playground.disconnect(device_id, session.publication)
                        session.model = published
                        session.publication = message["request"]
                        session.playground_at = session.playground_ready_at = None
                if not heartbeat:
                    send_json(request.wfile, {"type": "model-published", "request": message["request"]})
                    continue
                send_json(request.wfile, {"type": "heartbeat"})
                if now >= next_probe:
                    session.probe(request.wfile)
                    next_probe = now + HEARTBEAT - 1
        except (OSError, EOFError):
            pass
        except (ProtocolError, ValueError):
            try:
                write_frame(request.wfile, 8, struct.pack("!H", 1002))
            except OSError:
                pass
        finally:
            with self.lock:
                if session is not None and self.sessions.get(device_id) is session:
                    self.sessions.pop(device_id, None)
            if self.playground and session and session.publication:
                self.playground.disconnect(device_id, session.publication)
            self.slots.release()
