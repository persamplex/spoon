from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB_ROOT = ROOT / "web"
EXTENSION_ROOT = ROOT / "extension"
ICON_ROOT = WEB_ROOT / "assets" / "icons"
DATABASE_PATH = ROOT / "database" / "spoon.db"
ADDRESS = ("0.0.0.0", 8000)

import os

ADMIN_PASSWORD = os.environ["ADMIN_PASSWORD"]
if not ADMIN_PASSWORD:
    raise RuntimeError("Empty admin password")

DEVICE_WSS_URL = os.environ.get("DEVICE_WSS_URL", "wss://hello.saow.dpdns.org/ws/devices")
