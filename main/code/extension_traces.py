"""Allowlisted ingestion of completed Studio traces from an authenticated device."""
from datetime import datetime, timezone
from hashlib import sha256
import re
from time import time

from tracing import MAX_ROWS, MAX_STEPS, RETENTION_SECONDS

OPERATIONS = frozenset("""
models:record models:finish models:test models:publish models:unpublish models:stop models:save models:remove
elements:capture elements:pick elements:lock elements:parent elements:child elements:test
elements:cancel elements:save elements:remove elements:validate
workflow:record workflow:test workflow:save workflow:stop workflow:remove
playground:readiness playground:dispatch
""".split())
OK = frozenset("passed verified published unpublished validated recorded saved done idle cleared unchanged no-status answered".split())
CODES = OK | frozenset("""
failed blocked hidden covered missing changed stale busy unverified unsupported ambiguous skipped unsafe
draft-not-written draft-protected wrong-kind unsupported-draft input-missing send-missing answer-missing
dispatched applied matched clicked not-configured dialog-blocked interaction-blocked not-rendered
disabled exception timeout validation-timeout unconfirmed unstable recapture limit shadow secure-context
recording capturing unsupported-selection answer-mismatch answer-timeout answer-unconfirmed
sent-no-reply sent-but-reply-unavailable reply-observation-stopped echo-ambiguous answer-too-large reply-not-publicly-rendered no-fresh-reply echo-marker-missing echo-not-fresh echo-not-public echo-text-mismatch echo-replaced
different-form different-destination background-editor editor-busy protected-input draft-changed
cancelled not-visible visible detached no-layout-box aria-hidden inert-ancestor hidden-attribute
css-display-or-content-visibility css-visibility-hidden css-opacity-zero signature-not-found
target-replaced target-not-eligible target-not-at-hit-point exact-match-not-rendered exact-match-not-visible
unique-visible-match multiple-rendered-matches multiple-visible-matches transparent-native-value-control
native-modal aria-modal modal-has-focus modal-covers-target target-inside-dialog page-declared-block
before-write check-input write-input before-send click-send wait-for-reply finished
turn-started input-confirmed send-attempted reply-matched dialog-observed
publication-acknowledged publication-missing binding-stale permission-revoked origin-changed session-changed
session-missing operation-busy model-changed tab-inactive window-unfocused frame-unfocused frame-active
document-hidden document-frozen studio-minimized studio-closed socket-unavailable poll-unacknowledged poll-acknowledged
eligible standby unarmed locate insert dispatch echo reply target publication binding transport frame answered attempted draft-present draft-unsupported input-mismatch send-disabled
button input select option textarea label div span a svg summary details other range text checkbox radio
slider switch menuitem tab combobox same-tag-only exact
mapping-unavailable unsupported-editor single-line-input editor-unsettled answer-busy element-blocked studio-unavailable human-edit
input-replaced send-replaced write-normalized write-changed send-still-disabled input-disabled input-covered
send-covered input-not-interactive send-not-interactive insert-check-failed exposed offscreen obscured
location-changed input-binding-changed send-binding-changed
""".split())
HINTS = frozenset("data-testid data-test data-cy data-value data-key aria-label title name id text icon shape class context".split())
ID = re.compile(r"[a-f0-9]{32}")


def number(value, maximum=180_000):
    return value if type(value) is int and 0 <= value <= maximum else None


def code(value):
    return value if isinstance(value, str) and value in CODES else "other"


def fields(row, numbers=(), codes=(), flags=()):
    if not isinstance(row, dict):
        return {}
    result = {key: number(row.get(key)) for key in numbers}
    result.update({key: code(row[key]) for key in codes if key in row})
    result.update({key: row.get(key) for key in flags if type(row.get(key)) is bool})
    return {key: value for key, value in result.items() if value is not None}


def items(value, limit):
    return value[:limit] if isinstance(value, list) else ()


def node(row):
    summary = fields(row, codes=("tag", "type", "state", "role"))
    if isinstance(row, dict):
        summary["reasons"] = [code(reason) for reason in items(row.get("reasons"), 8)]
    return summary


def lookup(row):
    summary = fields(row, numbers=("candidates", "comparable", "exact", "visible", "renderedMatches"),
                     codes=("reason", "scope"))
    if isinstance(row, dict):
        summary["hints"] = [hint for hint in items(row.get("hints"), 6) if isinstance(hint, str) and (
            hint in HINTS or re.fullmatch(r"[1-6]:[^:]+", hint) and hint.split(":", 1)[1] in HINTS)]
        summary["controls"] = [{"target": node(entry.get("target")),
                                "nearby": [node(item) for item in items(entry.get("nearby"), 6)]}
                               for entry in items(row.get("controls"), 2) if isinstance(entry, dict)]
    return summary


def build_trace(device, data, now):
    if not isinstance(data, dict):
        return None
    local_id, operation = data.get("id"), data.get("operation")
    if not isinstance(local_id, str) or not ID.fullmatch(local_id) or not isinstance(operation, str) or operation not in OPERATIONS:
        return None
    trace_id = sha256(f"studio:{device}:{local_id}".encode()).hexdigest()[:32]
    duration = number(data.get("duration")) or 0
    state = code(data.get("state"))
    detail = data.get("detail")
    detail = detail if isinstance(detail, dict) else {}
    epoch = number(data.get("started"), 9_000_000_000_000)
    started = min(now, max(now - RETENTION_SECONDS + 1, epoch / 1000)) if epoch is not None else now
    steps = [{"name": "studio.operation.start", "elapsed_ms": 0, "input": {"device_id": device, "operation": operation}}]
    summary = fields(data, numbers=("index",), codes=("state", "reason"))
    if operation == "elements:validate":
        summary.update(fields(detail, numbers=("attempted", "completed"), codes=("stoppedAt",)))
        checks = [code(item) for item in items(detail.get("checks"), 3)]
        if checks:
            summary["checks"] = checks
        for event in items(detail.get("events"), MAX_STEPS - 2):
            if not isinstance(event, dict):
                continue
            safe = fields(event, numbers=("turn",), codes=("phase", "cause"),
                          flags=("native", "ariaModal", "alertDialog", "hasEmailOrPasswordField"))
            steps.append({"name": "validation." + code(event.get("event")),
                          "elapsed_ms": min(duration, number(event.get("atMs")) or 0), "output": safe})
        if "completed" in summary and summary["completed"] != 2:
            state = "failed"
    elif operation == "models:test":
        summary.update(fields(detail, numbers=("total",), codes=("cause",)))
        elapsed = 0
        for step in items(detail.get("steps"), 8):
            if not isinstance(step, dict):
                continue
            elapsed += number(step.get("elapsedMs")) or 0
            safe = fields(step, numbers=("step", "locateAttempts", "verifyAttempts"),
                          codes=("result",), flags=("dispatched",))
            safe["lookup"] = lookup(step.get("lastLookup"))
            steps.append({"name": "replay.step", "elapsed_ms": min(duration, elapsed), "output": safe})
    elif operation == "playground:readiness":
        summary.update(fields(detail, codes=("stage",)))
    elif operation == "playground:dispatch":
        job_id = detail.get("jobId")
        build = detail.get("build")
        if isinstance(build, str) and re.fullmatch(r"[0-9]{1,5}(?:\.[0-9]{1,5}){2,3}", build):
            summary["build"] = build
        if isinstance(job_id, str) and ID.fullmatch(job_id):
            summary["job_id"] = job_id
        for step in items(detail.get("steps"), 12):
            if not isinstance(step, dict):
                continue
            safe = fields(step, codes=("phase", "outcome", "input", "send", "answer", "cause",
                                      "inputSurface", "sendSurface", "replyGate", "echoReason"),
                          flags=("documentVisible", "documentFocused", "studioAvailable", "inputConnected",
                                 "inputFocused", "sendConnected", "sendDisabled", "inputHasText", "inputMatches",
                                 "inputEverMatched", "inputNormalized", "destinationAllowed", "dispatchAttempted"))
            safe.update({key: step[key] for key in ("requestedLines", "observedLines", "paragraphCount", "breakCount", "renderedLines", "blankLines", "echoRows", "echoEligible", "echoPublic", "echoExact")
                         if type(step.get(key)) is int and 0 <= step[key] <= 128})
            if step.get("inputKind") in ("input", "textarea", "div", "p", "span"):
                safe["inputKind"] = step["inputKind"]
            if step.get("layoutChoice") in ("native-layout", "plain-text", "paragraph-layout", "line-break-layout",
                                            "inline-pre-wrap", "unsupported-layout"):
                safe["layoutChoice"] = step["layoutChoice"]
            steps.append({"name": "playground." + code(step.get("phase")),
                          "elapsed_ms": min(duration, number(step.get("elapsedMs")) or 0), "output": safe})
    elif isinstance(data.get("results"), list):
        summary["steps"] = [code(item) for item in items(data["results"], 8)]
    steps.append({"name": "studio.operation.finish", "elapsed_ms": duration, "output": summary})
    return {"id": trace_id, "method": "STUDIO", "route": operation,
            "status": 200 if state in OK else 422, "duration_ms": duration,
            "started_at": datetime.fromtimestamp(started, timezone.utc).isoformat(timespec="milliseconds"),
            "started_epoch": started, "steps": steps}


class ExtensionTraces:
    def __init__(self, database):
        self.database = database

    def store(self, device, data):
        entry = build_trace(device, data, time())
        if entry is None:
            return None
        self.database.save_trace(entry, retention=RETENTION_SECONDS, max_rows=MAX_ROWS)
        return entry["id"]
