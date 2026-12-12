"""명시한 단일 Deployment 컬렉션 또는 로컬 모의 저장소."""

from __future__ import annotations

import json
import ssl
import time
import uuid

import httpx

from .manifests import changes, manifest
from .schemas import DeployRequest, DeskError
from .store import stamp


def conflict():
    return DeskError(
        "changed", "검토 후 대상이 바뀌었습니다. 새로 고친 뒤 다시 검토하세요.", 409
    )


def missing():
    return DeskError("missing", "대상 배포를 찾을 수 없습니다.", 404)


def verify_target(plan, raw):
    meta = raw.get("metadata", {}) if raw else {}
    if (meta.get("uid"), meta.get("resourceVersion")) != (plan["uid"], plan["version"]):
        raise conflict()


def object_after(plan, settings):
    return (
        manifest(DeployRequest(**plan["after"]), settings.namespace)
        if plan["after"]
        else None
    )


class Sandbox:
    def __init__(self, settings, store):
        self.settings = settings
        self.store = store
        with self.store.connect() as db:
            if db.execute(
                "INSERT OR IGNORE INTO flags(item) VALUES('initialized')"
            ).rowcount:
                self.seed(db)

    def close(self):
        pass

    def entry(self, spec, seconds=0, rev=1, uid=None, created=None):
        item = manifest(spec, self.settings.namespace)
        item["metadata"].update(
            uid=uid or str(uuid.uuid4()),
            generation=rev,
            resourceVersion=uuid.uuid4().hex,
            creationTimestamp=created or stamp(time.time() - seconds),
        )
        return item

    @staticmethod
    def progress(item, n, blocked=False):
        target = item["spec"]["replicas"]
        item["status"] = {
            "replicas": target,
            "availableReplicas": n,
            "readyReplicas": n,
            "updatedReplicas": n,
            "observedGeneration": item["metadata"]["generation"],
            "conditions": [
                {
                    "type": "Progressing",
                    "status": "False",
                    "reason": "ProgressDeadlineExceeded",
                }
            ]
            if blocked
            else [],
        }
        return item

    def seed(self, db):
        samples = [
            ("catalog-api", "2.8.4", 4, 4, "medium", 3, False),
            ("orders-worker", "1.12.0", 3, 2, "small", 7, False),
            ("image-resizer", "4.1.2", 2, 0, "large", 5, True),
            ("storefront", "3.6.0", 6, 6, "medium", 9, False),
            ("weekly-report", "1.0.3", 0, 0, "small", 1, False),
        ]
        for name, tag, replicas, ready, profile, rev, blocked in samples:
            spec = DeployRequest(
                name=name,
                image=f"registry.example.com/team/{name}:{tag}",
                replicas=replicas,
                profile=profile,
            )
            item = self.entry(spec, rev * 34159, rev)
            finish = time.time() + 45 if ready != replicas and not blocked else None
            db.execute(
                "INSERT INTO demos VALUES (?,?,?)",
                (name, json.dumps(self.progress(item, ready, blocked)), finish),
            )

    def reset(self):
        with self.store.connect() as db:
            db.execute("DELETE FROM demos")
            self.seed(db)

    def items(self):
        now = time.time()
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            for row in db.execute(
                "SELECT data FROM demos WHERE finish<=?", (now,)
            ).fetchall():
                item = json.loads(row[0])
                self.progress(item, item["spec"]["replicas"])
                item["metadata"]["resourceVersion"] = uuid.uuid4().hex
                db.execute(
                    "UPDATE demos SET data=?,finish=NULL WHERE name=?",
                    (json.dumps(item), item["metadata"]["name"]),
                )
            return [
                json.loads(row[0])
                for row in db.execute("SELECT data FROM demos ORDER BY name")
            ]

    def find(self, name):
        return next(
            (obj for obj in self.items() if obj["metadata"]["name"] == name), None
        )

    def submit(self, plan, dry_run):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                "SELECT data FROM demos WHERE name=?", (plan["name"],)
            ).fetchone()
            before = json.loads(row[0]) if row else None
            verify_target(plan, before)
            if not plan["after"]:
                if not dry_run:
                    db.execute("DELETE FROM demos WHERE name=?", (plan["name"],))
                return None
            meta = before["metadata"] if before else {}
            spec = DeployRequest(**plan["after"])
            item = self.entry(
                spec,
                rev=meta.get("generation", 0) + 1,
                uid=meta.get("uid"),
                created=meta.get("creationTimestamp"),
            )
            self.progress(item, 0)
            if not dry_run:
                finish = time.time() + 6 if spec.replicas else None
                db.execute(
                    "INSERT OR REPLACE INTO demos VALUES(?,?,?)",
                    (spec.name, json.dumps(item), finish),
                )
            return item


class Cluster:
    def __init__(self, settings, transport=None):
        self.settings = settings
        self.root = "/apis/apps/v1/namespaces/" + settings.namespace + "/deployments"
        self.client = httpx.Client(
            base_url=settings.server,
            verify=ssl.create_default_context(cafile=str(settings.ca_file)),
            timeout=httpx.Timeout(8, connect=3),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
            limits=httpx.Limits(max_connections=6, max_keepalive_connections=3),
        )

    def close(self):
        self.client.close()

    def request(self, method, path, body=None, params=None, optional=False):
        try:
            with self.settings.token_file.open("r", encoding="ascii") as file:
                token = file.read(16385).strip()
            if not token or len(token) > 16384 or any(c.isspace() for c in token):
                raise ValueError
        except (OSError, ValueError, UnicodeError) as error:
            raise DeskError(
                "token", "클러스터 접근 파일을 읽지 못했습니다.", 503
            ) from error
        headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
        if method == "PATCH":
            headers["Content-Type"] = "application/json-patch+json"
        try:
            with self.client.stream(
                method, path, headers=headers, params=params, json=body
            ) as response:
                code = response.status_code
                if code == 404 and optional:
                    return None
                if code in (401, 403):
                    raise DeskError(
                        "denied", "대상 네임스페이스와 부여된 권한을 확인하세요.", 403
                    )
                if code == 404:
                    raise missing()
                if code == 409:
                    raise conflict()
                if code in (400, 422):
                    raise DeskError(
                        "invalid",
                        "API에서 변경을 거부했습니다. 대상 버전과 정책을 확인하세요.",
                        422,
                    )
                if code == 429:
                    raise DeskError(
                        "busy", "API가 혼잡합니다. 잠시 뒤 다시 확인하세요.", 503
                    )
                if code not in (200, 201, 202):
                    raise DeskError(
                        "unconfirmed",
                        "API 응답을 확인하지 못했습니다. 재시도 전에 배포 상태를 확인하세요.",
                        502,
                    )
                raw = bytearray()
                for block in response.iter_bytes(chunk_size=65536):
                    if len(raw) + len(block) > 8 * 1024 * 1024:
                        raise ValueError
                    raw.extend(block)
                data = json.loads(raw)
                if not isinstance(data, dict):
                    raise TypeError
                return data
        except (ValueError, TypeError, RecursionError, httpx.HTTPError) as error:
            raise DeskError(
                "unconfirmed",
                "API 연결 또는 응답을 확인하지 못했습니다. 재시도 전에 배포 상태를 확인하세요.",
                502,
            ) from error

    def items(self):
        cursor = ""
        result = []
        for _ in range(25):
            params = {"limit": 50}
            if cursor:
                params["continue"] = cursor
            data = self.request("GET", self.root, params=params)
            if not isinstance(data.get("items"), list):
                break
            result.extend(data["items"])
            if len(result) > 1000:
                raise DeskError("size", "1,000개를 넘는 목록은 지원하지 않습니다.", 413)
            cursor = data.get("metadata", {}).get("continue")
            if not cursor:
                return result
        raise DeskError("invalid-page", "배포 목록을 완전히 가져오지 못했습니다.", 502)

    def find(self, name):
        return self.request("GET", self.root + "/" + name, optional=True)

    def submit(self, plan, dry_run):
        if self.settings.mode != "apply":
            raise DeskError("readonly", "조회 전용 작업대입니다.", 403)
        path = self.root + "/" + plan["name"]
        query = {"dryRun": "All"} if dry_run else {}
        if plan["action"] == "create":
            response = self.request(
                "POST", self.root, object_after(plan, self.settings), query
            )
        elif plan["action"] == "delete":
            # 검토 단계에서는 DELETE를 전송하지 않는다. 직전 GET 결과만 사용한다.
            if dry_run:
                return None
            opts = {
                "apiVersion": "v1",
                "kind": "DeleteOptions",
                "propagationPolicy": "Background",
                "preconditions": {
                    "uid": plan["uid"],
                    "resourceVersion": plan["version"],
                },
            }
            self.request("DELETE", path, opts, query)
            return None
        else:
            before = manifest(DeployRequest(**plan["before"]), self.settings.namespace)
            before["metadata"].update(uid=plan["uid"], resourceVersion=plan["version"])
            patch = changes(before, DeployRequest(**plan["after"]), self.settings)
            response = self.request("PATCH", path, patch, query)
        if response.get("metadata", {}).get("name") != plan["name"] or not response.get(
            "metadata", {}
        ).get("uid"):
            raise DeskError(
                "unconfirmed",
                "반영 대상을 확인하지 못했습니다. 상태를 새로 고치세요.",
                502,
            )
        return response
