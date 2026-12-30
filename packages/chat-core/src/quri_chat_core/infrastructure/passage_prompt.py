"""学習者が見ている所（選んだ文、ページの文字、ページの画像）を、AI に渡すメッセージにする。

説明するときと、説明のあとに問いを作るときで、同じ形を使う。
"""

from pydantic_ai.messages import BinaryContent

from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.passage_view import PassageView


def selected_passage(focus: MaterialPassage) -> str:
    return f"Page: {focus.page_number}\nPassage: 「{focus.text}」"


def passage_prompt(view: PassageView, message: str) -> str | list[str | BinaryContent]:
    pages = "\n".join(f"--- p.{page.page_number} ---\n{page.text}" for page in view.pages)
    context = (
        f"[What the student is looking at]\nMaterial: {view.material_title}\n"
        f"{selected_passage(view.passage)}\n\nTexts of the pages:\n{pages}"
    )
    student = f"[Student]\n{message}"
    if picture := view.picture:
        return [context, BinaryContent(data=picture.data, media_type=picture.media_type), student]
    return f"{context}\n\n{student}"
