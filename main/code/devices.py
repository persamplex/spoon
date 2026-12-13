import hmac
import secrets
import sqlite3
import time
import unicodedata
from extension_identity import new_public_key

class Devices:
    def __init__(self, database):
        self.database = database

    def list(self):
        with self.database.connect() as db:
            return [dict(row) for row in db.execute("SELECT id, name, created_at FROM devices ORDER BY id")]

    def get(self, device_id):
        with self.database.connect() as db:
            row = db.execute("SELECT id, name FROM devices WHERE id=?", (device_id,)).fetchone()
            return dict(row) if row else None

    def package_config(self, device_id, wss_url):
        with self.database.connect(write=True) as db:
            device = db.execute("SELECT id, name FROM devices WHERE id=?", (device_id,)).fetchone()
            if device is None:
                return None
            row = db.execute("SELECT secret FROM device_credentials WHERE device_id=?", (device_id,)).fetchone()
            secret = row["secret"] if row else secrets.token_urlsafe(32)
            if row is None:
                db.execute("INSERT INTO device_credentials VALUES (?,?)", (device_id, secret))
            identity = db.execute("SELECT public_key FROM extension_identities WHERE device_id=?", (device_id,)).fetchone()
            key = identity["public_key"] if identity else new_public_key()
            if identity is None:
                db.execute("INSERT INTO extension_identities VALUES (?,?)", (device_id, key))
            return {**dict(device), "secret": secret, "wss_url": wss_url}, key

    def verify_secret(self, device_id, secret):
        with self.database.connect() as db:
            row = db.execute("SELECT secret FROM device_credentials WHERE device_id=?", (device_id,)).fetchone()
        return row is not None and hmac.compare_digest(row["secret"], secret)

    @staticmethod
    def _last_id(db):
        # Deleted IDs must never be reassigned to another private ZIP.
        return db.execute(
            "SELECT max(COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key='devices.last_id'), 0), "
            "COALESCE((SELECT max(id) FROM devices), 0))"
        ).fetchone()[0]

    @staticmethod
    def _remember_id(db, device_id):
        db.execute(
            "INSERT INTO settings (key, value) VALUES ('devices.last_id', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (str(device_id),)
        )

    def delete(self, device_id):
        with self.database.connect(write=True) as db:
            last_id = self._last_id(db)
            removed = db.execute("DELETE FROM devices WHERE id=?", (device_id,)).rowcount == 1
            if removed:
                self._remember_id(db, last_id)
            return removed

    def create(self, name):
        if not isinstance(name, str):
            return 400, {"error": "Invalid device name."}
        name = unicodedata.normalize("NFKC", name).strip()
        if not 1 <= len(name) <= 80 or any(unicodedata.category(c).startswith("C") for c in name):
            return 400, {"error": "Invalid device name."}
        try:
            with self.database.connect(write=True) as db:
                device_id = self._last_id(db) + 1
                db.execute("INSERT INTO devices(id,name,name_key,created_at) VALUES (?,?,?,?)",
                           (device_id, name, name.casefold(), int(time.time())))
                self._remember_id(db, device_id)
                return 201, {"id": device_id, "name": name}
        except sqlite3.IntegrityError:
            return 409, {"error": "Device name already exists."}
