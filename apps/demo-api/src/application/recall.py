"""思い出したい所を、学ぶ人の一日に一つ残す。"""

from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from typing import Literal, Protocol
from uuid import UUID, uuid4

from quri_chat_core.domain.value_objects.message_focus import MaterialPassage, MessageFocus
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.recall_question import RecallQuestion

from src.application.catalog import CatalogService
from src.application.focus_reader import FocusNotFoundError, FocusReader
from src.application.recall_day import recall_day


@dataclass(frozen=True)
class Writing:
    back_to: UUID | None = None


type Reason = Literal["failed", "nothing_to_ask"]


@dataclass(frozen=True)
class Unwritten:
    reason: Reason
    seen: bool = False


@dataclass(frozen=True)
class Scheduled:
    question: RecallQuestion
    due_on: date
    seen: bool = False
    new_question: Reason | None = None


@dataclass(frozen=True)
class RecallItem:
    id: UUID
    focus: MessageFocus
    title: str
    explanation_id: MessageId | None
    created_at: datetime
    counted_on: date
    kept_on: date
    state: Writing | Unwritten | Scheduled = Writing()
    asked: int = 1
    talked_until: datetime | None = None
    ended: Literal["removed", "replaced"] | None = None

    def rewrite(self, day: date) -> "RecallItem":
        if self.ended or not isinstance(self.state, Unwritten):
            raise RecallConflictError
        return replace(self, kept_on=day, asked=self.asked + 1, state=Writing())


class RecallConflictError(Exception):
    """いまの状態では操作できない。"""


@dataclass(frozen=True)
class Change:
    """一度に書き戻す記録を決める。元の問いに戻すときは、今の記録を先に外す。"""

    item: RecallItem
    active: list[RecallItem]
    previous: RecallItem | None

    def _occupying(self, item: RecallItem) -> list[RecallItem]:
        return [
            current
            for current in self.active
            if current.id != self.item.id
            and (current.counted_on == item.counted_on or current.focus == item.focus)
        ]

    def _bring_back(self, reason: Reason | None) -> RecallItem | None:
        old = self.previous
        if old and isinstance(old.state, Scheduled) and not self._occupying(old):
            return replace(
                old, ended=None, state=replace(old.state, seen=False, new_question=reason)
            )
        return None

    def remove(self) -> tuple[RecallItem, ...]:
        if self.item.ended:
            return ()
        removed = replace(self.item, ended="removed")
        if previous := self._bring_back(None):
            return removed, previous
        return (removed,)

    def restore(self) -> tuple[RecallItem, ...]:
        """消す前のまま戻す。問いを作れなかった所がその日か同じ所にあれば、代わりに外す。"""
        others = self._occupying(self.item)
        if (
            self.item.ended != "removed"
            or not isinstance(self.item.state, Scheduled)
            or not all(isinstance(other.state, Unwritten) for other in others)
        ):
            raise RecallConflictError
        return (
            *(replace(other, ended="replaced") for other in others),
            replace(self.item, ended=None),
        )

    def see(self) -> tuple[RecallItem, ...]:
        state = self.item.state
        if self.item.ended or isinstance(state, Writing):
            raise RecallConflictError
        return (replace(self.item, state=replace(state, seen=True)),)

    def rewrite(self, day: date) -> tuple[RecallItem, ...]:
        return (self.item.rewrite(day),)

    def finish(
        self, asked: int, result: RecallQuestion | Reason, talked_until: datetime | None
    ) -> tuple[RecallItem, ...]:
        if self.item.ended or not isinstance(self.item.state, Writing) or self.item.asked != asked:
            return ()
        if isinstance(result, str):
            if previous := self._bring_back(result):
                return replace(self.item, ended="replaced"), previous
            return (replace(self.item, state=Unwritten(result), talked_until=talked_until),)
        ready = Scheduled(result, self.item.kept_on + timedelta(days=2))
        return (replace(self.item, state=ready, talked_until=talked_until),)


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
            if isinstance(item.state, Unwritten):
                return replace(item.rewrite(new.kept_on), explanation_id=new.explanation_id)
            return item
    for item in active:
        if item.counted_on == new.counted_on:
            if isinstance(item.state, Unwritten):
                return Add(new, item.id)
            if replaces != item.id:
                raise DayTakenError(item)
            previous = item.id if isinstance(item.state, Scheduled) else item.state.back_to
            return Add(replace(new, state=Writing(previous)), item.id)
    return Add(new, None)


class RecallItemNotFoundError(Exception):
    """指定された記録がない。"""


type Transition = Callable[[Change], tuple[RecallItem, ...]]


class RecallRepository(Protocol):
    async def keep(self, new: RecallItem, replaces: UUID | None) -> Add | RecallItem: ...
    async def active(self) -> list[RecallItem]: ...
    async def change(self, item_id: UUID, transition: Transition) -> tuple[RecallItem, ...]: ...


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
        notify: Callable[[Add | RecallItem], None],
    ):
        self._repo = repo
        self._source = source
        self._reader = reader
        self._catalog = catalog
        self._clock = clock
        self._notify = notify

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
        result = await self._repo.keep(item, replaces)
        self._notify(result)
        return result

    async def active(self) -> list[RecallItem]:
        return await self._repo.active()

    async def remove(self, item_id: UUID) -> None:
        changes = await self._repo.change(item_id, Change.remove)
        if changes:
            self._notify(changes[0])

    async def restore(self, item_id: UUID) -> RecallItem:
        *_, item = await self._repo.change(item_id, Change.restore)
        return item

    async def seen(self, item_id: UUID) -> None:
        await self._repo.change(item_id, Change.see)

    async def rewrite(self, item_id: UUID, utc_offset_minutes: int) -> RecallItem:
        day = recall_day(self._clock(), utc_offset_minutes)
        [item] = await self._repo.change(item_id, lambda change: change.rewrite(day))
        self._notify(item)
        return item
