"""説明のあとに出す問いを作る。"""

from typing import Protocol

from quri_chat_core.domain.value_objects.passage_view import PassageView


class PassageQuestionWriter(Protocol):
    async def write(self, *, view: PassageView, question: str, explanation: str) -> str | None:
        """問いを出さないと判断したら None。作成に失敗したときは例外を送る。"""
        ...
