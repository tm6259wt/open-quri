"""学習者が見ている所（ページの文字、ページの画像）を、AI に渡すメッセージにする。

説明するときと、説明のあとに問いを作るときで、同じ形を使う。
"""

from typing import assert_never

from pydantic_ai.messages import BinaryContent

from quri_chat_core.domain.value_objects.focus_view import FocusView, RegionView, focus_of
from quri_chat_core.domain.value_objects.message_focus import (
    MaterialPage,
    MaterialPassage,
    MaterialRegion,
    MessageFocus,
)


def describe_focus(focus: MessageFocus) -> str:
    if isinstance(focus, MaterialRegion):
        return f"Page: {focus.page_number}\nThe student circled a part of this page."
    if isinstance(focus, MaterialPage):
        return f"Page: {focus.page_number}\nThe student asks about this page."
    if isinstance(focus, MaterialPassage):
        return f"Page: {focus.page_number}\nPassage: 「{focus.text}」"
    assert_never(focus)


def focus_prompt(view: FocusView, message: str) -> str | list[str | BinaryContent]:
    pages = "\n".join(f"--- p.{page.page_number} ---\n{page.text}" for page in view.pages)
    context = (
        f"[What the student is looking at]\nMaterial: {view.material_title}\n"
        f"{describe_focus(focus_of(view))}\n\nTexts of the pages:\n{pages}"
    )
    student = f"[Student]\n{message}"
    if isinstance(view, RegionView):
        return [
            context,
            BinaryContent(data=view.picture.data, media_type=view.picture.media_type),
            BinaryContent(data=view.enlargement.data, media_type=view.enlargement.media_type),
            student,
        ]
    if picture := view.picture:
        return [context, BinaryContent(data=picture.data, media_type=picture.media_type), student]
    return f"{context}\n\n{student}"
