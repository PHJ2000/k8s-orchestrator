"""로컬 사용자 한 명을 위한 시작 명령."""

from __future__ import annotations

import argparse
import os
import socket
import sys
import threading
import webbrowser

import uvicorn

from .main import create_app
from .settings import load_settings, random_key


def main():
    parser = argparse.ArgumentParser(
        prog="python -m app", description="나루 · 로컬 배포 작업대"
    )
    parser.add_argument(
        "--port", type=int, default=8815, help="127.0.0.1에서만 사용합니다"
    )
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        parser.error("포트는 1024~65535 사이입니다.")
    generated = not os.environ.get("NARU_ACCESS_FILE")
    if generated and not sys.stdout.isatty() and args.no_browser:
        parser.error("비대화형 실행은 NARU_ACCESS_FILE을 지정하세요.")
    try:
        config = load_settings(access=random_key() if generated else None)
    except (OSError, ValueError) as exc:
        if type(exc) is ValueError and str(exc).startswith(
            ("NARU_", "대상 ", "토큰과 ", "레지스트리", "접속 파일", "전용 네임")
        ):
            parser.error(str(exc))
        parser.error("접속 설정을 확인하세요. README.md를 참고하세요.")
    once = random_key() if not args.no_browser else None
    url = f"http://127.0.0.1:{args.port}/"
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind(("127.0.0.1", args.port))
            sock.listen(64)
        except OSError:
            parser.error("로컬 포트를 열 수 없습니다. --port로 다른 번호를 지정하세요.")
        print("나루 ·", config.mode, config.namespace, "·", url, flush=True)
        if generated and sys.stdout.isatty():
            print("이 터미널 전용 접속 키 (공유 금지)", config.access, flush=True)
        if once:
            threading.Thread(
                target=webbrowser.open, args=(url + "#open=" + once,), daemon=True
            ).start()
        server = uvicorn.Server(
            uvicorn.Config(
                create_app(config, once=once),
                host="127.0.0.1",
                port=args.port,
                proxy_headers=False,
                access_log=False,
                server_header=False,
            )
        )
        server.run(sockets=[sock])


if __name__ == "__main__":
    main()
