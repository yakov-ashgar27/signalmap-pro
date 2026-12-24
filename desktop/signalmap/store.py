"""שמירת מפות ותור הורדות ב-SQLite."""

from __future__ import annotations

import json
import sqlite3
import threading


class Store:
    def __init__(self, path):
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("CREATE TABLE IF NOT EXISTS maps (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, body TEXT NOT NULL)")
        self.db.execute("CREATE TABLE IF NOT EXISTS downloads (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
        self.db.commit()

    def _write(self, sql: str, args: tuple) -> int:
        with self.lock, self.db:
            return self.db.execute(sql, args).rowcount

    def _read(self, sql: str) -> list:
        with self.lock:
            return [json.loads(row[0]) for row in self.db.execute(sql)]

    def maps(self) -> list[dict]:
        return self._read("SELECT body FROM maps ORDER BY updated DESC")

    def save_map(self, body: dict) -> None:
        self._write("INSERT OR REPLACE INTO maps VALUES (?,?,?)", (body["id"], int(body.get("updated") or 0), json.dumps(body, ensure_ascii=False)))

    def delete_map(self, ident: str) -> bool:
        return self._write("DELETE FROM maps WHERE id=?", (ident,)) > 0

    def downloads(self) -> list[dict]:
        return self._read("SELECT body FROM downloads ORDER BY rowid")

    def save_download(self, body: dict) -> None:
        self._write("INSERT INTO downloads VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body", (body["id"], json.dumps(body, ensure_ascii=False)))

    def delete_download(self, ident: str) -> None:
        self._write("DELETE FROM downloads WHERE id=?", (ident,))
