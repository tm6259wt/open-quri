"""読み込み元に依存しない、学習メモリ生成への会話入力。"""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, field_validator


class MemoryMessage(BaseModel, frozen=True):
    role: Literal["user", "assistant"]
    content: str
    sent_at: AwareDatetime

    @field_validator("sent_at", mode="before")
    @classmethod
    def parse_timestamp(cls, value: str | datetime) -> datetime:
        return datetime.fromisoformat(value) if isinstance(value, str) else value


class MemoryConversation(BaseModel, frozen=True):
    external_id: UUID
    title: str
    messages: tuple[MemoryMessage, ...]
