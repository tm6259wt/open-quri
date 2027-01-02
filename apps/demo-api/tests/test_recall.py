from dataclasses import replace
from datetime import date, datetime
from uuid import UUID, uuid4

import pytest
from quri_chat_core.domain.value_objects.message_focus import MaterialPassage

from src.application.recall import Add, DayTakenError, RecallItem, decide_keep
from src.application.recall_day import recall_day


@pytest.mark.parametrize(
    ("moment", "offset", "expected"),
    [
        ("2027-01-01T18:59Z", 540, "2027-01-01"),
        ("2027-01-01T19:01Z", 540, "2027-01-02"),
        ("2027-01-01T15:59Z", -720, "2026-12-31"),
        ("2027-01-01T14:00Z", 840, "2027-01-02"),
    ],
)
def test_学ぶ人の朝四時に日が変わる(moment: str, offset: int, expected: str) -> None:
    assert recall_day(datetime.fromisoformat(moment), offset) == date.fromisoformat(expected)


def _item(text: str) -> RecallItem:
    now = datetime.fromisoformat("2027-01-02T12:00Z")
    return RecallItem(
        uuid4(), MaterialPassage(uuid4(), 1, text), "書名", None, now, now.date(), now.date()
    )


def test_その日にまだなければ消えた物を指定しても残せる() -> None:
    new = _item("文")
    assert decide_keep([], new, uuid4()) == Add(new, None)


def test_同じ所は別の日の入れ替えより優先する() -> None:
    old = _item("文")
    today = _item("別")
    old = replace(old, counted_on=date(2027, 1, 1))
    assert decide_keep([today, old], replace(today, focus=old.focus), today.id) == old


@pytest.mark.parametrize("replaces", [None, uuid4()])
def test_同じ日の一つを見ていなければ今の一つを知らせる(replaces: UUID | None) -> None:
    current = _item("前")
    with pytest.raises(DayTakenError) as error:
        decide_keep([current], _item("次"), replaces)
    assert error.value.current == current


def test_見ていた物なら入れ替える() -> None:
    current, new = _item("前"), _item("次")
    assert decide_keep([current], new, current.id) == Add(new, current.id)
