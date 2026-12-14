"""모든 변경은 사전 검증, 일회용 승인 및 버전 대조를 거친다."""

from __future__ import annotations

import secrets
import threading
import time

import yaml
from pydantic import ValidationError

from .k8s_manager import Cluster, Sandbox, conflict, missing, verify_target
from .manifests import contract, manifest, policy, status
from .schemas import PROFILE, DeployRequest, DeskError
from .store import Store, stamp

WINDOW = 180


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
        self.pending = {}
        self.authorize = authorize
        # Short-lived receipts let a lost cancellation response be retried
        # without ever reporting an applied plan as cancelled.
        self.cancelled = {}
        self.lock = threading.RLock()
        self.clock = clock

    def close(self):
        self.driver.close()

    def summary(self):
        s = self.settings
        with self.lock:
            rows = self.driver.items()
            return {
                "mode": s.mode,
                "namespace": s.namespace,
                "server": s.server,
                "images": s.allowed,
                "maxReplicas": s.cap,
                "digest": s.require_digest,
                "profiles": PROFILE,
                "at": stamp(),
                "items": sorted(
                    [status(row, s) for row in rows], key=lambda item: item["name"]
                ),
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

    def _prune(self, now):
        self.pending = {
            key: p for key, p in self.pending.items() if p["deadline"] > now
        }
        self.cancelled = {
            key: receipt for key, receipt in self.cancelled.items() if receipt[1] > now
        }

    def _require_owner(self, owner):
        # Authentication may have expired while this request waited for a lock.
        if self.authorize is not None and not self.authorize(owner):
            raise DeskError("login", "다시 접속하세요.", 401)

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
        with self.lock:
            self._require_owner(owner)
            self._prune(self.clock())
            receipt = self.cancelled.get(ticket)
            if receipt and receipt[0] == owner:
                return {"result": "cancelled"}
            plan = self._current(ticket, owner)
            del self.pending[ticket]
            if len(self.cancelled) >= 256:
                self.cancelled.pop(next(iter(self.cancelled)))
            self.cancelled[ticket] = (owner, plan["deadline"])
            return {"result": "cancelled"}

    def discard_owner(self, owner):
        with self.lock:
            self.pending = {
                k: p for k, p in self.pending.items() if p["owner"] != owner
            }
            self.cancelled = {
                k: v for k, v in self.cancelled.items() if v[0] != owner
            }

    def plan(self, action, form, owner):
        if self.settings.mode == "read":
            raise DeskError("readonly", "조회 전용 작업대입니다.", 403)
        with self.lock:
            self._require_owner(owner)
            raw = self.driver.find(form.name)
            old = None
            new = None
            if action == "create":
                if raw:
                    raise DeskError("exists", "같은 이름의 배포가 있습니다.", 409)
                new = policy(form, self.settings)
            else:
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
                if action == "rollback":
                    prev = self.store.previous(
                        raw["metadata"]["uid"], form.name, old.model_dump()
                    )
                    if not prev:
                        raise DeskError(
                            "no-rollback",
                            "현재 설정과 연결된 이전 버전이 없습니다.",
                            409,
                        )
                    attrs = prev
                elif action == "update":
                    attrs = form.model_dump(exclude={"version"})
                elif action != "delete":
                    raise DeskError("action", "지원하지 않는 작업입니다.")
                if action != "delete":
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
            now = self.clock()
            self._prune(now)
            if len(self.pending) >= 100:
                raise DeskError(
                    "busy",
                    "검토 중인 변경이 너무 많습니다. 잠시 후 다시 시도하세요.",
                    429,
                )
            ticket = secrets.token_urlsafe(24)
            plan["deadline"] = now + WINDOW
            self.pending[ticket] = plan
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
            self._prune(self.clock())
            plan = self._current(ticket, owner)
            if plan["phrase"] != phrase:
                raise DeskError(
                    "phrase", "대상 네임스페이스와 이름을 그대로 입력하세요.", 422
                )
            del self.pending[ticket]
            verify_target(plan, self.driver.find(plan["name"]))
            # Target verification may block. Recheck authorization and expiry
            # before recording an intent or sending a mutating request.
            self._require_owner(owner)
            if self.clock() >= plan["deadline"]:
                raise DeskError("expired", "검토가 만료되었습니다. 다시 검토하세요.", 409)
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
            self.pending.clear()
            self.cancelled.clear()
            self.driver.reset()
            entry = self.store.start(
                {"name": "sandbox", "action": "reset", "before": None, "after": None}
            )
            self.store.finish(entry, "accepted")
