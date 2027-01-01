"""2 つの版に同じことを聞いて、返事と待った時間を残す"""

import json
import time
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
from questions import Passage, Questions, Value
from recorder import Recorder
from records import (
    SIDES,
    Answer,
    EvaluationError,
    Heard,
    Kind,
    Side,
    append_answer,
    read_answers,
)

_PATIENCE_SECONDS = 300
_QUIZ_PATH = "/v1/messages/{message_id}/passage-question"


@dataclass(frozen=True)
class Version:
    """動いている 1 つの版の demo-api。その版の画面と同じ頼み方で聞く"""

    client: httpx.Client
    questions: Questions
    material_id: str
    # 選んだ文を、質問と分けて受け取れるか
    takes_passage: bool
    writes_quiz: bool

    @classmethod
    def connect(cls, url: str, questions: Questions) -> "Version":
        client = httpx.Client(base_url=url, timeout=_PATIENCE_SECONDS)
        api = client.get("/openapi.json").json()
        lecture = f"/v1/courses/{questions.course}/lectures/{questions.lecture}"
        materials = client.get(f"{lecture}/materials").raise_for_status().json()
        if len(materials) != 1:
            raise EvaluationError(f"教材が 1 つの講義だけを測れます: {lecture}: {len(materials)}")
        return cls(
            client=client,
            questions=questions,
            material_id=materials[0]["id"],
            takes_passage="focus" in api["components"]["schemas"]["ChatRequest"]["properties"],
            writes_quiz=_QUIZ_PATH in api["paths"],
        )

    def explain(self, passage: Passage) -> Heard:
        """文の意味を聞く。選んだ文を受け取れない版では、文を写して聞く"""
        if not self.takes_passage:
            return self._chat(f"「{passage.text}」の意味が分からないです。")
        focus = {
            "type": "material_passage",
            "material_id": self.material_id,
            "page_number": passage.page,
            "text": passage.text,
        }
        return self._chat("この文の意味が分からないです。", focus=focus)

    def read_value(self, value: Value) -> Heard:
        """ページを見ながら、図や表の値を聞く。見ているページを使わない版は、location を無視する"""
        segments = [
            {"type": "course", "slug": self.questions.course},
            {"type": "lecture", "slug": self.questions.lecture},
            {"type": "material", "id": self.material_id, "page_number": value.page},
        ]
        message = f"{value.page} ページについて質問です。{value.ask}"
        return self._chat(message, location={"segments": segments})

    def write_quiz(self, message_id: str) -> Heard:
        """説明の後の問いを作らせる。問いが作れなかったときは、返事が空になる"""
        started = time.monotonic()
        reply = self.client.post(_QUIZ_PATH.format(message_id=message_id))
        seconds = _since(started)
        if reply.is_error:
            return Heard("", seconds, error=f"{reply.status_code}: {reply.text[:300]}")
        return Heard(reply.json()["text"] if reply.content else "", seconds)

    def _chat(self, message: str, **more: Any) -> Heard:
        scope = {
            "type": "lecture",
            "course_slug": self.questions.course,
            "lecture_slug": self.questions.lecture,
        }
        body = {"message": message, "request_token": str(uuid4()), "scope": scope, **more}
        started = time.monotonic()
        try:
            with self.client.stream("POST", "/v1/chat", json=body) as reply:
                if reply.is_error:
                    reason = reply.read().decode()[:300]
                    return Heard("", _since(started), error=f"{reply.status_code}: {reason}")
                lines = (line for line in reply.iter_lines() if line.startswith("data: {"))
                events = (json.loads(line.removeprefix("data: ")) for line in lines)
                return listen(events, partial(_since, started))
        except httpx.ReadTimeout:
            return Heard("", _since(started), error=f"{_PATIENCE_SECONDS} 秒、返事が来ない")


def _since(started: float) -> float:
    return round(time.monotonic() - started, 2)


def listen(events: Iterable[dict[str, Any]], clock: Callable[[], float]) -> Heard:
    """返事を終わりまで聞く。clock は、質問を送ってからの秒数を返す"""
    reply = ""
    first: float | None = None
    body: float | None = None
    searches = 0
    message_id: str | None = None
    error: str | None = None
    for event in events:
        message_id = event.get("messageId") or message_id
        match event["type"]:
            case "text-delta":
                now = clock()
                first = now if first is None else first
                body = now if body is None else body
                reply += event["delta"]
            case "tool-input-available":
                # ここまでの文は、「資料で確認します」のような前置きだった
                body = None
                searches += 1
            case "error":
                error = event["errorText"]
    return Heard(reply, clock(), first, body, searches, message_id, error)


def ask_all(
    questions: Questions,
    versions: Mapping[Side, Version],
    recorder: Recorder,
    path: Path,
    wait: Callable[[], None],
) -> None:
    """全部の質問を 1 件ずつ、毎回新しい会話で聞く。もう返事がある質問は飛ばす"""
    done = {
        (a.side, a.kind, a.name): a
        for a in read_answers(path)
        if a.questions == questions.name and a.heard.error is None
    }

    def measure(side: Side, kind: Kind, name: str, ask: Callable[[], Heard]) -> Answer:
        if kept := done.get((side, kind, name)):
            return kept
        wait()
        with recorder.capture() as calls:
            heard = ask()
        answer = Answer(questions.name, side, kind, name, heard, tuple(calls))
        append_answer(path, answer)
        ending = heard.error or " ".join(heard.reply[-60:].split())
        print(f"{questions.name} {name} {kind} {side}: {heard.seconds} 秒 … {ending}", flush=True)
        return answer

    for side, passage in _in_turn(questions.passages):
        version = versions[side]
        heard = measure(side, "passage", passage.name, partial(version.explain, passage)).heard
        if passage.quiz and version.writes_quiz and heard.message_id and heard.error is None:
            quiz = partial(version.write_quiz, heard.message_id)
            measure(side, "quiz", passage.name, quiz)
    for side, value in _in_turn(questions.values):
        measure(side, "value", value.name, partial(versions[side].read_value, value))


def _in_turn[T](items: Sequence[T]) -> Iterator[tuple[Side, T]]:
    """先に聞く版を 1 件ごとに入れ替える。後に聞かれた版が得か損をしても、片方に偏らせないため"""
    for number, item in enumerate(items):
        for side in SIDES if number % 2 == 0 else reversed(SIDES):
            yield side, item
