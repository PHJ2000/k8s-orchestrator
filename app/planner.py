"""모든 변경은 사전 검증, 일회용 승인 및 버전 대조를 거친다."""

from __future__ import annotations

import hashlib
import json
import threading
import time

import yaml
from pydantic import ValidationError

from .approvals import WINDOW, Approvals
from .k8s_manager import Cluster, Sandbox, conflict, missing, verify_target
from .manifests import contract, manifest, policy, status
from .schemas import PROFILE, DeployRequest, DeskError
from .store import Store, stamp


def yaml_for(spec, settings):
    return yaml.safe_dump(
        manifest(spec, settings.namespace), allow_unicode=True, sort_keys=False
    )


class Desk:
    def __init__(self, settings, driver=None, clock=time.monotonic, authorize=None):
        self.settings = settings
        self.store = Store(settings)
        self.driver = driver or (
            Sandbox(settings, self.store)
            if settings.mode == "demo"
            else Cluster(settings)
        )
        self.authorize = authorize
        self._approvals = Approvals(clock)
        self.lock = threading.RLock()

    @property
    def pending(self):
        with self.lock:
            return self._approvals.pending

    @property
    def cancelled(self):
        with self.lock:
            return self._approvals.cancelled

    def close(self):
        self.driver.close()

    def summary(self):
        s = self.settings
        with self.lock:
            rows = sorted(self.driver.items(), key=lambda row: row["metadata"]["name"])
            items = [status(row, s) for row in rows]
            # 재시작이나 상태 보고만으로 계획을 무효화하지 않는다.
            # 이름이 같아도 대상이 교체되거나 설정이 바뀌면 다른 기준으로 본다.
            targets = [
                (
                    item["name"],
                    row["metadata"].get("uid"),
                    item["generation"],
                    item["current"],
                )
                for row, item in zip(rows, items, strict=True)
            ]
            source = json.dumps([s.workspace, s.cap, PROFILE, targets], sort_keys=True)
            return {
                "mode": s.mode,
                "namespace": s.namespace,
                "server": s.server,
                "images": s.allowed,
                "maxReplicas": s.cap,
                "digest": s.require_digest,
                "profiles": PROFILE,
                "at": stamp(),
                "resourceBaseline": hashlib.sha256(source.encode()).hexdigest(),
                "items": items,
            }

    def detail(self, name):
        with self.lock:
            raw = self.driver.find(name)
            if not raw:
                raise missing()
            item = status(raw, self.settings)
            current = contract(raw, self.settings)
            prev = (
                self.store.previous(raw["metadata"]["uid"], name, item["current"])
                if current
                else None
            )
            return {
                "item": item,
                "previous": prev,
                "verification": self.store.verification(raw["metadata"]["uid"], item),
                "history": self.store.history(name=name, limit=6),
                "yaml": yaml_for(current, self.settings) if current else None,
            }

    def check(self, submitted, plan, dry):
        if not plan["after"]:
            return
        item = contract(submitted, self.settings)
        if item is None or item.model_dump() != plan["after"]:
            if dry:
                raise DeskError(
                    "policy",
                    "서버가 배포 명세를 변경했습니다. 환경의 정책을 확인하세요.",
                    409,
                )
            raise DeskError(
                "unconfirmed",
                "서버가 검토와 다른 결과를 반환했습니다. 배포를 직접 확인하세요.",
                502,
            )

    def _require_owner(self, owner):
        # Authentication may have expired while this request waited for a lock.
        if self.authorize is not None and not self.authorize(owner):
            raise DeskError("login", "다시 접속하세요.", 401)

    def cancel(self, ticket, owner):
        with self.lock:
            self._require_owner(owner)
            self._approvals.cancel(ticket, owner)
            return {"result": "cancelled"}

    def discard_owner(self, owner):
        with self.lock:
            self._approvals.discard_owner(owner)

    def _changes(self, action, form, raw):
        if action == "create":
            if raw:
                raise DeskError("exists", "같은 이름의 배포가 있습니다.", 409)
            return None, policy(form, self.settings)
        if not raw:
            raise missing()
        if raw["metadata"]["resourceVersion"] != form.version:
            raise conflict()
        old = contract(raw, self.settings)
        if not old:
            raise DeskError(
                "external",
                "이 작업대에서 관리하는 단일 컨테이너 배포만 변경할 수 있습니다.",
                403,
            )
        if action == "delete":
            return old, None
        if action == "rollback":
            attrs = self.store.previous(
                raw["metadata"]["uid"], form.name, old.model_dump()
            )
            if not attrs:
                raise DeskError(
                    "no-rollback",
                    "현재 설정과 연결된 이전 버전이 없습니다.",
                    409,
                )
        elif action == "update":
            attrs = form.model_dump(exclude={"version"})
        else:
            raise DeskError("action", "지원하지 않는 작업입니다.")
        try:
            new = policy(DeployRequest(**attrs), self.settings)
        except ValidationError as exc:
            raise DeskError(
                "image",
                "이미지 경로와 태그 또는 다이제스트를 확인하세요.",
                422,
            ) from exc
        if old == new:
            raise DeskError("unchanged", "변경된 항목이 없습니다.", 422)
        return old, new

    def plan(self, action, form, owner):
        if self.settings.mode == "read":
            raise DeskError("readonly", "조회 전용 작업대입니다.", 403)
        with self.lock:
            self._require_owner(owner)
            raw = self.driver.find(form.name)
            old, new = self._changes(action, form, raw)
            meta = raw["metadata"] if raw else {}
            phrase = self.settings.namespace + "/" + form.name
            plan = {
                "name": form.name,
                "action": action,
                "before": old.model_dump() if old else None,
                "after": new.model_dump() if new else None,
                "version": meta.get("resourceVersion"),
                "uid": meta.get("uid"),
                "phrase": phrase,
                "owner": owner,
            }
            if action != "delete":
                result = self.driver.submit(plan, True)
                self.check(result, plan, True)
            self._require_owner(owner)
            ticket = self._approvals.issue(plan)
            return {
                **{
                    k: plan[k]
                    for k in ("name", "action", "before", "after", "version", "phrase")
                },
                "ticket": ticket,
                "expiresIn": WINDOW,
                "yaml": yaml_for(new, self.settings) if new else None,
                "mode": self.settings.mode,
                "namespace": self.settings.namespace,
                "server": self.settings.server,
            }

    def apply(self, ticket, phrase, owner):
        with self.lock:
            self._require_owner(owner)
            plan = self._approvals.take(ticket, phrase, owner)
            verify_target(plan, self.driver.find(plan["name"]))
            # Target verification may block. Recheck authorization and expiry
            # before recording an intent or sending a mutating request.
            self._require_owner(owner)
            self._approvals.require_unexpired(plan)
            entry = self.store.start(plan)
            try:
                outcome = self.driver.submit(plan, False)
                self.check(outcome, plan, False)
            except DeskError as exc:
                self.store.finish(
                    entry,
                    "unknown" if exc.code == "unconfirmed" else "rejected",
                    exc.code,
                )
                raise
            uid = outcome["metadata"]["uid"] if outcome else None
            generation = outcome["metadata"].get("generation") if outcome else None
            self.store.finish(entry, "accepted", uid=uid, generation=generation)
            return {
                "result": "accepted",
                "entry": entry,
                "name": plan["name"],
                "action": plan["action"],
            }

    def reset(self, phrase):
        if self.settings.mode != "demo" or phrase != "sandbox":
            raise DeskError("denied", "연습 작업대에서만 초기화할 수 있습니다.", 403)
        with self.lock:
            self._approvals.clear()
            self.driver.reset()
            entry = self.store.start(
                {"name": "sandbox", "action": "reset", "before": None, "after": None}
            )
            self.store.finish(entry, "accepted")
