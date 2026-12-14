"""로컬에 모의 배포와 검토한 값만 기록한다. 원본 API 응답은 보관하지 않는다."""

from __future__ import annotations

import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from datetime import UTC, datetime


def stamp(value=None):
    return (
        datetime.fromtimestamp(value if value is not None else time.time(), UTC)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )


class Store:
    def __init__(self, settings):
        settings.home.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = settings.home / "desk.sqlite3"
        self.workspace = settings.workspace
        with self.connect() as db:
            db.executescript("""
            CREATE TABLE IF NOT EXISTS demos(name TEXT PRIMARY KEY, data TEXT NOT NULL, finish REAL);
            CREATE TABLE IF NOT EXISTS flags(item TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS journal(
              id INTEGER PRIMARY KEY, bucket TEXT NOT NULL, entry TEXT NOT NULL UNIQUE,
              created TEXT NOT NULL,name TEXT NOT NULL, action TEXT NOT NULL,
              was TEXT, target TEXT, result TEXT NOT NULL, subject TEXT, code TEXT);
            CREATE TABLE IF NOT EXISTS accepted_generation(
              entry TEXT PRIMARY KEY, generation INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS activity ON journal(bucket, id DESC);
            """)
        self.path.chmod(0o600)

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=3)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def start(self, plan):
        entry = uuid.uuid4().hex
        subject = plan.get("uid") or None
        with self.connect() as db:
            db.execute(
                "INSERT INTO journal(bucket,entry,created,name,action,was,target,result,subject) VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    self.workspace,
                    entry,
                    stamp(),
                    plan["name"],
                    plan["action"],
                    json.dumps(plan["before"]),
                    json.dumps(plan["after"]),
                    "sent",
                    subject,
                ),
            )
        return entry

    def finish(self, entry, result, code="", uid=None, generation=None):
        with self.connect() as db:
            db.execute(
                "UPDATE journal SET result=?, code=?,subject=COALESCE(?,subject) WHERE bucket=? AND entry=?",
                (result, code, uid, self.workspace, entry),
            )

            if result == "accepted" and generation is not None:
                db.execute(
                    "INSERT INTO accepted_generation(entry, generation) VALUES (?,?)",
                    (entry, generation),
                )

    def verification(self, uid, item):
        """기록한 요청과 지금 관측한 배포를 비교한다. 적용 당시의 성공을 추정하지 않는다."""
        with self.connect() as db:
            row = db.execute(
                "SELECT j.id,j.action,j.target,j.result,j.subject,g.generation "
                "FROM journal j LEFT JOIN accepted_generation g ON g.entry=j.entry "
                "WHERE j.bucket=? AND j.name=? AND j.result!='rejected' "
                "ORDER BY j.id DESC LIMIT 1",
                (self.workspace, item["name"]),
            ).fetchone()
        if not row:
            return None
        generation = row["generation"]
        if row["result"] != "accepted":
            result = "unknown"
        elif not uid or row["subject"] != uid:
            result = "replaced"
        elif row["action"] == "delete":
            result = "deleting" if item["phase"] == "deleting" else "unknown"
        elif generation is None:
            result = "legacy"
        elif (
            generation != item["generation"]
            or not item["current"]
            or json.loads(row["target"]) != item["current"]
        ):
            result = "changed"
        else:
            result = item["phase"]
        return {
            "id": row["id"], "action": row["action"],
            "generation": generation, "result": result,
        }

    def history(self, before=None, name=None, limit=50):
        extra = ""
        args = [self.workspace]
        if before:
            extra += " AND id<?"
            args.append(before)
        if name:
            extra += " AND name=?"
            args.append(name)
        with self.connect() as db:
            rows = db.execute(
                "SELECT id,entry,created,name,action,was,target,result,code FROM journal WHERE bucket=?"
                + extra
                + " ORDER BY id DESC LIMIT ?",
                [*args, limit],
            ).fetchall()
        return [
            {
                "id": r["id"],
                "entry": r["entry"],
                "created": r["created"],
                "name": r["name"],
                "action": r["action"],
                "before": json.loads(r["was"]),
                "after": json.loads(r["target"]),
                "result": r["result"],
                "code": r["code"],
            }
            for r in rows
        ]

    def previous(self, uid, name, current):
        with self.connect() as db:
            row = db.execute(
                "SELECT was,target,result FROM journal WHERE bucket=? AND name=? AND subject=? AND result!='rejected' ORDER BY id DESC LIMIT 1",
                (self.workspace, name, uid),
            ).fetchone()
        if row and row["result"] == "accepted" and json.loads(row["target"]) == current:
            return json.loads(row["was"])
        return None
