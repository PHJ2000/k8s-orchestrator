"""한 작업대의 검토 대기열. 모든 접근은 Desk의 변경 잠금 안에서 수행한다."""

from __future__ import annotations

import secrets
import time

from .schemas import DeskError

WINDOW = 180
MAX_PENDING = 100
MAX_RECEIPTS = 256


class Approvals:
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.pending: dict[str, dict] = {}
        # 취소 응답이 유실되면 원래 기한까지만 같은 소유자의 재시도를 인정한다.
        self.cancelled: dict[str, tuple[str, float]] = {}

    def _prune(self, now):
        self.pending = {
            key: p for key, p in self.pending.items() if p["deadline"] > now
        }
        self.cancelled = {
            key: receipt for key, receipt in self.cancelled.items() if receipt[1] > now
        }

    def issue(self, plan):
        now = self.clock()
        self._prune(now)
        if len(self.pending) >= MAX_PENDING:
            raise DeskError(
                "busy",
                "검토 중인 변경이 너무 많습니다. 잠시 후 다시 시도하세요.",
                429,
            )
        ticket = secrets.token_urlsafe(24)
        self.pending[ticket] = {**plan, "deadline": now + WINDOW}
        return ticket

    def _current(self, ticket, owner):
        plan = self.pending.get(ticket)
        if not plan or plan["owner"] != owner:
            raise DeskError(
                "expired",
                "사용했거나 취소·만료된 검토입니다. 배포 상태와 변경 기록을 확인하세요.",
                409,
            )
        return plan

    def cancel(self, ticket, owner):
        self._prune(self.clock())
        receipt = self.cancelled.get(ticket)
        if receipt and receipt[0] == owner:
            return
        plan = self._current(ticket, owner)
        del self.pending[ticket]
        if len(self.cancelled) >= MAX_RECEIPTS:
            self.cancelled.pop(next(iter(self.cancelled)))
        self.cancelled[ticket] = (owner, plan["deadline"])

    def take(self, ticket, phrase, owner):
        self._prune(self.clock())
        plan = self._current(ticket, owner)
        if plan["phrase"] != phrase:
            raise DeskError(
                "phrase", "대상 네임스페이스와 이름을 그대로 입력하세요.", 422
            )
        # 대상 재조회가 실패해도 사용한 검토를 다시 승인하지 않는다.
        return self.pending.pop(ticket)

    def require_unexpired(self, plan):
        if self.clock() >= plan["deadline"]:
            raise DeskError("expired", "검토가 만료되었습니다. 다시 검토하세요.", 409)

    def discard_owner(self, owner):
        self.pending = {k: p for k, p in self.pending.items() if p["owner"] != owner}
        self.cancelled = {k: v for k, v in self.cancelled.items() if v[0] != owner}

    def clear(self):
        self.pending.clear()
        self.cancelled.clear()
