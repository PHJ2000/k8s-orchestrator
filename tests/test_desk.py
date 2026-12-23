"""연습 모드와 안전한 계획·적용 흐름 회귀 검사."""

import concurrent.futures
import copy
import tempfile
import threading
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

import yaml
from pydantic import ValidationError

from app.approvals import WINDOW
from app.manifests import contract, manifest, policy, status
from app.planner import Desk
from app.schemas import DeployRequest, DeskError, Target, Update
from app.settings import Settings, load_settings, random_key

IMG = "registry.example.com/team/sample:1.2.3"


class Model(unittest.TestCase):
    def setUp(self):
        self.s = Settings(Path("."), random_key())

    def test_image_and_names(self):
        for field, values in {
            "name": ["0start", "end-", "A", "a.b", "x" * 51, "a--b"],
            "image": [
                "/bad",
                "simple:x",
                IMG + "\n",
                "registry.example.com/team/x",
                "registry.example.com/team/x:latest",
                IMG + "+dev",
            ],
            "replicas": [31, -1, 1.5, False, "1"],
            "port": [80, 65536, True],
            "profile": ["OTHER"],
            "extra": ["ignored"],
        }.items():
            for bad in values:
                with (
                    self.subTest(field=field, value=bad),
                    self.assertRaises(ValidationError),
                ):
                    DeployRequest.model_validate(
                        {"name": "app", "image": IMG, field: bad}
                    )

    def test_limits_and_digest(self):
        base = DeployRequest(name="app", image=IMG)
        for spec in [
            base.model_copy(update={"replicas": 13}),
            base.model_copy(update={"image": IMG.replace("team", "team-copy")}),
        ]:
            with self.assertRaises(DeskError):
                policy(spec, self.s)
        digest = replace(self.s, require_digest=True)
        with self.assertRaises(DeskError):
            policy(base, digest)
        policy(
            DeployRequest(name="app", image=IMG.split(":")[0] + "@sha256:" + "a" * 64),
            digest,
        )

    def test_config(self):
        with self.assertRaises(ValueError):
            load_settings({})
        self.assertNotIn(self.s.access, repr(self.s))
        self.assertIsNone(
            load_settings(
                {"NARU_MODE": "demo", "NARU_TOKEN_FILE": "unused"}, random_key()
            ).token_file
        )
        for env in [
            {"NARU_MODE": "other"},
            {"NARU_MODE": "read", "NARU_NAMESPACE": "default"},
            {
                "NARU_MODE": "apply",
                "NARU_SERVER": "http://example.com",
                "NARU_NAMESPACE": "naru-team",
            },
            {
                "NARU_MODE": "apply",
                "NARU_SERVER": "https://example.com",
                "NARU_NAMESPACE": "naru-team",
                "NARU_TOKEN_FILE": "missing",
            },
        ]:
            with self.assertRaises(ValueError):
                load_settings(env, random_key())

    def test_generated_manifest_scope(self):
        for size in ("small", "medium", "large"):
            item = DeployRequest(name="app", image=IMG, profile=size)
            obj = manifest(item, self.s.namespace)
            self.assertEqual(contract(obj, self.s), item)
            template = obj["spec"]["template"]
            self.assertEqual(
                obj["spec"]["selector"]["matchLabels"], template["metadata"]["labels"]
            )
            pod = template["spec"]
            self.assertFalse(pod["automountServiceAccountToken"])
            self.assertTrue(pod["securityContext"]["runAsNonRoot"])
            self.assertEqual(
                pod["containers"][0]["securityContext"]["capabilities"]["drop"], ["ALL"]
            )

    def test_unmanaged_changes(self):
        original = manifest(DeployRequest(name="app", image=IMG), self.s.namespace)
        for path, value in [
            ("metadata.namespace", "other"),
            ("metadata.ownerReferences", [{}]),
            ("spec.template.metadata.annotations", {"other": "yes"}),
            ("spec.template.spec.serviceAccountName", "other"),
            ("spec.template.spec.hostNetwork", True),
            ("spec.template.spec.volumes", [{}]),
            ("spec.paused", True),
        ]:
            current = copy.deepcopy(original)
            cursor = current
            *keys, last = path.split(".")
            for key in keys:
                cursor = cursor[key]
            cursor[last] = value
            self.assertIsNone(contract(current, self.s))
        original["spec"]["template"]["spec"]["containers"][0]["env"] = [
            {"name": "X", "value": "not-retained"}
        ]
        self.assertIsNone(contract(original, self.s))


class Demo(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.s = Settings(Path(temp.name), random_key())
        self.elapsed = 0
        self.d = Desk(self.s, clock=lambda: self.elapsed)
        self.addCleanup(self.d.close)
        self.spec = DeployRequest(name="sample", image=IMG)

    def plan(self):
        return self.d.plan("create", self.spec, "me")

    def confirm(self, plan):
        return self.d.apply(plan["ticket"], plan["phrase"], "me")

    def target(self, name="sample"):
        return Target(name=name, version=self.d.detail(name)["item"]["version"])

    def test_worklist(self):
        rows = self.d.summary()["items"]
        self.assertEqual(
            [r["phase"] for r in rows],
            ["ready", "blocked", "rolling", "ready", "stopped"],
        )
        self.assertEqual(sum(bool(r["current"]) for r in rows), 5)

    def test_forecast_survives_status_updates_but_rejects_replaced_or_resized_targets(
        self,
    ):
        initial = self.d.summary()["resourceBaseline"]
        self.assertRegex(initial, r"^[0-9a-f]{64}$")
        rows = list(reversed(self.d.driver.items()))
        first = rows[0]
        first["metadata"]["resourceVersion"] = "changed"
        first["status"]["observedGeneration"] = 0
        with patch.object(self.d.driver, "items", return_value=rows):
            self.assertEqual(self.d.summary()["resourceBaseline"], initial)
            previous = first["metadata"]["uid"]
            first["metadata"]["uid"] = "replacement"
            self.assertNotEqual(self.d.summary()["resourceBaseline"], initial)
            first["metadata"]["uid"] = previous
            first["spec"]["replicas"] += 1
            self.assertNotEqual(self.d.summary()["resourceBaseline"], initial)

    def test_forecast_does_not_survive_reset_of_demo_names(self):
        before = self.d.summary()
        self.d.driver.reset()
        after = self.d.summary()
        self.assertEqual(
            [r["current"] for r in before["items"]],
            [r["current"] for r in after["items"]],
        )
        self.assertNotEqual(before["resourceBaseline"], after["resourceBaseline"])

    def test_status_not_just_availability(self):
        data = self.d.driver.find("catalog-api")
        data["status"]["updatedReplicas"] = 1
        self.assertEqual(status(data, self.s)["phase"], "rolling")
        data["status"]["observedGeneration"] = 0
        self.assertEqual(status(data, self.s)["phase"], "pending")
        data["metadata"]["deletionTimestamp"] = "2026-01-01T10:00:00Z"
        self.assertEqual(status(data, self.s)["phase"], "deleting")

    def test_verification_matches_identity_generation_and_live_state(self):
        self.confirm(self.plan())
        current = self.d.driver.find("sample")
        self.assertEqual(self.d.detail("sample")["verification"]["result"], "rolling")

        def result(row):
            with patch.object(self.d.driver, "find", return_value=row):
                return self.d.detail("sample")["verification"]["result"]

        self.d.driver.progress(current, 2)
        self.assertEqual(result(current), "ready")
        self.d.driver.progress(current, 0, blocked=True)
        self.assertEqual(result(current), "blocked")
        self.d.driver.progress(current, 2)
        current["metadata"]["generation"] += 1
        self.assertEqual(result(current), "changed")
        current["metadata"]["generation"] -= 1
        current["spec"]["replicas"] = 3
        self.assertEqual(result(current), "changed")
        current["metadata"]["uid"] = "other"
        self.assertEqual(result(current), "replaced")

    def test_verification_works_after_restart_and_upgrades_an_older_journal(self):
        self.confirm(self.plan())
        other = Desk(self.s)
        self.addCleanup(other.close)
        self.assertEqual(other.detail("sample")["verification"]["generation"], 1)
        with other.store.connect() as db:
            db.execute("DROP TABLE accepted_generation")
        restored = Desk(self.s)
        self.addCleanup(restored.close)
        self.assertEqual(restored.detail("sample")["verification"]["result"], "legacy")
        self.assertEqual(restored.detail("sample")["history"][0]["result"], "accepted")

    def test_cancellation_and_unknown_outcome_do_not_claim_success(self):
        self.confirm(self.plan())
        change = Update(**{**self.spec.model_dump(), "replicas": 3}, version=self.target().version)
        plan = self.d.plan("update", change, "me")
        self.d.cancel(plan["ticket"], "me")
        self.assertEqual(self.d.detail("sample")["verification"]["action"], "create")
        plan = self.d.plan("update", change, "me")
        with (
            patch.object(self.d.driver, "submit", side_effect=DeskError("unconfirmed", "확인 불가")),
            self.assertRaises(DeskError),
        ):
            self.confirm(plan)
        self.assertEqual(self.d.detail("sample")["verification"]["result"], "unknown")

    def test_plan_and_queue_reads_cannot_edit_reviewed_changes(self):
        plan = self.plan()
        ticket = plan["ticket"]
        expected = self.spec.replicas
        plan["after"]["replicas"] = expected + 1
        self.assertEqual(self.d.pending[ticket]["after"]["replicas"], expected)
        snapshot = self.d.pending
        snapshot[ticket]["after"]["replicas"] = expected + 2
        snapshot[ticket]["owner"] = "other"
        snapshot.clear()
        self.assertEqual(self.d.pending[ticket]["owner"], "me")
        self.confirm(plan)
        actual = self.d.driver.find("sample")
        self.assertEqual(actual["spec"]["replicas"], expected)
        self.assertNotIn(ticket, self.d.pending)

    def test_clearing_a_cancelled_snapshot_does_not_break_safe_retry(self):
        plan = self.plan()
        ticket = plan["ticket"]
        self.d.cancel(ticket, "me")
        snapshot = self.d.cancelled
        snapshot.clear()
        self.assertIn(ticket, self.d.cancelled)
        self.assertEqual(self.d.cancel(ticket, "me"), {"result": "cancelled"})
        with self.assertRaises(DeskError):
            self.confirm(plan)

    def test_approval_is_explicit(self):
        p = self.plan()
        self.assertIsNone(self.d.driver.find("sample"))
        self.assertEqual(yaml.safe_load(p["yaml"]), manifest(self.spec, "sandbox"))
        for who, value in [("another", p["phrase"]), ("me", "wrong")]:
            with self.assertRaises(DeskError):
                self.d.apply(p["ticket"], value, who)
        self.confirm(p)
        with self.assertRaises(DeskError):
            self.confirm(p)
        self.assertEqual(len(self.d.store.history()), 1)

    def test_timeout(self):
        p = self.plan()
        self.elapsed += WINDOW + 1
        with self.assertRaises(DeskError):
            self.confirm(p)
        self.assertFalse(self.d.store.history())

    def test_cancelled_approval_is_revoked_and_retry_is_scoped(self):
        plan = self.plan()
        with self.assertRaises(DeskError):
            self.d.cancel(plan["ticket"], "other")
        with patch.object(self.d.driver, "submit") as submit:
            for _ in range(2):
                self.assertEqual(
                    self.d.cancel(plan["ticket"], "me"), {"result": "cancelled"}
                )
            with self.assertRaises(DeskError):
                self.confirm(plan)
            with self.assertRaises(DeskError):
                self.d.cancel(plan["ticket"], "other")
            submit.assert_not_called()
        self.assertEqual(self.d.store.history(), [])
        self.assertIsNone(self.d.driver.find("sample"))
        self.elapsed += 180
        with self.assertRaises(DeskError):
            self.d.cancel(plan["ticket"], "me")
        self.assertFalse(self.d.cancelled)

    def test_cancel_and_approve_have_a_single_winner(self):
        def run(plan, gate, cancel):
            gate.wait(timeout=5)
            try:
                if cancel:
                    return self.d.cancel(plan["ticket"], "me")["result"]
                return self.confirm(plan)["result"]
            except DeskError as exc:
                return exc.code

        accepted = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            for number in range(30):
                spec = DeployRequest(name=f"sample-{number}", image=IMG)
                plan = self.d.plan("create", spec, "me")
                gate = threading.Barrier(2)
                tasks = [
                    pool.submit(run, plan, gate, bool((number + n) % 2))
                    for n in range(2)
                ]
                results = [future.result(timeout=10) for future in tasks]
                self.assertEqual(results.count("expired"), 1)
                applied = "accepted" in results
                self.assertEqual("cancelled" in results, not applied)
                self.assertEqual(self.d.driver.find(spec.name) is not None, applied)
                accepted += int(applied)
        self.assertEqual(len(self.d.store.history()), accepted)
        self.assertFalse(self.d.pending)

    def test_cancelled_rollback_preserves_the_previous_revision(self):
        self.confirm(self.plan())
        settings = self.spec.model_dump()
        update = Update(
            **{**settings, "replicas": 4, "profile": "large"},
            version=self.target().version,
        )
        self.confirm(self.d.plan("update", update, "me"))
        for action in ["delete", "rollback"]:
            discarded = self.d.plan(action, self.target(), "me")
            self.d.cancel(discarded["ticket"], "me")
            with self.assertRaises(DeskError):
                self.confirm(discarded)
        detail = self.d.detail("sample")
        self.assertEqual(detail["previous"], settings)
        self.assertEqual(detail["item"]["replicas"], 4)
        self.assertEqual(len(detail["history"]), 2)
        self.confirm(self.d.plan("rollback", self.target(), "me"))
        self.assertEqual(self.d.detail("sample")["item"]["current"], settings)
        self.assertEqual(len(self.d.store.history()), 3)

    def test_expiry_during_target_lookup_never_submits(self):
        plan = self.plan()

        def delayed(_):
            self.elapsed += WINDOW + 1

        with (
            patch.object(self.d.driver, "find", side_effect=delayed),
            patch.object(self.d.driver, "submit") as submit,
            self.assertRaises(DeskError) as error,
        ):
            self.confirm(plan)
        self.assertEqual(error.exception.code, "expired")
        submit.assert_not_called()
        self.assertFalse(self.d.store.history())

    def test_session_invalidated_during_lookup(self):
        plan = self.plan()
        self.d.authorize = lambda _: True

        def logout(_):
            self.d.authorize = lambda _: False

        with (
            patch.object(self.d.driver, "find", side_effect=logout),
            patch.object(self.d.driver, "submit") as submit,
            self.assertRaises(DeskError) as error,
        ):
            self.confirm(plan)
        self.assertEqual(error.exception.status, 401)
        submit.assert_not_called()
        self.assertFalse(self.d.store.history())

    def test_single_execution_across_threads(self):
        plan = self.plan()

        def attempt(_):
            try:
                return self.confirm(plan)["result"]
            except DeskError as exc:
                return exc.code

        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            outcomes = list(pool.map(attempt, range(12)))
        self.assertEqual(outcomes.count("accepted"), 1)
        self.assertEqual(outcomes.count("expired"), 11)
        self.assertEqual(len(self.d.store.history()), 1)

    def test_stale_two_previews(self):
        a, b = self.plan(), self.plan()
        self.confirm(a)
        with self.assertRaises(DeskError) as error:
            self.confirm(b)
        self.assertEqual(error.exception.code, "changed")

    def test_persist_and_reset(self):
        self.confirm(self.plan())
        another = Desk(self.s)
        self.addCleanup(another.close)
        self.assertEqual(another.detail("sample")["item"]["replicas"], 2)
        self.assertEqual(len(another.store.history()), 1)
        with self.assertRaises(DeskError):
            another.reset("incorrect")
        another.reset("sandbox")
        self.assertIsNone(another.driver.find("sample"))
        self.assertEqual(len(another.store.history()), 2)
        self.assertNotIn(self.s.access.encode(), another.store.path.read_bytes())

    def test_delete_review_is_read_only(self):
        self.confirm(self.plan())
        target = self.target()
        with patch.object(
            self.d.driver, "submit", side_effect=AssertionError("no requests")
        ) as submit:
            plan = self.d.plan("delete", target, "me")
            submit.assert_not_called()
        self.assertIsNotNone(self.d.driver.find("sample"))
        self.confirm(plan)
        self.assertIsNone(self.d.driver.find("sample"))

    def test_previous_settings_and_identity(self):
        self.confirm(self.plan())
        settings = self.spec.model_dump()
        update = Update(
            **{**settings, "replicas": 4, "profile": "large"},
            version=self.target().version,
        )
        self.confirm(self.d.plan("update", update, "me"))
        self.assertEqual(self.d.detail("sample")["previous"], settings)
        self.confirm(self.d.plan("rollback", self.target(), "me"))
        self.assertEqual(self.d.detail("sample")["item"]["current"], settings)
        self.confirm(self.d.plan("delete", self.target(), "me"))
        self.confirm(self.plan())
        self.assertIsNone(self.d.detail("sample")["previous"])

    def test_result_unknown(self):
        p = self.plan()
        with (
            patch.object(
                self.d.driver,
                "submit",
                side_effect=DeskError("unconfirmed", "확인 불가"),
            ),
            self.assertRaises(DeskError),
        ):
            self.confirm(p)
        self.assertEqual(self.d.store.history()[0]["result"], "unknown")
        with self.assertRaises(DeskError):
            self.confirm(p)

    def test_storage_intent_required(self):
        p = self.plan()
        with (
            patch.object(self.d.store, "start", side_effect=OSError),
            self.assertRaises(OSError),
        ):
            self.confirm(p)
        self.assertIsNone(self.d.driver.find("sample"))

    def test_policy_before_apply(self):
        original = self.d.driver.submit

        def altered(plan, dry):
            result = original(plan, dry)
            result["spec"]["replicas"] = 18
            return result

        with (
            patch.object(self.d.driver, "submit", side_effect=altered),
            self.assertRaises(DeskError),
        ):
            self.plan()
        self.assertFalse(self.d.pending)
        self.assertFalse(self.d.store.history())
