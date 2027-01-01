"""どの版の返事かを伏せた紙と、判定の集計のテスト"""

import json
from pathlib import Path
from typing import Any

import pytest
from judging import ExplanationVerdict, ValueVerdict, make_sheet, read_verdicts
from questions import Passage, Questions, Value
from records import Answer, EvaluationError, Heard, Kind, Side
from sample_index import write_index

MATERIALS = Path(__file__).parents[2] / "web-app-verification/fixtures"


@pytest.fixture
def questions(tmp_path: Path) -> Questions:
    write_index(tmp_path / "lru.sqlite", ("cache", "lru.pdf"))
    return Questions(
        name="lru",
        index=str(tmp_path / "lru.sqlite"),
        materials=str(MATERIALS),
        course="computing",
        lecture="cache",
        passages=(
            Passage("p1", 1, "古い物を捨てる", ("a", "b")),
            Passage("p3", 3, "E が来た", ("c",)),
        ),
        values=(Value("v1", 2, "B は何分前ですか。", "20 分前"),),
    )


def _answer(side: Side, kind: Kind, name: str, **heard: Any) -> Answer:
    reply = f"{name} への {'古い' if side == 'before' else '新しい'} 返事"
    return Answer("lru", side, kind, name, Heard(reply, 1.0, **heard), ())


ANSWERS = [
    _answer(side, kind, name)
    for side in ("before", "after")
    for kind, name in (("passage", "p1"), ("passage", "p3"), ("value", "v1"))
]


def _judge(sheet: Path, judge: str, **change: Any) -> None:
    """新しい版の返事だけに、要点が全部入っていると判定する"""
    verdicts: list[dict[str, Any]] = []
    for item in json.loads((sheet / "replies.json").read_text()):
        new = "新しい" in item["reply"]
        verdict = {"must": [new] * len(item["must"]), "asked_back": False, "easy": 3 if new else 1}
        verdicts.append({"id": item["id"], "wrong": "" if new else "違う", **verdict} | change)
    for item in json.loads((sheet / "values.json").read_text()):
        verdicts.append({"id": item["id"], "correct": "新しい" in item["reply"]})
    (sheet / f"verdicts-{judge}.json").write_text(json.dumps(verdicts, ensure_ascii=False))


class TestSheet:
    def test_紙には返事とページがありどの版の返事かは書いていない(
        self, questions: Questions, tmp_path: Path
    ) -> None:
        sheet = make_sheet(questions, ANSWERS, tmp_path)

        replies = json.loads((sheet / "replies.json").read_text())
        assert sorted(item["id"] for item in replies) == ["r01", "r02", "r03", "r04"]
        assert {"id", "page", "passage", "must", "reply"} == set(replies[0])
        assert {p.name for p in (sheet / "pages").iterdir()} == {
            f"p00{page}.{kind}" for page in (1, 2, 3) for kind in ("png", "txt")
        }
        written = "".join(p.read_text() for p in sheet.rglob("*.*") if p.suffix != ".png")
        assert "before" not in written
        assert "after" not in written

    def test_返事が出なかったことも判定する人に見せる(
        self, questions: Questions, tmp_path: Path
    ) -> None:
        silent = Answer("lru", "after", "value", "v1", Heard("", 1.0, error="失敗"), ())

        sheet = make_sheet(questions, [*ANSWERS[:-1], silent], tmp_path)

        replies = [item["reply"] for item in json.loads((sheet / "values.json").read_text())]
        assert "（返事が出なかった）" in replies

    def test_まだ聞いていない質問があれば断る(self, questions: Questions, tmp_path: Path) -> None:
        with pytest.raises(EvaluationError, match="v1"):
            make_sheet(questions, ANSWERS[:-1], tmp_path)

    def test_並び順から版を当てられないように毎回でたらめに混ぜる(
        self, questions: Questions, tmp_path: Path
    ) -> None:
        keys = []
        for number in range(4):
            make_sheet(questions, ANSWERS, tmp_path / str(number))
            keys.append((tmp_path / str(number) / "keys/lru.json").read_text())

        assert len(set(keys)) > 1

    def test_判定の途中で紙を作り直さない(self, questions: Questions, tmp_path: Path) -> None:
        make_sheet(questions, ANSWERS, tmp_path)

        with pytest.raises(EvaluationError, match="もうあります"):
            make_sheet(questions, ANSWERS, tmp_path)


class TestVerdicts:
    def test_判定をどの版の返事かに戻す(self, questions: Questions, tmp_path: Path) -> None:
        _judge(make_sheet(questions, ANSWERS, tmp_path), "sol")

        judged = {(j.side, j.name): j.verdict for j in read_verdicts(questions, tmp_path, "sol")}

        assert judged["after", "p1"] == ExplanationVerdict((True, True), False, "", 3)
        assert judged["before", "p1"] == ExplanationVerdict((False, False), False, "違う", 1)
        assert judged["after", "v1"] == ValueVerdict(True)
        assert judged["before", "v1"] == ValueVerdict(False)

    def test_抜けた判定は番号を示して断る(self, questions: Questions, tmp_path: Path) -> None:
        sheet = make_sheet(questions, ANSWERS, tmp_path)
        _judge(sheet, "sol")
        path = sheet / "verdicts-sol.json"
        path.write_text(json.dumps([v for v in json.loads(path.read_text()) if v["id"] != "r02"]))

        with pytest.raises(EvaluationError, match="r02"):
            read_verdicts(questions, tmp_path, "sol")

    def test_同じ番号の判定が2つあれば断る(self, questions: Questions, tmp_path: Path) -> None:
        sheet = make_sheet(questions, ANSWERS, tmp_path)
        _judge(sheet, "sol")
        path = sheet / "verdicts-sol.json"
        verdicts = json.loads(path.read_text())
        path.write_text(json.dumps([*verdicts, verdicts[0]]))

        with pytest.raises(EvaluationError, match="r01"):
            read_verdicts(questions, tmp_path, "sol")

    @pytest.mark.parametrize(
        "change",
        [{"must": [True] * 9}, {"easy": 4}, {"easy": True}, {"easy": 3.0}, {"wrong": None}],
    )
    def test_決まった形でない判定は断る(
        self, questions: Questions, tmp_path: Path, change: dict[str, Any]
    ) -> None:
        _judge(make_sheet(questions, ANSWERS, tmp_path), "sol", **change)

        with pytest.raises(EvaluationError, match="r01"):
            read_verdicts(questions, tmp_path, "sol")
