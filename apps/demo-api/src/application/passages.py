"""選んだ文を説明するために、教材のページを読む"""

from typing import Protocol

from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.passage_view import PassageView


class PassageNotFoundError(Exception):
    """選んだ文のあるページを読めない（教材がない、公開していない、PDF でない、ページがない）"""


class PassageReader(Protocol):
    """選んだ文のあるページと、その前後のページを読む口"""

    async def read(self, passage: MaterialPassage) -> PassageView:
        """
        Raises:
            PassageNotFoundError: 選んだ文のあるページを読めない場合
        """
        ...
