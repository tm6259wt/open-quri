"""質問の対象と、AI に見せる教材の文字と画像。"""

from dataclasses import dataclass
from typing import Literal, assert_never

from .message_focus import MaterialPage, MaterialPassage, MaterialRegion, MessageFocus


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


@dataclass(frozen=True)
class PageView:
    page: MaterialPage
    material_title: str
    pages: tuple[PageText]
    picture: PagePicture | None = None


type FocusView = PassageView | RegionView | PageView


def focus_of(view: FocusView) -> MessageFocus:
    match view:
        case RegionView():
            return view.region
        case PassageView():
            return view.passage
        case PageView():
            return view.page
        case _:
            assert_never(view)
