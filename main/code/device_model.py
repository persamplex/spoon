"""Allowlist for one explicitly published Studio model per live device."""
import re
import unicodedata
from urllib.parse import urlsplit


def shared_model(message):
    if set(message) != {"type", "request", "origin", "name"} or message.get("type") != "publish-model":
        return None
    origin, name, request = (message[key] for key in ("origin", "name", "request"))
    if not all(isinstance(value, str) for value in (origin, name, request)):
        return None
    if not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", request):
        return None
    if not 1 <= len(name) <= 60 or name != name.strip() or any(
        unicodedata.category(char).startswith("C") for char in name
    ):
        return None
    if not 1 <= len(origin) <= 260 or any(ord(char) < 33 or ord(char) > 126 for char in origin):
        return None
    try:
        parts = urlsplit(origin)
        port = parts.port
    except ValueError:
        return None
    if (
        parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None
        or origin != f"{parts.scheme}://{parts.netloc}" or port == 0
    ):
        return None
    return {"origin": origin, "name": name}
