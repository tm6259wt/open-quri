"""選んだ文を説明するために教材を読む。"""

from typing import Protocol

from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.passage_view import PassageView


class PassageNotFoundError(Exception):
    """選んだページを参照できない。"""


class PassageReader(Protocol):
    async def read(self, passage: MaterialPassage) -> PassageView: ...
