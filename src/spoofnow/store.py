"""SQLite persistence: saved places, history, settings, schedules."""

import json
import os
import sqlite3
import sys
import time
from pathlib import Path

DATA_DIR = (Path.home() / "Library/Application Support/SpoofNow" if sys.platform == "darwin"
            else Path.home() / ".spoofnow")
if os.environ.get("SPOOFNOW_FAKE_DEVICE"):  # dev runs never touch the real app's data or its root helper's files
    DATA_DIR = DATA_DIR.with_name(DATA_DIR.name + "-fake")

DEFAULT_SETTINGS = {"restore_on_quit": True, "units": "kmh", "jitter_m": 0, "theme": "dark",
                    "remote_enabled": False, "phone_address": "", "auto_ready": True,
                    "lid_awake": "off",  # off | spoofed | open
                    "default_udid": None}  # phone to connect first (at launch, or when several are around)
HISTORY_LIMIT = 50


class Store:
    def __init__(self, path: Path | None = None):
        path = path or DATA_DIR / "spoofnow.db"
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS places (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
                lat REAL NOT NULL, lon REAL NOT NULL, created REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, name TEXT,
                lat REAL NOT NULL, lon REAL NOT NULL, at REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS schedules (id INTEGER PRIMARY KEY, at REAL NOT NULL,
                kind TEXT NOT NULL, payload TEXT NOT NULL, label TEXT);
        """)

    def _rows(self, sql, *args):
        return [dict(r) for r in self.db.execute(sql, args)]

    def _write(self, sql, *args) -> int:
        with self.db:
            return self.db.execute(sql, args).lastrowid

    # places
    def places(self):
        return self._rows("SELECT * FROM places ORDER BY created DESC")

    def add_place(self, name, lat, lon):
        return self._write("INSERT INTO places (name, lat, lon, created) VALUES (?,?,?,?)", name, lat, lon, time.time())

    def rename_place(self, pid, name) -> bool:
        with self.db:
            return self.db.execute("UPDATE places SET name=? WHERE id=?", (name, pid)).rowcount > 0

    def delete_place(self, pid):
        self._write("DELETE FROM places WHERE id=?", pid)

    # history
    def history(self):
        return self._rows("SELECT * FROM history ORDER BY at DESC")

    def add_history(self, name, lat, lon):
        last = self._rows("SELECT * FROM history ORDER BY at DESC LIMIT 1")
        if last and abs(last[0]["lat"] - lat) < 1e-6 and abs(last[0]["lon"] - lon) < 1e-6:
            self._write("UPDATE history SET at=?, name=coalesce(?, name) WHERE id=?", time.time(), name, last[0]["id"])
        else:
            self._write("INSERT INTO history (name, lat, lon, at) VALUES (?,?,?,?)", name, lat, lon, time.time())
        self._write("DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY at DESC LIMIT ?)",
                    HISTORY_LIMIT)

    def clear_history(self):
        self._write("DELETE FROM history")

    # settings
    def settings(self):
        s = dict(DEFAULT_SETTINGS)
        for r in self._rows("SELECT * FROM settings"):
            k, v = r["key"], json.loads(r["value"])
            default = DEFAULT_SETTINGS.get(k, ...)
            # a value of the wrong type (older build, hand edit) falls back to the default instead of crashing later
            if default is not ... and (default is None or isinstance(v, type(default)) or (type(default) is int and isinstance(v, float))):
                s[k] = v
        return s

    def secret(self, key: str, make=None):
        """An internal value kept out of settings(): the remote key, the last phone's UDID."""
        row = self._rows("SELECT value FROM settings WHERE key=?", key)
        if row:
            return json.loads(row[0]["value"])
        if make is None:
            return None
        value = make()
        self.set_secret(key, value)
        return value

    def set_secret(self, key: str, value) -> None:
        self._write("INSERT OR REPLACE INTO settings VALUES (?,?)", key, json.dumps(value))

    def update_settings(self, changes: dict):
        with self.db:
            for k, v in changes.items():
                if k in DEFAULT_SETTINGS:
                    self.db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (k, json.dumps(v)))

    # schedules
    def schedules(self):
        return [{**r, "payload": json.loads(r["payload"])} for r in self._rows("SELECT * FROM schedules ORDER BY at")]

    def add_schedule(self, at, kind, payload, label):
        return self._write("INSERT INTO schedules (at, kind, payload, label) VALUES (?,?,?,?)",
                           at, kind, json.dumps(payload), label)

    def delete_schedule(self, sid):
        self._write("DELETE FROM schedules WHERE id=?", sid)
