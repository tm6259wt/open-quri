"""チャットドメインの例外定義"""

from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.sequence_id import SequenceId
from quri_chat_core.domain.value_objects.thread_id import ThreadId
from quri_chat_core.domain.value_objects.user_id import UserId


class ThreadNotFoundError(Exception):
    """指定されたスレッドが見つからない"""

    def __init__(self, thread_id: ThreadId):
        self.thread_id = thread_id
        super().__init__(f"Thread not found: {thread_id}")


class UserNotFoundError(Exception):
    """指定されたユーザーが見つからない"""

    def __init__(self, user_sub: UserId):
        self.user_sub = user_sub
        super().__init__(f"User not found: {user_sub}")


class ThreadCreationFailedError(Exception):
    """スレッドの作成に失敗した"""

    def __init__(self, reason: str = ""):
        super().__init__(f"Thread creation failed{': ' + reason if reason else ''}")


class ScopeConflictError(Exception):
    """既存スレッドにスコープを指定した"""

    def __init__(self, thread_id: ThreadId):
        self.thread_id = thread_id
        super().__init__(
            f"Cannot set scope on existing thread: {thread_id}. "
            "Use PATCH /v1/threads/{id} to change scope."
        )


class CorruptMessageDataError(Exception):
    """メッセージの永続化データが破損している"""

    def __init__(self, message_id: MessageId, detail: str):
        self.message_id = message_id
        super().__init__(f"Corrupt message data (message_id={message_id}): {detail}")


class CorruptTraceDataError(Exception):
    """シーケンスのトレースステップ永続化データが破損している"""

    def __init__(self, sequence_id: SequenceId, detail: str):
        self.sequence_id = sequence_id
        super().__init__(f"Corrupt trace data (sequence_id={sequence_id}): {detail}")


class ScopeResolutionError(Exception):
    """スコープの解決に失敗した"""

    def __init__(self, resource_type: str, slug: str):
        self.resource_type = resource_type
        self.slug = slug
        super().__init__(f"{resource_type} not found: {slug}")


class MessageNotFoundError(Exception):
    """指定されたメッセージが見つからない、または別ユーザーのスレッドに属する"""

    def __init__(self, message_id: MessageId):
        self.message_id = message_id
        super().__init__(f"Message not found: {message_id}")


class InvalidFeedbackTargetError(Exception):
    """フィードバック対象として不適切なメッセージ（user/system ロール等）"""

    def __init__(self, message_id: MessageId, reason: str):
        self.message_id = message_id
        self.reason = reason
        super().__init__(f"Invalid feedback target (message_id={message_id}): {reason}")


class InvalidAnswerError(Exception):
    """シーケンスの回答にできないメッセージ（assistant 以外のロール、2 つめの回答）"""

    def __init__(self, sequence_id: SequenceId, reason: str):
        self.sequence_id = sequence_id
        super().__init__(f"Invalid answer (sequence_id={sequence_id}): {reason}")
