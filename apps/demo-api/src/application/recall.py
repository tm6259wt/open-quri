"""思い出したい所を、学ぶ人の一日に一つ残す。"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime
from typing import Protocol
from uuid import UUID, uuid4

from quri_chat_core.domain.value_objects.message_focus import MaterialPassage, MessageFocus
from quri_chat_core.domain.value_objects.message_id import MessageId

from src.application.catalog import CatalogService
from src.application.focus_reader import FocusNotFoundError, FocusReader
from src.application.recall_day import recall_day


@dataclass(frozen=True)
class RecallItem:
    id: UUID
    focus: MessageFocus
    title: str
    explanation_id: MessageId | None
    created_at: datetime
    counted_on: date
    kept_on: date


@dataclass(frozen=True)
class Add:
    item: RecallItem
    replaces: UUID | None


class DayTakenError(Exception):
    def __init__(self, current: RecallItem):
        self.current = current


def decide_keep(
    active: list[RecallItem], new: RecallItem, replaces: UUID | None
) -> Add | RecallItem:
    for item in active:
        if item.focus == new.focus:
            return item
    for item in active:
        if item.counted_on == new.counted_on:
            if replaces == item.id:
                return Add(new, item.id)
            raise DayTakenError(item)
    return Add(new, None)


class RecallItemNotFoundError(Exception):
    """指定された記録がない。"""


class RecallRepository(Protocol):
    async def keep(self, new: RecallItem, replaces: UUID | None) -> Add | RecallItem: ...
    async def active(self) -> list[RecallItem]: ...
    async def remove(self, item_id: UUID) -> None: ...


class ExplanationSource(Protocol):
    async def get_explanation_focus(self, message_id: MessageId) -> MessageFocus: ...


class Recall:
    def __init__(
        self,
        repo: RecallRepository,
        source: ExplanationSource,
        reader: FocusReader,
        catalog: CatalogService,
        clock: Callable[[], datetime],
    ):
        self._repo = repo
        self._source = source
        self._reader = reader
        self._catalog = catalog
        self._clock = clock

    async def keep(
        self, source: MaterialPassage | MessageId, utc_offset_minutes: int, replaces: UUID | None
    ) -> Add | RecallItem:
        now = self._clock()
        day = recall_day(now, utc_offset_minutes)
        if isinstance(source, MessageId):
            focus = await self._source.get_explanation_focus(source)
            explanation_id = source
        else:
            focus = source
            explanation_id = None
        await self._reader.read(focus)
        material = await self._catalog.get_material(focus.material_id)
        if not material or not material.course_slug or not material.lecture_slug:
            raise FocusNotFoundError
        lecture = await self._catalog.get_lecture(material.course_slug, material.lecture_slug)
        if not lecture:
            raise FocusNotFoundError
        item = RecallItem(uuid4(), focus, lecture.title, explanation_id, now, day, day)
        return await self._repo.keep(item, replaces)

    async def active(self) -> list[RecallItem]:
        return await self._repo.active()

    async def remove(self, item_id: UUID) -> None:
        await self._repo.remove(item_id)
