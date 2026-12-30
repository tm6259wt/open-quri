"""メッセージエンティティ"""

import dataclasses
from dataclasses import dataclass
from datetime import datetime

from ..errors import InvalidFeedbackTargetError
from ..value_objects.context_reference import ContextReference
from ..value_objects.message_feedback_type import MessageFeedbackType
from ..value_objects.message_focus import MessageFocus
from ..value_objects.message_id import MessageId
from ..value_objects.message_role import MessageRole
from ..value_objects.source_document import SourceDocument


@dataclass(frozen=True)
class Message:
    """発話単位を表すエンティティ

    1つの発話（user/assistant/tool/system）を表す。
    表示対象のテキスト、役割、生成元、thread owner によるフィードバックを保持する。
    """

    id: MessageId
    role: MessageRole
    content: str  # Markdown or structured JSON
    sent_at: datetime  # メッセージが送信された時刻
    references: tuple[ContextReference, ...] = ()
    citations: tuple[SourceDocument, ...] = ()
    feedback: MessageFeedbackType | None = None
    focus: MessageFocus | None = None
    passage_question: str | None = None

    def _ensure_feedback_eligible(self) -> None:
        """フィードバック操作が可能な assistant ロールか検証する。

        Raises:
            InvalidFeedbackTargetError: assistant 以外のロールに呼び出された
        """
        if self.role is not MessageRole.ASSISTANT:
            raise InvalidFeedbackTargetError(
                self.id,
                f"role {self.role.value} is not eligible for feedback",
            )

    def with_feedback(self, feedback_type: MessageFeedbackType) -> "Message":
        """フィードバックを付与・上書きする（assistant ロール限定）。

        Raises:
            InvalidFeedbackTargetError: assistant 以外のロールに付与しようとした
        """
        self._ensure_feedback_eligible()
        return dataclasses.replace(self, feedback=feedback_type)

    def clear_feedback(self) -> "Message":
        """フィードバックを解除する（assistant ロール限定 / 冪等）。

        未付与の状態でも例外なく feedback=None の新インスタンスを返す（冪等）。

        Raises:
            InvalidFeedbackTargetError: assistant 以外のロールに対して呼び出された
        """
        self._ensure_feedback_eligible()
        return dataclasses.replace(self, feedback=None)
