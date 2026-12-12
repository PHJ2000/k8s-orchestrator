"""설정은 운영자가 시작 전에 정한다. 기본 kubeconfig를 자동 탐색하지 않는다."""

from __future__ import annotations

import hashlib
import os
import re
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from .schemas import NAME, PATH, REGISTRY


@dataclass(frozen=True)
class Settings:
    home: Path
    access: str = field(repr=False)
    mode: str = "demo"
    namespace: str = "sandbox"
    server: str = ""
    token_file: Path | None = None
    ca_file: Path | None = None
    allowed: tuple[str, ...] = ("registry.example.com/team/",)
    cap: int = 12
    require_digest: bool = False

    @property
    def workspace(self):
        source = self.server or "demo"
        return hashlib.sha256((source + "|" + self.namespace).encode()).hexdigest()[:24]

    def __post_init__(self):
        if self.mode not in ("demo", "read", "apply"):
            raise ValueError("NARU_MODE는 demo, read, apply 중 하나입니다.")
        if not re.fullmatch(NAME, self.namespace) or len(self.namespace) > 63:
            raise ValueError("대상 네임스페이스를 확인하세요.")
        if not 1 <= self.cap <= 30:
            raise ValueError("NARU_MAX_REPLICAS 범위는 1~30입니다.")
        if not re.fullmatch(r"[a-zA-Z0-9._~-]{32,160}", self.access):
            raise ValueError(
                "접속 파일에는 영문·숫자·._~-로 된 임의 값 32~160자를 넣으세요."
            )
        if self.mode == "demo":
            if self.server or self.token_file or self.ca_file:
                raise ValueError("연습 모드에서는 외부 연결을 사용하지 않습니다.")
            return
        if self.namespace in {
            "default",
            "kube-system",
            "kube-public",
            "kube-node-lease",
        } or self.namespace.startswith("kube-"):
            raise ValueError("전용 네임스페이스를 지정하세요.")
        parsed = urlsplit(self.server)
        if (
            parsed.scheme != "https"
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password
            or parsed.path
            or parsed.query
            or parsed.fragment
            or parsed.port == 0
            or parsed.netloc.endswith(":")
            or re.search(r"[\s\\?#]", self.server)
        ):
            raise ValueError("NARU_SERVER에는 경로 없는 HTTPS 주소를 지정하세요.")
        if (
            not self.token_file
            or not self.token_file.is_file()
            or not self.ca_file
            or not self.ca_file.is_file()
        ):
            raise ValueError("토큰과 인증기관 파일 두 개를 지정하세요.")
        if not self.allowed or any(
            not re.fullmatch(rf"{REGISTRY}/(?:{PATH}/)+", s) for s in self.allowed
        ):
            raise ValueError(
                "레지스트리와 경로로 구성한 이미지 접두어를 지정하세요. 끝에 /가 필요합니다."
            )


def load_settings(env=None, access=None):
    env = env if env is not None else os.environ
    mode = env.get("NARU_MODE", "demo")
    home = Path(env.get("NARU_HOME", Path.home() / ".naru")).expanduser().resolve()

    def path(name):
        return Path(env[name]).expanduser().resolve() if env.get(name) else None

    file = path("NARU_ACCESS_FILE")
    if access is None:
        if not file:
            raise ValueError(
                "NARU_ACCESS_FILE이 필요합니다. 직접 실행하려면 python -m app을 사용하세요."
            )
        access = file.read_text(encoding="ascii").strip()
    if mode == "demo":
        return Settings(home=home, access=access)
    if file and file == path("NARU_TOKEN_FILE"):
        raise ValueError("접속 파일과 클러스터 토큰 파일은 따로 관리하세요.")
    digest = env.get("NARU_REQUIRE_DIGEST", "1")
    if digest not in {"0", "1"}:
        raise ValueError("NARU_REQUIRE_DIGEST는 1 또는 0입니다.")
    return Settings(
        home=home,
        access=access,
        mode=mode,
        namespace=env.get("NARU_NAMESPACE", ""),
        server=env.get("NARU_SERVER", "").rstrip("/"),
        token_file=path("NARU_TOKEN_FILE"),
        ca_file=path("NARU_CA_FILE"),
        allowed=tuple(
            s.strip() for s in env.get("NARU_IMAGES", "").split(",") if s.strip()
        ),
        cap=int(env.get("NARU_MAX_REPLICAS", "12")),
        require_digest=digest == "1",
    )


def random_key():
    return secrets.token_urlsafe(32)
