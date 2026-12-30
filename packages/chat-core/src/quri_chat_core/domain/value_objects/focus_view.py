"""選んだ文または囲んだ所とその前後のページ。"""

from dataclasses import dataclass
from typing import Literal

from .message_focus import MaterialPassage, MaterialRegion, MessageFocus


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


@dataclass(frozen=True)
class RegionView:
    """囲んだ所は、ページ全体と拡大した画像の両方がないと説明できない。"""

    region: MaterialRegion
    material_title: str
    pages: tuple[PageText, ...]
    picture: PagePicture
    enlargement: PagePicture


type FocusView = PassageView | RegionView


def focus_of(view: FocusView) -> MessageFocus:
    return view.region if isinstance(view, RegionView) else view.passage
