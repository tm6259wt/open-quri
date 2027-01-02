import random
from dataclasses import replace
from datetime import date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.recall_question import RecallQuestion

from src.application.recall import (
    Add,
    Change,
    DayTakenError,
    RecallConflictError,
    RecallItem,
    Scheduled,
    Unwritten,
    Writing,
    decide_keep,
)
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


def test_再起動で作成が遅れても残した日の二日後に出す() -> None:
    item = _item("甲")
    question = RecallQuestion("なぜ", "理由")
    [ready] = Change(item, [], None).finish(1, question, None)
    assert ready.state == Scheduled(question, date(2027, 1, 4))


@pytest.mark.parametrize("by_place", [True, False])
def test_五日後に頼み直すと新しい頼みだけが有効になる(by_place: bool) -> None:
    item = _item("甲")
    [failed] = Change(item, [], None).finish(1, "failed", None)
    day = date(2027, 1, 7)
    if by_place:
        again = decide_keep([failed], replace(item, id=uuid4(), kept_on=day, counted_on=day), None)
    else:
        [again] = Change(failed, [], None).rewrite(day)
    assert again == replace(item, kept_on=day, asked=2)
    waiting = Change(again, [], None)
    question = RecallQuestion("なぜ", "理由")
    for stale in ("failed", question):
        assert waiting.finish(1, stale, None) == ()
    [ready] = waiting.finish(2, question, None)
    assert ready.state == Scheduled(question, date(2027, 1, 9))
    assert Change(ready, [], None).finish(2, "failed", None) == ()


@pytest.mark.parametrize("reason", ["failed", "nothing_to_ask", None])
def test_続けて入れ替えて作れないか消すと最初の問いが戻る(reason: str | None) -> None:
    question = RecallQuestion("なぜ", "理由", "手がかり")
    old = replace(_item("甲"), state=Scheduled(question, date(2027, 1, 4), seen=True))
    second = decide_keep([old], _item("乙"), old.id).item
    last = decide_keep([second], _item("丙"), second.id).item
    assert last.state == Writing(old.id)
    previous = replace(old, ended="replaced")
    change = Change(last, [last], previous)
    ended, restored = change.remove() if reason is None else change.finish(1, reason, None)
    assert ended.ended == ("removed" if reason is None else "replaced")
    assert restored == replace(
        old, state=Scheduled(question, date(2027, 1, 4), new_question=reason)
    )
    assert Change(ended, [restored], previous).finish(1, question, None) == ()


def test_前の所がほかの日に埋まれば戻さず作れなかった所を入れ替えられる() -> None:
    old = replace(_item("甲"), state=Scheduled(RecallQuestion("なぜ", "理由"), date(2027, 1, 4)))
    new = decide_keep([old], _item("乙"), old.id).item
    taken = replace(old, id=uuid4(), counted_on=date(2027, 1, 3))
    change = Change(new, [new, taken], replace(old, ended="replaced"))
    [failed] = change.finish(1, "failed", None)
    assert failed.state == Unwritten("failed")
    third = _item("丙")
    assert decide_keep([failed, taken], third, None) == Add(third, failed.id)
    assert change.remove() == (replace(new, ended="removed"),)


def test_操作を混ぜても一日一つ同じ所に一つで古い返事は入らない() -> None:
    rng = random.Random(415)
    places = [_item(str(n)).focus for n in range(10)]
    records: dict[UUID, RecallItem] = {}
    active: dict[UUID, RecallItem] = {}
    removed: list[RecallItem] = []
    question = RecallQuestion("問い", "答え")
    today = date(2027, 1, 1)
    for _ in range(4000):
        before = {x.counted_on: x for x in active.values() if isinstance(x.state, Scheduled)}
        operation = rng.choice(["keep", "keep", "finish", "finish", "rewrite", "remove", "restore"])
        if rng.random() < 0.1:
            today += timedelta(days=1)
        current = list(active.values())
        try:
            if not current or operation == "keep":
                new = replace(
                    _item("文"), focus=rng.choice(places), counted_on=today, kept_on=today
                )
                same = next((x.id for x in current if x.counted_on == today), None)
                addition = decide_keep(current, new, same)
                if isinstance(addition, Add):
                    if addition.replaces:
                        old = active.pop(addition.replaces)
                        records[old.id] = replace(old, ended="replaced")
                    changed = (addition.item,)
                else:
                    changed = (addition,)
            else:
                item = rng.choice(removed if operation == "restore" and removed else current)
                previous = (
                    records.get(item.state.back_to) if isinstance(item.state, Writing) else None
                )
                change = Change(records[item.id], current, previous)
                match operation:
                    case "rewrite":
                        changed = change.rewrite(today)
                    case "restore":
                        changed = change.restore()
                    case "remove":
                        changed = change.remove()
                        removed.append(changed[0])
                    case _:
                        changed = change.finish(
                            item.asked, rng.choice([question, "failed", "nothing_to_ask"]), None
                        )
        except RecallConflictError:
            changed = ()
        for x in changed:
            records[x.id] = x
            if x.ended:
                active.pop(x.id)
            else:
                active[x.id] = x
        by_day = {x.counted_on: x for x in active.values()}
        assert len(active) == len(by_day) == len({x.focus for x in active.values()})
        for day, old in before.items():
            if records[old.id].ended != "removed":
                now = by_day[day]
                assert now.id == old.id or now.state == Writing(old.id)
        late = rng.choice(list(active.values()) or removed)
        stale = Change(late, list(active.values()), None)
        assert stale.finish(late.asked - 1, question, None) == ()
        assert stale.finish(late.asked - 1, "failed", None) == ()
