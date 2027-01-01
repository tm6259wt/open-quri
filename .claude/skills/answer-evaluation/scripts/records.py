"""測った結果の形と、その読み書き

1 つの質問を 1 行にして足していく。聞き直した質問は行が増えるので、読むときに最後の行だけを使う。
"""

import json
from collections.abc import Iterable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

Side = Literal["before", "after"]
Kind = Literal["passage", "value", "quiz"]

SIDES: tuple[Side, Side] = ("before", "after")


class EvaluationError(Exception):
    """使う人が直せる誤り。文をそのまま見せる"""


@dataclass(frozen=True)
class Call:
    """AI を 1 回呼んだ記録。文の中身と API キーは入れない"""

    status: int
    # 返事の終わりまで届いたか
    finished: bool
    # AI の側の記録。返さない AI では None になる
    input_tokens: int | None
    output_tokens: int | None
    reading_seconds: float | None
    writing_seconds: float | None
    # OpenAI の数え方。絵の数え方はモデルで違うので、幅と高さのまま持つ
    text_tokens: int
    images: tuple[tuple[int, int], ...]
    reply_tokens: int
    # 渡した物が、同じ質問の前の頼みを終わりの発言まで含むときの、その分
    repeated_text_tokens: int
    repeated_images: int

    @property
    def failed(self) -> bool:
        return self.status != 200 or not self.finished


@dataclass(frozen=True)
class Heard:
    """1 つの質問で、送った側が見た物"""

    reply: str
    # 送ってから返事の終わりまで
    seconds: float
    # 最初の字が出るまで
    first_seconds: float | None = None
    # 検索の前の前置きを除いて、本文の最初の字が出るまで
    body_seconds: float | None = None
    searches: int = 0
    message_id: str | None = None
    error: str | None = None


@dataclass(frozen=True)
class Answer:
    """どの版に何を聞いて、何が返ったか"""

    questions: str
    side: Side
    kind: Kind
    name: str
    heard: Heard
    calls: tuple[Call, ...]


def append_answer(path: Path, answer: Answer) -> None:
    with path.open("a", encoding="utf-8") as file:
        file.write(json.dumps(asdict(answer), ensure_ascii=False) + "\n")


def read_answers(path: Path) -> list[Answer]:
    if not path.exists():
        return []
    answers = map(_answer, path.read_text(encoding="utf-8").splitlines())
    latest = {(a.questions, a.side, a.kind, a.name): a for a in answers}
    return list(latest.values())


def _answer(line: str) -> Answer:
    row: dict[str, Any] = json.loads(line)
    calls = tuple(
        Call(**call | {"images": tuple((width, height) for width, height in call["images"])})
        for call in row["calls"]
    )
    return Answer(**row | {"heard": Heard(**row["heard"]), "calls": calls})


def answered(answers: Iterable[Answer], side: Side, kind: Kind) -> list[Answer]:
    """返事が出た質問だけを選ぶ"""
    return [a for a in answers if (a.side, a.kind) == (side, kind) and a.heard.error is None]
