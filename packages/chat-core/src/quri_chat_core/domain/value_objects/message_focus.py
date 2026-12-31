"""学習者の質問が教材のどこについてのものかを表す。"""

from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True)
class MaterialPassage:
    """学習者が教材で選んだ文。"""

    material_id: UUID
    page_number: int
    text: str


@dataclass(frozen=True)
class PageBox:
    """表示したページの左上を原点とし、幅と高さをそれぞれ 1 とする。"""

    left: float
    top: float
    width: float
    height: float

    def __post_init__(self) -> None:
        # 右端や下端の座標を足し戻したときの丸め誤差を許す。
        for start, size in ((self.left, self.width), (self.top, self.height)):
            if not (0 <= start < 1 and 0 < size <= 1 and start + size <= 1 + 1e-15):
                raise ValueError("範囲はページ内に収めてください。")


@dataclass(frozen=True)
class MaterialRegion:
    """学習者が教材で囲んだ所。"""

    material_id: UUID
    page_number: int
    box: PageBox


@dataclass(frozen=True)
class MaterialPage:
    """学習者が質問した教材のページ全体。"""

    material_id: UUID
    page_number: int


type MessageFocus = MaterialPassage | MaterialRegion | MaterialPage
