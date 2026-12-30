"""説明のあとに出す問いを作る。"""

from typing import Protocol

from quri_chat_core.domain.value_objects.focus_view import FocusView


class FocusQuestionWriter(Protocol):
    async def write(self, *, view: FocusView, question: str, explanation: str) -> str | None:
        """問いを出さないと判断したら None。作成に失敗したときは例外を送る。"""
        ...
