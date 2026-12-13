"""One authorized Playground request per authenticated device; chat content stays in RAM."""
from dataclasses import dataclass, field
from collections.abc import Callable
from sqlite3 import Error as SQLiteError
from datetime import datetime, timezone
from re import fullmatch
from threading import Lock, Timer
from time import monotonic, time
from uuid import uuid4

from tracing import MAX_ROWS, RETENTION_SECONDS

RESULTS = {"answered", "blocked", "stale", "unsupported", "draft-present", "draft-unsupported", "input-mismatch", "send-disabled", "answer-timeout", "send-unconfirmed", "sent-no-reply", "sent-but-reply-unavailable"}


def valid_id(value):
    return isinstance(value, str) and fullmatch(r"[a-f0-9]{32}", value) is not None


def plain(value, chars, byte_limit):
    if not isinstance(value, str) or not value.strip() or len(value) > chars or "\x00" in value:
        return None
    try:
        if len(value.encode()) <= byte_limit:
            return value
    except UnicodeError:
        pass
    return None


@dataclass
class Job:
    owner: str = field(repr=False)
    device: int
    publication: str
    prompt: str = field(repr=False)
    expires: float
    id: str = field(default_factory=lambda: uuid4().hex)
    started: float = field(default_factory=monotonic)
    epoch: float = field(default_factory=time)
    claimed: float | None = None
    status: str = "waiting"
    answer: str | None = field(default=None, repr=False)
    authorize: Callable[[], bool] | None = field(default=None, repr=False)
    traced: bool = False


class Playground:
    def __init__(self, database):
        self.database = database
        self.lock = Lock()
        self.jobs = {}
        self.sweeper = None

    def _expire(self, now):
        for job in list(self.jobs.values()):
            if now < job.expires:
                continue
            if job.status in {"waiting", "running"}:
                self._finish(job, "expired")
            else:
                self.jobs.pop(job.id)

    def _schedule(self):
        if self.sweeper is not None or not self.jobs:
            return
        self.sweeper = Timer(5, self._sweep)
        self.sweeper.daemon = True
        self.sweeper.start()

    def _sweep(self):
        with self.lock:
            self.sweeper = None
            self._expire(monotonic())
            self._schedule()

    def start(self, owner, device, publication, prompt, authorize=None):
        with self.lock:
            now = monotonic()
            self._expire(now)
            if len(self.jobs) >= 64 or any(
                job.device == device and job.status in {"waiting", "running"} for job in self.jobs.values()
            ):
                return None
            job = Job(owner, device, publication, prompt, now + 90, authorize=authorize)
            self.jobs[job.id] = job
            self._schedule()
            return job.id

    def snapshot(self, owner, job_id):
        with self.lock:
            self._expire(monotonic())
            job = self.jobs.get(job_id)
            if not job or job.owner != owner:
                return None
            data = {"id": job.id, "state": job.status}
            if job.status == "answered":
                data["answer"] = job.answer
            if job.traced:
                data["trace_id"] = job.id
            return data

    def cancel_waiting(self, owner, job_id):
        with self.lock:
            self._expire(monotonic())
            job = self.jobs.get(job_id)
            if not job or job.owner != owner or job.status != "waiting":
                return False
            self._finish(job, "cancelled")
            return True

    def disconnect(self, device, publication, *, state="disconnected"):
        with self.lock:
            for job in list(self.jobs.values()):
                if job.device == device and job.publication == publication and job.status in {"waiting", "running"}:
                    self._finish(job, state)

    def _authorized(self, job):
        try:
            return job.authorize() if job.authorize else self.database.session_valid(job.owner, int(time()))
        except SQLiteError:
            return False

    def exchange(self, device, publication, message):
        with self.lock:
            now = monotonic()
            self._expire(now)
            kind = message["type"]
            if kind == "playground-pull":
                for job in self.jobs.values():
                    if (job.device == device and job.publication == publication and job.status == "waiting"
                            and self._authorized(job)):
                        # Atomically claim and consume the prompt before wire delivery.
                        job.status, job.claimed, job.expires = "running", now, now + 55
                        prompt, job.prompt = job.prompt, ""
                        return {"id": job.id, "prompt": prompt}
                return {}
            if kind != "playground-finish":
                return {}
            job = self.jobs.get(message.get("id")) if valid_id(message.get("id")) else None
            if (not job or job.device != device or job.publication != publication or job.status != "running"):
                return {}
            status = message.get("state")
            if not isinstance(status, str) or status not in RESULTS:
                return {}
            reply = plain(message.get("answer"), 2400, 6000) if status == "answered" else None
            if status == "answered" and reply is None:
                return {}
            self._finish(job, status, reply)
            return {"id": job.id, "state": job.status}

    def _finish(self, job, status, answer=None):
        now = monotonic()
        duration = round((now - job.started) * 1000)
        job.prompt, job.status, job.answer, job.expires = "", status, answer, now + 120
        steps = [{"name": "playground.request", "elapsed_ms": 0, "input": {"device_id": job.device}}]
        if job.claimed is not None:
            steps.append({"name": "playground.claimed-on-device",
                          "elapsed_ms": round((job.claimed-job.started)*1000)})
        steps.append({"name": "playground.result", "elapsed_ms": duration, "output": {"state": status}})
        try:
            self.database.save_trace({"id": job.id, "method": "PLAYGROUND", "route": "test",
                "status": 200 if status == "answered" else 422, "duration_ms": duration, "steps": steps,
                "started_at": datetime.fromtimestamp(job.epoch, timezone.utc).isoformat(timespec="milliseconds"),
                "started_epoch": job.epoch}, retention=RETENTION_SECONDS, max_rows=MAX_ROWS)
            job.traced = True
        except SQLiteError:
            # Result delivery cannot be retried after a send because diagnostic persistence failed.
            pass
