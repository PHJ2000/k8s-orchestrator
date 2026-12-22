"""검토 대기열의 시간 경계와 소유자별 동작을 외부 환경 없이 고정한다."""

import unittest

from app.approvals import MAX_PENDING, MAX_RECEIPTS, WINDOW, Approvals
from app.schemas import DeskError


class TicketTests(unittest.TestCase):
    def setUp(self):
        self.now = 1000
        self.queue = Approvals(clock=lambda: self.now)

    def issue(self, owner="first"):
        return self.queue.issue({"owner": owner, "phrase": "demo/api"})

    def test_full_queue_prunes_at_exact_deadline(self):
        for _ in range(MAX_PENDING):
            self.issue()
        self.now += WINDOW - 1
        with self.assertRaises(DeskError) as caught:
            self.issue()
        self.assertEqual(caught.exception.code, "busy")
        self.now += 1
        fresh = self.issue()
        self.assertEqual(list(self.queue.pending), [fresh])

    def test_wrong_owner_or_phrase_never_consumes_a_review(self):
        ticket = self.issue()
        for owner, phrase, code in [
            ("other", "demo/api", "expired"),
            ("first", "demo/ap", "phrase"),
        ]:
            with self.assertRaises(DeskError) as caught:
                self.queue.take(ticket, phrase, owner)
            self.assertEqual(caught.exception.code, code)
        plan = self.queue.take(ticket, "demo/api", "first")
        self.assertEqual(plan["deadline"], self.now + WINDOW)
        with self.assertRaises(DeskError):
            self.queue.cancel(ticket, "first")
        self.now += WINDOW
        with self.assertRaises(DeskError):
            self.queue.require_unexpired(plan)

    def test_receipts_are_bounded_and_retries_do_not_extend_them(self):
        tickets = []
        for _ in range(MAX_RECEIPTS + 1):
            tickets.append(self.issue())
            self.queue.cancel(tickets[-1], "first")
        self.assertEqual(len(self.queue.cancelled), MAX_RECEIPTS)
        with self.assertRaises(DeskError):
            self.queue.cancel(tickets[0], "first")
        self.now += WINDOW - 1
        self.queue.cancel(tickets[-1], "first")
        self.now += 1
        with self.assertRaises(DeskError):
            self.queue.cancel(tickets[-1], "first")
        self.assertFalse(self.queue.cancelled)

    def test_logout_removes_only_own_tickets_and_receipts(self):
        self.issue()
        keep = self.issue("second")
        for owner in ("first", "second"):
            self.queue.cancel(self.issue(owner), owner)
        self.queue.discard_owner("first")
        self.assertEqual(list(self.queue.pending), [keep])
        self.assertEqual([v[0] for v in self.queue.cancelled.values()], ["second"])
        self.queue.clear()
        self.assertFalse(self.queue.pending or self.queue.cancelled)
