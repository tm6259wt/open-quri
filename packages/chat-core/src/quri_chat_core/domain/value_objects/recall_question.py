"""教材を閉じて思い出す問いと、残した所でのやりとり。"""

from dataclasses import dataclass

MAX_QUESTION_LENGTH = 500
MAX_ANSWER_LENGTH = 2000
MAX_HINT_LENGTH = 500


def _validate(text: str, limit: int) -> None:
    if not text.strip() or len(text) > limit:
        raise ValueError(f"空白だけでない{limit}文字以内の文を入れてください。")


@dataclass(frozen=True)
class RecallQuestion:
    question: str
    answer: str
    hint: str | None = None

    def __post_init__(self) -> None:
        _validate(self.question, MAX_QUESTION_LENGTH)
        _validate(self.answer, MAX_ANSWER_LENGTH)
        if self.hint is not None:
            _validate(self.hint, MAX_HINT_LENGTH)


@dataclass(frozen=True)
class RecallTalk:
    question: str
    explanation: str
