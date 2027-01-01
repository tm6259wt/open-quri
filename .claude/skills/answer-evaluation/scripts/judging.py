"""どの版の返事かを伏せた判定の紙を作り、付いた判定をどの版の物かに戻す"""

import json
import random
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from questions import Questions
from records import SIDES, Answer, EvaluationError, Kind, Side

from src.infrastructure.pdf_file import read_pdf_pages, render_pdf_page

_BRIEF = Path(__file__).parents[1] / "brief.md"
_PAGE_LONG_SIDE = 1632


@dataclass(frozen=True)
class ExplanationVerdict:
    must: tuple[bool, ...]
    asked_back: bool
    wrong: str
    easy: int


@dataclass(frozen=True)
class ValueVerdict:
    correct: bool


@dataclass(frozen=True)
class Judged:
    """1 つの返事に、1 人の判定者が付けた判定"""

    questions: str
    side: Side
    name: str
    verdict: ExplanationVerdict | ValueVerdict


def make_sheet(questions: Questions, answers: list[Answer], out: Path) -> Path:
    """判定する AI に渡すフォルダを作る。番号とどの版かの対応は、その外に置く"""
    sheet = out / "sheets" / questions.name
    if sheet.exists():
        raise EvaluationError(f"判定の紙はもうあります。作り直すときは先に消してください: {sheet}")
    replies = {(a.side, a.kind, a.name): _seen(a) for a in answers if a.questions == questions.name}
    passages = {
        p.name: {"page": p.page, "passage": p.text, "must": p.must} for p in questions.passages
    }
    values = {v.name: {"page": v.page, "ask": v.ask, "answer": v.answer} for v in questions.values}
    groups: tuple[tuple[Kind, dict[str, Any]], ...] = (("passage", passages), ("value", values))
    if missing := [
        f"{side}/{name}"
        for kind, asked in groups
        for name in asked
        for side in SIDES
        if (side, kind, name) not in replies
    ]:
        raise EvaluationError(f"まだ聞いていない質問があります: {'、'.join(missing)}")

    key: dict[str, tuple[Side, str]] = {}

    def mixed(prefix: str, kind: Kind, asked: dict[str, Any]) -> list[dict[str, Any]]:
        """2 つの版の返事を混ぜて並べ、番号を付ける"""
        rows = [(side, name) for name in asked for side in SIDES]
        random.shuffle(rows)
        numbered = {f"{prefix}{number:02}": row for number, row in enumerate(rows, 1)}
        key.update(numbered)
        return [
            {"id": number, **asked[name], "reply": replies[side, kind, name]}
            for number, (side, name) in numbered.items()
        ]

    reply_items = mixed("r", "passage", passages)
    value_items = mixed("v", "value", values)
    pdf = questions.pdf()
    pages = {
        page: (
            render_pdf_page(pdf, page, long_side=_PAGE_LONG_SIDE).data,
            read_pdf_pages(pdf, first=page, last=page)[0],
        )
        for page in {item["page"] for item in [*reply_items, *value_items]}
    }

    (sheet / "pages").mkdir(parents=True)
    for page, (picture, text) in pages.items():
        (sheet / f"pages/p{page:03}.png").write_bytes(picture)
        (sheet / f"pages/p{page:03}.txt").write_text(text, encoding="utf-8")
    _write(sheet / "replies.json", reply_items)
    _write(sheet / "values.json", value_items)
    _write(_key(questions, out), key)
    (sheet / "brief.md").write_text(_BRIEF.read_text(encoding="utf-8"), encoding="utf-8")
    return sheet


def read_verdicts(questions: Questions, out: Path, judge: str) -> list[Judged]:
    path = out / "sheets" / questions.name / f"verdicts-{judge}.json"
    try:
        key = json.loads(_key(questions, out).read_text(encoding="utf-8"))
        verdicts = json.loads(path.read_text(encoding="utf-8"))
        given = {verdict["id"]: verdict for verdict in verdicts}
        numbers = Counter(verdict["id"] for verdict in verdicts)
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise EvaluationError(f"判定を読めません: {path}: {error!r}") from error
    if different := sorted(
        id for id in key.keys() | numbers if (id in key, numbers[id]) != (True, 1)
    ):
        raise EvaluationError(f"判定は番号ごとに 1 つです: {path}: {'、'.join(different)}")
    points = {passage.name: len(passage.must) for passage in questions.passages}
    judged = []
    for number, (side, name) in key.items():
        verdict = _verdict(given[number], points[name] if number.startswith("r") else None)
        if verdict is None:
            raise EvaluationError(f"判定が決まった形ではありません: {path}: {number}")
        judged.append(Judged(questions.name, side, name, verdict))
    return judged


def _verdict(given: dict[str, Any], points: int | None) -> ExplanationVerdict | ValueVerdict | None:
    """points は、説明に付いている要点の数。値の質問では None"""
    match given:
        case {"correct": bool(correct)} if points is None:
            return ValueVerdict(correct)
        case {
            "must": [*must],
            "asked_back": bool(asked_back),
            "wrong": str(wrong),
            "easy": int(easy),
        } if [type(point) for point in must] == [bool] * (points or 0) and (
            type(easy) is int and easy in (1, 2, 3)
        ):
            return ExplanationVerdict(tuple(must), asked_back, wrong, easy)
    return None


def _seen(answer: Answer) -> str:
    return "（返事が出なかった）" if answer.heard.error else answer.heard.reply


def _key(questions: Questions, out: Path) -> Path:
    return out / "keys" / f"{questions.name}.json"


def _write(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
