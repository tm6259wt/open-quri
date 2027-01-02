"""会話と残した所で同じ形式の JSON を使う。"""

from dataclasses import asdict
from typing import assert_never

from py_models import MessageFocus
from quri_chat_core.domain.value_objects.message_focus import (
    MaterialPage,
    MaterialPassage,
    MaterialRegion,
    PageBox,
)
from quri_chat_core.domain.value_objects.message_focus import MessageFocus as DomainMessageFocus


def focus_to_contract(focus: DomainMessageFocus) -> MessageFocus:
    match focus:
        case MaterialRegion():
            kind = "material_region"
        case MaterialPage():
            kind = "material_page"
        case MaterialPassage():
            kind = "material_passage"
        case _:
            assert_never(focus)
    return MessageFocus.model_validate({"type": kind, **asdict(focus)})


def focus_from_contract(focus: MessageFocus) -> DomainMessageFocus:
    value = focus.root
    if value.type == "material_passage":
        return MaterialPassage(value.material_id, value.page_number, value.text)
    if value.type == "material_region":
        return MaterialRegion(
            value.material_id, value.page_number, PageBox(**value.box.model_dump())
        )
    return MaterialPage(value.material_id, value.page_number)
