import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path


class Database:
    MIGRATIONS = (
        (1, ("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",)),
        (2, ("CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY NOT NULL, expires INTEGER NOT NULL)",)),
        (3, ("CREATE TABLE devices (id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)",)),
        (4, ("CREATE TABLE device_credentials (device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE, secret TEXT NOT NULL)",)),
        (5, ("CREATE TABLE extension_identities (device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE, public_key TEXT NOT NULL UNIQUE)",)),
        (6, (
            "CREATE TABLE request_traces (id TEXT PRIMARY KEY NOT NULL, method TEXT NOT NULL, "
            "route TEXT NOT NULL, status INTEGER NOT NULL, duration_ms REAL NOT NULL, "
            "started_at TEXT NOT NULL, started_epoch REAL NOT NULL, steps_count INTEGER NOT NULL, steps TEXT NOT NULL)",
            "CREATE INDEX request_traces_recent ON request_traces(started_epoch DESC, id DESC)",
        )),
    )

    def __init__(self, path=None):
        self.path = Path(path) if path is not None else Path(__file__).resolve().parents[1] / "database" / "spoon.db"

    @contextmanager
    def connect(self, *, write=False, timeout=10):
        connection = sqlite3.connect(self.path, timeout=timeout, isolation_level=None)
        connection.row_factory = sqlite3.Row
        try:
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute(f"PRAGMA busy_timeout = {int(timeout * 1000)}")
            connection.execute("PRAGMA synchronous = FULL")
            connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()

    def initialize(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        versions = [version for version, _ in self.MIGRATIONS]
        if versions != list(range(1, len(versions) + 1)):
            raise RuntimeError("Invalid migration sequence")
        connection = sqlite3.connect(self.path, timeout=10)
        try:
            if connection.execute("PRAGMA journal_mode = WAL").fetchone()[0] != "wal":
                raise RuntimeError("Cannot enable WAL")
        finally:
            connection.close()
        with self.connect(write=True) as connection:
            if connection.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise RuntimeError("Database integrity check failed")
            current = connection.execute("PRAGMA user_version").fetchone()[0]
            if current > len(versions):
                raise RuntimeError("Database schema is newer than application")
            for version, statements in self.MIGRATIONS:
                if version > current:
                    for statement in statements:
                        connection.execute(statement)
                    connection.execute(f"PRAGMA user_version = {version}")
            columns = connection.execute("PRAGMA table_info(settings)").fetchall()
            if [(row['name'], row['type'], row['notnull'], row['pk']) for row in columns] != [('key', 'TEXT', 1, 1), ('value', 'TEXT', 1, 0)]:
                raise RuntimeError("Unexpected settings schema")
            if connection.execute("PRAGMA foreign_key_check").fetchone() is not None:
                raise RuntimeError("Foreign key integrity check failed")

    def get_setting(self, key, default=None):
        with self.connect() as connection:
            row = connection.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
            return row[0] if row is not None else default

    def set_setting(self, key, value):
        with self.connect(write=True) as connection:
            connection.execute("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", (key, value))

    def update_setting_list(self, key, change):
        """Atomically update an application list persisted in settings."""
        with self.connect(write=True) as connection:
            row = connection.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
            values = json.loads(row[0]) if row is not None else []
            if not isinstance(values, list):
                raise ValueError("Invalid settings list")
            result = change(values)
            connection.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, json.dumps(values, separators=(",", ":"))),
            )
            return result

    def delete_setting(self, key):
        with self.connect(write=True) as connection:
            return connection.execute("DELETE FROM settings WHERE key = ?", (key,)).rowcount > 0

    def create_session(self, token, expires):
        with self.connect(write=True) as connection:
            connection.execute("DELETE FROM sessions WHERE expires <= ?", (int(time.time()),))
            connection.execute("INSERT INTO sessions VALUES (?, ?)", (token, expires))

    def session_valid(self, token, now):
        with self.connect() as connection:
            return connection.execute("SELECT 1 FROM sessions WHERE token = ? AND expires > ?", (token, now)).fetchone() is not None

    def delete_session(self, token):
        with self.connect(write=True) as connection:
            connection.execute("DELETE FROM sessions WHERE token = ?", (token,))


    def save_trace(self, entry, *, retention, max_rows):
        values = {**entry, "steps_count": len(entry["steps"]),
                  "steps": json.dumps(entry["steps"], separators=(",", ":"))}
        with self.connect(write=True, timeout=.2) as connection:
            connection.execute(
                "INSERT INTO request_traces "
                "(id,method,route,status,duration_ms,started_at,started_epoch,steps_count,steps) "
                "VALUES (:id,:method,:route,:status,:duration_ms,:started_at,:started_epoch,:steps_count,:steps) "
                "ON CONFLICT(id) DO NOTHING", values
            )
            connection.execute("DELETE FROM request_traces WHERE started_epoch < ?", (time.time() - retention,))
            connection.execute(
                "DELETE FROM request_traces WHERE id IN (SELECT id FROM request_traces "
                "ORDER BY started_epoch DESC, id DESC LIMIT -1 OFFSET ?)", (max_rows,)
            )

    def list_traces(self, limit, *, retention):
        with self.connect(timeout=.2) as connection:
            rows = connection.execute(
                "SELECT id,method,route,status,duration_ms,started_at,steps_count FROM request_traces "
                "WHERE started_epoch >= ? ORDER BY started_epoch DESC, id DESC LIMIT ?",
                (time.time() - retention, limit)
            )
            return [dict(row) for row in rows]

    def get_trace(self, trace_id, *, retention):
        with self.connect(timeout=.2) as connection:
            row = connection.execute(
                "SELECT id,method,route,status,duration_ms,started_at,steps FROM request_traces "
                "WHERE id=? AND started_epoch >= ?", (trace_id, time.time() - retention)
            ).fetchone()
        return {**dict(row), "steps": json.loads(row["steps"])} if row else None
