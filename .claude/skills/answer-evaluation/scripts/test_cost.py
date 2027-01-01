"""費用の試算のテスト。期待する数は、手で計算した物"""

from pathlib import Path

import pytest
from cost import Cache, Model, Patches, PerImage, Prices, Usage, cost_tables, dollars
from records import Answer, Call, Heard, Kind, Side

PRICES = Path(__file__).parents[1] / "prices.json"
MODEL = Model("m", 1.0, 10.0, Patches(32, 1.2), Cache(read=0.1, write=1.25, from_tokens=1024))


def _call(
    text: int,
    written: int,
    *,
    images: tuple[tuple[int, int], ...] = (),
    repeated_text: int = 0,
    repeated_images: int = 0,
) -> Call:
    return Call(200, True, 1, 1, None, None, text, images, written, repeated_text, repeated_images)


class TestDollars:
    def test_入力と出力を100万トークンあたりの単価で足す(self) -> None:
        assert dollars(MODEL, _call(900, 100), reuse=False) == pytest.approx(0.0019)

    def test_OpenAIの絵は32画素の四角の数から数える(self) -> None:
        # 1280×720 は 40×23 枚で、1.2 倍して 1104
        call = _call(0, 0, images=((1280, 720),))

        assert dollars(MODEL, call, reuse=False) == pytest.approx(1104 / 1e6)

    def test_Geminiの絵は1枚ごとに同じ数で数える(self) -> None:
        model = Model("g", 1.0, 10.0, PerImage(1120), None)

        call = _call(80, 0, images=((1280, 720), (64, 32)))

        assert dollars(model, call, reuse=False) == pytest.approx(2320 / 1e6)

    def test_使い回しを入れると読み直しは安く新しい分は書き込みの単価になる(self) -> None:
        call = _call(2000, 100, images=((1280, 720),), repeated_text=1500, repeated_images=1)

        # 読み直し 1500 + 1104、新しい分 500
        expected = (2604 * 0.1 + 500 * 1.25 + 100 * 10) / 1e6
        assert dollars(MODEL, call, reuse=True) == pytest.approx(expected)

    def test_短い頼みは使い回しの対象にならない(self) -> None:
        call = _call(1000, 0, repeated_text=900)

        assert dollars(MODEL, call, reuse=True) == dollars(MODEL, call, reuse=False)


def _answer(side: Side, kind: Kind, name: str, *calls: Call) -> Answer:
    return Answer("lru", side, kind, name, Heard("返事", 1.0), calls)


class TestCostTables:
    def test_平均の費用と年の人数から1か月の費用を出す(self) -> None:
        answers = [
            _answer("before", "passage", "p1", _call(4000, 0), _call(6000, 0)),
            _answer("before", "passage", "p2", _call(20000, 0)),
            _answer("after", "passage", "p1", _call(5000, 0)),
            _answer("after", "passage", "p2", _call(5000, 0)),
            _answer("after", "quiz", "p1", _call(25000, 0)),
            _answer("before", "value", "v1", _call(8000, 0)),
            _answer("after", "value", "v1", _call(2000, 0)),
        ]
        model = Model("m", 1.0, 10.0, PerImage(0), None)
        usage = Usage(people=120000, questions_per_person={"1 人が年 10 回": 10.0})
        prices = Prices("2027-01-01", 100.0, (model,), usage)

        table = cost_tables(prices, answers)

        assert "| 文の説明 | 1.50 円 | 0.50 円 |" in table
        assert "| 文の説明と、その後の問い | — | 3.00 円 |" in table
        assert "| 図や表の値 | 0.80 円 | 0.20 円 |" in table
        # 12 万人 × 年 10 回 ÷ 12 か月 = 月 10 万回
        assert "| 1 人が年 10 回 | 15 万円 | 5.0 万円 | 30 万円 |" in table

    def test_使い回しが入ったときの費用をカッコで並べる(self) -> None:
        call = _call(10000, 0, repeated_text=10000)
        usage = Usage(people=12, questions_per_person={})
        prices = Prices("2027-01-01", 100.0, (MODEL,), usage)

        table = cost_tables(
            prices, [_answer(side, "passage", "p1", call) for side in ("before", "after")]
        )

        assert "| 文の説明 | 1.00 円（0.10 円） | 1.00 円（0.10 円） |" in table


class TestPrices:
    def test_置いてある単価の表を読める(self) -> None:
        prices = Prices.from_file(PRICES)

        assert {type(model.image) for model in prices.models} == {Patches, PerImage}
        assert prices.usage.questions_per_person
