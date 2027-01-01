"""質問セットを読む所のテスト"""

import json
from pathlib import Path
from typing import Any

import pytest
from questions import Passage, Questions, Value
from records import EvaluationError
from sample_index import write_index

SET: dict[str, Any] = {
    "index": "data/lru.sqlite",
    "materials": "../materials",
    "course": "computing",
    "lecture": "cache",
    "passages": [{"name": "p1", "page": 1, "text": "文", "must": ["a"], "quiz": True}],
    "values": [{"name": "v1", "page": 2, "ask": "何分前ですか。", "answer": "20 分前"}],
}


def _write(folder: Path, **change: Any) -> Path:
    path = folder / "lru.json"
    path.write_text(json.dumps(SET | change, ensure_ascii=False), encoding="utf-8")
    return path


class TestQuestions:
    def test_名前はファイル名から決めパスはファイルの場所から数える(self, tmp_path: Path) -> None:
        questions = Questions.from_file(_write(tmp_path))

        assert questions.name == "lru"
        assert questions.index == str(tmp_path / "data/lru.sqlite")
        assert questions.materials == str(tmp_path.parent / "materials")
        assert questions.passages == (Passage("p1", 1, "文", ("a",), quiz=True),)
        assert questions.values == (Value("v1", 2, "何分前ですか。", "20 分前"),)

    @pytest.mark.parametrize(
        ("change", "reason"),
        [
            ({"passages": [{"name": "p1", "page": 1, "text": "文"}]}, "must"),
            ({"values": [SET["values"][0]] * 2}, "v1"),
        ],
    )
    def test_形が違うか名前が重なる質問セットは理由を示して断る(
        self, tmp_path: Path, change: dict[str, Any], reason: str
    ) -> None:
        with pytest.raises(EvaluationError, match=reason):
            Questions.from_file(_write(tmp_path, **change))

    def test_教材のPDFを索引から探す(self, tmp_path: Path) -> None:
        questions = Questions.from_file(_write(tmp_path, index="lru.sqlite"))
        write_index(tmp_path / "lru.sqlite", ("cache", "lru.pdf"), ("other", "other.pdf"))

        assert questions.pdf() == tmp_path.parent / "materials/lru.pdf"

    def test_教材が2つある講義はどちらのページか分からないので断る(self, tmp_path: Path) -> None:
        questions = Questions.from_file(_write(tmp_path, index="lru.sqlite"))
        write_index(tmp_path / "lru.sqlite", ("cache", "1.pdf"), ("cache", "2.pdf"))

        with pytest.raises(EvaluationError, match="1 つ"):
            questions.pdf()
