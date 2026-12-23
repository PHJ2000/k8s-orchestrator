"""FastAPI 로컬 HTTP 인터페이스. 정적 파일과 동일 출처 API만 노출한다."""

from __future__ import annotations

import hashlib
import hmac
import logging
import re
import sqlite3
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, Query, Request
from fastapi import Path as Route
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse

from . import VERSION
from .planner import Desk
from .schemas import NAME, Confirmation, DeployRequest, DeskError, Target, Update
from .settings import load_settings, random_key

WEB = Path(__file__).parent / "web"
Name = Annotated[str, Route(pattern=r"^[a-z0-9][a-z0-9.-]{0,252}$")]
SECURITY = {
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Resource-Policy": "same-origin",
}


def problem(code, message, status):
    return JSONResponse(
        {"code": code, "message": message}, status_code=status, headers=SECURITY
    )


class Access:
    def __init__(self, settings, once=None):
        self.digest = self.hash(settings.access)
        self.sessions = {}
        self.lock = threading.Lock()
        self.once = self.hash(once) if once else ""
        self.expires = time.monotonic() + 120

    @staticmethod
    def hash(text):
        return hashlib.sha256(text.encode()).hexdigest()

    def read(self, request):
        auth = request.headers.get("Authorization", "")
        if not re.fullmatch(r"Bearer [A-Za-z0-9_~.-]{32,160}", auth):
            raise DeskError("login", "이 작업대의 접속 키가 필요합니다.", 401)
        return self.hash(auth[7:])

    def login(self, request):
        digest = self.read(request)
        with self.lock:
            now = time.monotonic()
            self.sessions = {
                k: deadline for k, deadline in self.sessions.items() if deadline > now
            }
            if (
                self.once
                and hmac.compare_digest(digest, self.once)
                and now < self.expires
            ):
                self.once = ""
            elif not hmac.compare_digest(digest, self.digest):
                raise DeskError("login", "접속 키를 확인하세요.", 401)
            if len(self.sessions) >= 64:
                raise DeskError(
                    "limit",
                    "활성 탭이 너무 많습니다. 사용이 끝난 탭에서 잠그기를 눌러 주세요.",
                    429,
                )
            token = random_key()
            self.sessions[self.hash(token)] = now + 8 * 3600
            return {"session": token}

    def active(self, digest):
        with self.lock:
            return (
                hmac.compare_digest(digest, self.digest)
                or self.sessions.get(digest, 0) > time.monotonic()
            )

    def owner(self, request):
        digest = self.read(request)
        if self.active(digest):
            return digest
        raise DeskError("login", "다시 접속하세요.", 401)

    def logout(self, request):
        with self.lock:
            self.sessions.pop(self.read(request), None)


async def require(request: Request):
    request.state.owner = request.app.state.access.owner(request)


def create_app(settings=None, driver=None, once=None):
    @asynccontextmanager
    async def lifespan(app):
        config = settings or load_settings()
        app.state.access = Access(config, once)
        service = Desk(config, driver, authorize=app.state.access.active)
        app.state.service = service
        try:
            yield
        finally:
            service.close()

    api = FastAPI(
        title="나루 · 배포 작업대",
        version=VERSION,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )

    @api.middleware("http")
    async def restrict(request, call_next):
        host = request.headers.get("host", "").lower()
        origin = request.headers.get("origin")
        if not re.fullmatch(r"(localhost|127\.0\.0\.1)(:[0-9]{1,5})?", host):
            return problem("host", "로컬 호스트에서만 사용할 수 있습니다.", 403)
        if origin and origin != f"{request.url.scheme}://{host}":
            return problem("origin", "같은 출처의 요청만 허용합니다.", 403)
        if request.headers.get("sec-fetch-site", "") not in ("", "none", "same-origin"):
            return problem("origin", "다른 출처에서는 실행할 수 없습니다.", 403)
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            length = request.headers.get(
                "content-length", "0" if request.method == "DELETE" else ""
            )
            if (
                not re.fullmatch(r"\d{1,5}", length)
                or int(length) > 8192
                or "transfer-encoding" in request.headers
            ):
                return problem("size", "8 KiB 이하 JSON 요청만 허용합니다.", 413)
            if (
                int(length)
                and request.headers.get("content-type", "").split(";")[0]
                != "application/json"
            ):
                return problem("format", "JSON 요청이 필요합니다.", 415)
        try:
            response = await call_next(request)
        except (sqlite3.Error, OSError):
            return problem(
                "storage",
                "기록 저장소와 접근 권한을 확인하세요. 재시도 전에 실제 상태를 확인하세요.",
                503,
            )
        except Exception as exc:  # noqa: BLE001 - HTTP 경계에서 예기치 않은 응답의 원문을 숨긴다.
            logging.getLogger("naru").error("처리 실패 · %s", type(exc).__name__)
            return problem(
                "unexpected",
                "처리 결과를 확인하지 못했습니다. 새로 고쳐 확인하세요.",
                500,
            )
        response.headers.update(SECURITY)
        return response

    @api.exception_handler(DeskError)
    async def failed(_, exc):
        return problem(exc.code, exc.message, exc.status)

    @api.exception_handler(RequestValidationError)
    async def wrong(_, exc):
        labels = {
            "image": "이미지 경로 또는 버전",
            "name": "배포 이름",
            "port": "포트",
            "replicas": "복제본 수",
            "profile": "자원 크기",
            "version": "대상 버전",
            "phrase": "확인 문구",
        }
        last = next(iter(exc.errors()), {}).get("loc", ["body"])[-1]
        return problem("input", labels.get(last, "요청 항목") + "을 확인하세요.", 422)

    @api.get("/")
    def index():
        return FileResponse(WEB / "index.html")

    @api.get("/assets/{name}")
    def asset(name: str):
        if name not in (
            "desk.css",
            "desk.js",
            "display.js",
            "deployments.js",
            "journal.js",
            "resources.js",
            "capacity.js",
            "plan-file.js",
            "naru.svg",
        ):
            raise DeskError("asset", "파일이 없습니다.", 404)
        mime = "text/javascript" if name.endswith(".js") else None
        return FileResponse(WEB / name, media_type=mime)

    @api.get("/healthz")
    def health():
        return {"status": "up", "version": VERSION}

    @api.post("/api/session")
    def login(request: Request):
        return api.state.access.login(request)

    routes = APIRouter(dependencies=[Depends(require)])

    @routes.delete("/api/session")
    def leave(request: Request):
        api.state.access.logout(request)
        api.state.service.discard_owner(request.state.owner)
        return {"result": "closed"}

    @routes.get("/api/desk")
    def summary():
        return api.state.service.summary()

    @routes.get("/api/deployments/{name}")
    def detail(name: Name):
        return api.state.service.detail(name)

    @routes.get("/api/journal")
    def journal(
        before: Annotated[int | None, Query(gt=0, lt=2**62)] = None,
        name: Annotated[str | None, Query(pattern=NAME, max_length=50)] = None,
    ):
        items = api.state.service.store.history(before=before, name=name, limit=51)
        return {
            "events": items[:50],
            "next": items[49]["id"] if len(items) > 50 else None,
        }

    @routes.post("/api/plans/create")
    def create(form: DeployRequest, request: Request):
        return api.state.service.plan("create", form, request.state.owner)

    @routes.post("/api/plans/update")
    def update(form: Update, request: Request):
        return api.state.service.plan("update", form, request.state.owner)

    @routes.post("/api/plans/delete")
    def delete(form: Target, request: Request):
        return api.state.service.plan("delete", form, request.state.owner)

    @routes.post("/api/plans/rollback")
    def rollback(form: Target, request: Request):
        return api.state.service.plan("rollback", form, request.state.owner)

    @routes.delete("/api/plans/{ticket}")
    def cancel(
        ticket: Annotated[str, Route(pattern="^[A-Za-z0-9_-]{32}$")],
        request: Request,
    ):
        return api.state.service.cancel(ticket, request.state.owner)

    @routes.post("/api/plans/{ticket}/apply")
    def apply(
        ticket: Annotated[str, Route(pattern="^[A-Za-z0-9_-]{32}$")],
        form: Confirmation,
        request: Request,
    ):
        return api.state.service.apply(ticket, form.phrase, request.state.owner)

    @routes.post("/api/demo/reset")
    def reset(form: Confirmation):
        api.state.service.reset(form.phrase)
        return {"result": "reset"}

    @routes.get("/list")
    def legacy_list():
        return api.state.service.summary()["items"]

    @routes.get("/status/{name}")
    def legacy_status(name: Name):
        # The original status endpoint used observed replica count. The list
        # and modern detail endpoints use the desired count instead.
        item = api.state.service.detail(name)["item"]
        return {**item, "desired": item["replicas"], "replicas": item["actual"]}

    @routes.post("/deploy")
    @routes.delete("/delete/{name}")
    def migrate():
        return problem(
            "migrate",
            "즉시 실행 경로는 종료되었습니다. /api/plans 검토 단계를 이용하세요.",
            410,
        )

    api.include_router(routes)
    return api


app = create_app()
