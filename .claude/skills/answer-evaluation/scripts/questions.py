"""質問セット。どの教材の、どの文と値について聞くか"""

import json
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from records import EvaluationError

from src.infrastructure.index_db import connect_index


@dataclass(frozen=True)
class Passage:
    """意味を聞く文"""

    name: str
    page: int
    text: str
    # 正しい説明に入っていてほしいこと
    must: tuple[str, ...]
    # 説明の後の問いも作らせるか
    quiz: bool = False


@dataclass(frozen=True)
class Value:
    """図や表の中の値を聞く質問"""

    name: str
    page: int
    ask: str
    answer: str


@dataclass(frozen=True)
class Questions:
    name: str
    index: str
    materials: str
    course: str
    lecture: str
    passages: tuple[Passage, ...]
    values: tuple[Value, ...]

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> "Questions":
        passages = (Passage(**p | {"must": tuple(p["must"])}) for p in data["passages"])
        values = (Value(**v) for v in data["values"])
        return cls(**data | {"passages": tuple(passages), "values": tuple(values)})

    @classmethod
    def from_file(cls, path: Path) -> "Questions":
        """名前はファイル名から決める。index と materials は、ファイルのある場所から数える"""
        place = path.resolve().parent
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            paths = {key: str((place / data[key]).resolve()) for key in ("index", "materials")}
            questions = cls.from_json(data | paths | {"name": path.stem})
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise EvaluationError(f"質問セットを読めません: {path}: {error!r}") from error
        for group in (questions.passages, questions.values):
            names = [question.name for question in group]
            if repeated := {name for name in names if names.count(name) > 1}:
                raise EvaluationError(f"同じ名前の質問があります: {path}: {sorted(repeated)}")
        return questions

    def pdf(self) -> Path:
        """講義の教材。どのページの話かを取り違えないように、1 つだけの講義に限る"""
        with closing(connect_index(Path(self.index))) as index:
            found = index.execute(
                "SELECT file_name FROM materials WHERE course_slug = ? AND lecture_slug = ?",
                (self.course, self.lecture),
            ).fetchall()
        if len(found) != 1:
            raise EvaluationError(f"教材が 1 つの講義だけを測れます: {self.lecture}: {len(found)}")
        return Path(self.materials) / found[0]["file_name"]
