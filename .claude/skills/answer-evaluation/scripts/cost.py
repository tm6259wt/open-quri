"""測った量と単価の表から、OpenAI や Gemini の API を使ったときの費用を見積もる

どのモデルの文の量も、OpenAI の数え方で数えた物を使う。サーバーや索引作りの費用は入らない。
"""

import json
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from math import ceil
from pathlib import Path
from typing import Any

from records import Answer, Call, Kind, Side, answered


@dataclass(frozen=True)
class Patches:
    """絵を四角に分けて、その数から数える"""

    pixels: int
    tokens_each: float

    def tokens(self, size: tuple[int, int]) -> int:
        width, height = size
        return ceil(ceil(width / self.pixels) * ceil(height / self.pixels) * self.tokens_each)


@dataclass(frozen=True)
class PerImage:
    """絵の大きさによらず、1 枚ごとに同じ数で数える"""

    each: int

    def tokens(self, size: tuple[int, int]) -> int:  # noqa: ARG002
        return self.each


@dataclass(frozen=True)
class Cache:
    """同じ書き出しの使い回し。from_tokens より短い頼みには入らない"""

    read: float
    write: float
    from_tokens: int


@dataclass(frozen=True)
class Model:
    """単価は、100 万トークンあたりのドル"""

    name: str
    input: float
    output: float
    image: Patches | PerImage
    cache: Cache | None


@dataclass(frozen=True)
class Usage:
    people: int
    # 使われ方の名前と、1 人が 1 年に聞く回数
    questions_per_person: Mapping[str, float]


@dataclass(frozen=True)
class Prices:
    checked: str
    yen_per_dollar: float
    models: tuple[Model, ...]
    usage: Usage

    @classmethod
    def from_file(cls, path: Path) -> "Prices":
        data = json.loads(path.read_text(encoding="utf-8"))
        usage = Usage(data["usage"]["people"], data["usage"]["questions_per_person"])
        models = tuple(map(_model, data["models"]))
        return cls(data["checked"], data["yen_per_dollar"]["rate"], models, usage)


def _model(data: dict[str, Any]) -> Model:
    image, cache = data["image"], data["cache"]
    return Model(
        name=data["name"],
        input=data["input"],
        output=data["output"],
        image=PerImage(image["tokens"]) if "tokens" in image else Patches(**image),
        cache=Cache(**cache) if cache else None,
    )


def dollars(model: Model, call: Call, *, reuse: bool) -> float:
    """AI を 1 回呼ぶ費用。reuse は、同じ質問の前の呼び出しと同じ書き出しの使い回しを入れるか"""
    images = [model.image.tokens(size) for size in call.images]
    asked = call.text_tokens + sum(images)
    spent = asked * model.input
    if reuse and model.cache and asked >= model.cache.from_tokens:
        again = call.repeated_text_tokens + sum(images[: call.repeated_images])
        again = again if again >= model.cache.from_tokens else 0
        spent = again * model.cache.read + (asked - again) * model.cache.write
    return (spent + call.reply_tokens * model.output) / 1_000_000


def cost_tables(prices: Prices, answers: Sequence[Answer]) -> str:
    """1 回の質問の費用と、決めた人数が使ったときの 1 か月の費用"""
    note = (
        f"単価は {prices.checked} に調べた物で、1 ドル {prices.yen_per_dollar:g} 円。"
        "AI の API の費用だけの平均。カッコは、同じ書き出しの使い回しが入ったとき。"
        "使い回しでは、初めて送る分の単価が上がるので、1 回しか呼ばない質問は安くならない。"
    )
    return "\n\n".join([note, *(_model_tables(prices, model, answers) for model in prices.models)])


def _model_tables(prices: Prices, model: Model, answers: Sequence[Answer]) -> str:
    def yen(side: Side, kinds: Sequence[Kind], *, reuse: bool = False) -> float | None:
        total = 0.0
        for kind in kinds:
            spent = [
                sum(dollars(model, call, reuse=reuse) for call in answer.calls)
                for answer in answered(answers, side, kind)
            ]
            if not spent:
                return None
            total += statistics.fmean(spent) * prices.yen_per_dollar
        return total

    def once(side: Side, *kinds: Kind) -> str:
        if (plain := yen(side, kinds)) is None:
            return "—"
        reused = yen(side, kinds, reuse=True)
        return f"{plain:.2f} 円" + (f"（{reused:.2f} 円）" if model.cache else "")

    def monthly(per_person: float, side: Side, *kinds: Kind) -> str:
        if (each := yen(side, kinds)) is None:
            return "—"
        ten_thousands = each * per_person * prices.usage.people / 12 / 10_000
        return f"{ten_thousands:.{0 if ten_thousands >= 9.5 else 1}f} 万円"

    return "\n".join(
        [
            f"### {model.name}",
            "",
            "| 1 回の質問 | 改善前 | 改善後 |",
            "|---|---|---|",
            f"| 文の説明 | {once('before', 'passage')} | {once('after', 'passage')} |",
            "| 文の説明と、その後の問い "
            f"| {once('before', 'passage', 'quiz')} | {once('after', 'passage', 'quiz')} |",
            f"| 図や表の値 | {once('before', 'value')} | {once('after', 'value')} |",
            "",
            f"| 年 {prices.usage.people:,} 人が文の説明を聞くときの 1 か月 "
            "| 改善前 | 改善後 | 改善後、問いも作る |",
            "|---|---|---|---|",
            *(
                f"| {name} | {monthly(each, 'before', 'passage')} "
                f"| {monthly(each, 'after', 'passage')} "
                f"| {monthly(each, 'after', 'passage', 'quiz')} |"
                for name, each in prices.usage.questions_per_person.items()
            ),
        ]
    )
