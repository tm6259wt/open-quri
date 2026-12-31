"""見ているページの話かどうかを見分ける口。"""

from dataclasses import dataclass
from typing import Literal, Protocol

from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.value_objects.focus_view import PageView
from quri_chat_core.domain.value_objects.message_focus import MaterialPage


@dataclass(frozen=True)
class PageSortResult:
    outcome: Literal["page", "other", "failed"]
    input_tokens: int = 0
    output_tokens: int = 0


class PageQuestionSorter(Protocol):
    async def sort(
        self, view: PageView, message: str, history: tuple[Message, ...]
    ) -> PageSortResult: ...


@dataclass(frozen=True)
class PageSortTrace:
    page: MaterialPage
    result: PageSortResult
    elapsed_s: float
