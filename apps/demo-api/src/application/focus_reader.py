"""選んだ文や囲んだ所を説明するために、教材のページを読む"""

from typing import Protocol

from quri_chat_core.domain.value_objects.focus_view import FocusView
from quri_chat_core.domain.value_objects.message_focus import MessageFocus


class FocusNotFoundError(Exception):
    """選んだ文や囲んだ所のあるページを読めない（教材がない、公開していない、PDF でない、ページがない）"""


class FocusReader(Protocol):
    """選んだ文や囲んだ所のあるページと、その前後のページを読む口"""

    async def read(self, focus: MessageFocus) -> FocusView:
        """
        Raises:
            FocusNotFoundError: 選んだ文や囲んだ所のあるページを読めない場合
        """
        ...
