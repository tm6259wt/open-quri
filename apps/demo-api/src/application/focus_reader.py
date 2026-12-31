"""質問の対象を説明するために、教材のページを読む"""

from typing import Protocol

from quri_chat_core.domain.value_objects.focus_view import FocusView
from quri_chat_core.domain.value_objects.message_focus import MessageFocus


class FocusNotFoundError(Exception):
    """質問の対象のページを読めない（教材がない、公開していない、PDF でない、ページがない）"""


class FocusReader(Protocol):
    """質問の対象に応じて必要なページを読む口"""

    async def read(self, focus: MessageFocus) -> FocusView:
        """
        Raises:
            FocusNotFoundError: 質問の対象のページを読めない場合
        """
        ...
