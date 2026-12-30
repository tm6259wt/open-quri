"""選んだ文とその前後のページ。"""

from dataclasses import dataclass
from typing import Literal

from .message_focus import MaterialPassage


@dataclass(frozen=True)
class PageText:
    page_number: int
    text: str


@dataclass(frozen=True)
class PagePicture:
    data: bytes
    media_type: Literal["image/png"]
    width: int
    height: int


@dataclass(frozen=True)
class PassageView:
    """AI に渡す、学習者が見ている所。"""

    passage: MaterialPassage
    material_title: str
    pages: tuple[PageText, ...]
    picture: PagePicture | None = None
