"""比べる版の demo-api を、同じ AI、索引、教材、設定で動かす

設定は環境変数で渡すので、.env はこの作業場所か main の作業場所に 1 つあればよい。
"""

import os
import signal
import socket
import subprocess
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import httpx
from questions import Questions
from records import EvaluationError, Side

from src.config import AgentSettings

_START_SECONDS = 180


def commit_of(checkout: Path) -> str:
    """測る commit。commit していない変更があれば -dirty が付く"""
    described = subprocess.run(
        ["git", "describe", "--always", "--dirty", "--abbrev=8", "--exclude=*"],
        cwd=checkout,
        capture_output=True,
        text=True,
    )
    if described.returncode:
        raise EvaluationError(f"repo の作業場所ではありません: {checkout}")
    return described.stdout.strip()


def read_settings(demo_api: Path) -> AgentSettings:
    """demo-api の設定を読む。git worktree に .env がなければ、main の作業場所の物を使う"""
    shared = subprocess.run(
        ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
        cwd=demo_api,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    main = Path(shared).parent / "apps/demo-api"
    return AgentSettings(_env_file=(main / ".env", demo_api / ".env"))


def environment(settings: AgentSettings) -> dict[str, str]:
    """別の作業場所の demo-api に、同じ設定を渡すための環境変数"""
    # この作業場所の部品を、別の版に読ませない
    inherited = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "VIRTUAL_ENV")}
    return inherited | {key.upper(): str(value) for key, value in settings.model_dump().items()}


@contextmanager
def running(
    side: Side, checkout: Path, questions: Questions, settings: AgentSettings, run: Path
) -> Iterator[str]:
    """demo-api を空いている番号で動かし、その URL を渡す。会話とログは run に残す"""
    run.mkdir(parents=True, exist_ok=True)
    name = run / f"{questions.name}-{side}"
    port = _free_port()
    log = name.with_suffix(".log")
    with log.open("ab") as output:
        process = subprocess.Popen(
            ["uv", "run", "--locked", "uvicorn", "src.main:create_app", "--factory"]
            + ["--host", "127.0.0.1", "--port", str(port)],
            cwd=checkout / "apps/demo-api",
            env=environment(settings)
            | {
                "INDEX_DB_PATH": questions.index,
                "MATERIALS_DIR": questions.materials,
                "CHAT_DB_PATH": str(name.with_suffix(".sqlite")),
                "QURI_TRACE": "1",
                "QURI_TRACE_FILE": str(name.with_suffix(".traces.jsonl")),
                "PYDANTIC_AI_NO_BANNER": "1",
            },
            stdout=output,
            stderr=output,
            start_new_session=True,
        )
    url = f"http://127.0.0.1:{port}"
    try:
        _wait_until_healthy(process, url, log)
        yield url
    finally:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        process.wait()


def _wait_until_healthy(process: subprocess.Popen[bytes], url: str, log: Path) -> None:
    deadline = time.monotonic() + _START_SECONDS
    while process.poll() is None and time.monotonic() < deadline:
        try:
            if httpx.get(f"{url}/health").is_success:
                return
        except httpx.TransportError:
            time.sleep(0.5)
    raise EvaluationError(f"demo-api が動きません。理由はログにあります: {log}")


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]
