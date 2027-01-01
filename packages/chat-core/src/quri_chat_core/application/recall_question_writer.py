"""残した所とそこでのやりとりから、後で思い出す問いを作る。"""

from collections.abc import Sequence
from typing import Protocol

from quri_chat_core.domain.value_objects.focus_view import FocusView
from quri_chat_core.domain.value_objects.recall_question import RecallQuestion, RecallTalk


class RecallQuestionWriter(Protocol):
    async def write(
        self, *, view: FocusView, title: str, talks: Sequence[RecallTalk], language: str
    ) -> RecallQuestion | None:
        """問うことがなければ None。作成に失敗したときは例外を送る。"""
        ...
