"""学習者の質問が教材のどこについてのものかを表す。"""

from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True)
class MaterialPassage:
    """学習者が教材で選んだ文。"""

    material_id: UUID
    page_number: int
    text: str


type MessageFocus = MaterialPassage
