"""serve をメインプロセスと同じく子のプロセスとして起動し、標準入出力でやり取りするテスト

Windows では、標準入出力の文字コードの既定が OS の文字コードになり、改行も CRLF になる。また、Electron が渡す
パイプをイベントループで読むと、次の行が届くまでループ全体が止まる。どれも Windows のランナーで確かめる。
"""

import json
import os
import queue
import subprocess
import sys
import threading
from pathlib import Path

TIMEOUT = 60


class ServeProcess:
    def __init__(self, data_dir: Path, *, io_encoding: str) -> None:
        # 標準入出力の文字コードは PYTHONIOENCODING で決める（PYTHONUTF8 があると、そちらの UTF-8 で書けてしまう）
        env = {key: value for key, value in os.environ.items() if key != "PYTHONUTF8"} | {
            "QURI_DESKTOP_DATA_DIR": str(data_dir),
            "PYTHONIOENCODING": io_encoding,
        }
        self.process = subprocess.Popen(
            [sys.executable, "-m", "quri_desktop_backend.cli", "serve"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=env,
        )
        self._lines: queue.Queue[bytes] = queue.Queue()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        assert self.process.stdout is not None
        for line in self.process.stdout:
            self._lines.put(line)
        # 標準出力が閉じた（プロセスが終わった）ことを、待っている側にすぐ知らせる
        self._lines.put(b"")

    def send(self, message: dict[str, object]) -> None:
        assert self.process.stdin is not None
        self.process.stdin.write(json.dumps(message).encode() + b"\n")
        self.process.stdin.flush()

    def next_line(self) -> bytes:
        line = self._lines.get(timeout=TIMEOUT)
        assert line, "serve が応答の途中で終わりました"
        return line

    def close_stdin(self) -> int:
        assert self.process.stdin is not None
        self.process.stdin.close()
        return self.process.wait(timeout=TIMEOUT)

    def kill(self) -> None:
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait()


def _events(process: ServeProcess, request_id: str) -> list[dict[str, object]]:
    """ある要求への応答を、done か error まで集める"""
    events: list[dict[str, object]] = []
    while not events or events[-1]["event"] not in {"done", "error"}:
        message = json.loads(process.next_line())
        if message.get("id") == request_id:
            events.append(message)
    return events


def test_標準入力を開いたまま次の要求を待つあいだも_届いた要求に応える(tmp_path: Path) -> None:
    process = ServeProcess(tmp_path, io_encoding="utf-8")
    try:
        assert json.loads(process.next_line()) == {"event": "ready"}
        process.send({"id": "1", "method": "status", "params": {}})
        events = _events(process, "1")
        assert [event["event"] for event in events] == ["status", "done"]
        assert events[0]["signed_in"] is False
    finally:
        process.kill()


def test_標準出力の文字コードの既定によらず_UTF8_とLFで書く(tmp_path: Path) -> None:
    # Windows の既定の文字コード（日本語を書けない）を、ほかの OS でも同じに再現する
    process = ServeProcess(tmp_path, io_encoding="cp1252")
    try:
        process.next_line()
        process.send({"id": "1", "method": "未知", "params": {}})
        line = process.next_line()
        assert line.endswith(b"}\n")
        assert json.loads(line.decode("utf-8")) == {
            "id": "1",
            "event": "error",
            "message": "unknown method: 未知",
        }
    finally:
        process.kill()


def test_標準入力を閉じると終わる(tmp_path: Path) -> None:
    process = ServeProcess(tmp_path, io_encoding="utf-8")
    try:
        process.next_line()
        assert process.close_stdin() == 0
    finally:
        process.kill()
