"""結果の表のテスト。期待する数は、手で計算した物"""

from judging import ExplanationVerdict, Judged, ValueVerdict
from records import Answer, Call, Heard, Kind, Side
from report import reasons_table, results_table


def _call(read: int, written: int, *, reading: float = 1.0, writing: float = 2.0) -> Call:
    return Call(200, True, read, written, reading, writing, read, (), written, 0, 0)


def _answer(
    side: Side, kind: Kind, name: str, seconds: float, *calls: Call, **heard: float
) -> Answer:
    return Answer("lru", side, kind, name, Heard("返事", seconds, **heard), calls)


ANSWERS = [
    _answer("before", "passage", "p1", 40.0, _call(900, 90), _call(100, 10), searches=2),
    _answer("before", "passage", "p2", 50.0, _call(3000, 300), searches=3),
    _answer("before", "value", "v1", 60.0, _call(10, 1)),
    _answer("after", "passage", "p1", 10.0, _call(500, 50), first_seconds=8.0, body_seconds=9.0),
    _answer("after", "passage", "p2", 20.0, _call(700, 70), first_seconds=8.5, body_seconds=9.5),
    _answer("after", "quiz", "p1", 30.0, _call(2000, 20), _call(2500, 30)),
    _answer("after", "value", "v1", 5.0, _call(10, 1)),
]


def _verdict(side: Side, name: str, must: tuple[bool, ...], wrong: str, easy: int) -> Judged:
    return Judged("lru", side, name, ExplanationVerdict(must, False, wrong, easy))


SOL = [
    _verdict("before", "p1", (True, False), "違う", 1),
    _verdict("before", "p2", (False,), "違う", 2),
    _verdict("after", "p1", (True, True), "", 3),
    _verdict("after", "p2", (True,), "違う", 3),
    Judged("lru", "before", "v1", ValueVerdict(False)),
    Judged("lru", "after", "v1", ValueVerdict(True)),
]
NEON = [
    _verdict("before", "p1", (True, True), "違う", 1),
    _verdict("before", "p2", (False,), "", 3),
    _verdict("after", "p1", (True, True), "", 3),
    _verdict("after", "p2", (False,), "", 2),
    Judged("lru", "before", "v1", ValueVerdict(True)),
    Judged("lru", "after", "v1", ValueVerdict(True)),
]


class TestResultsTable:
    def test_判定は頼んだ順に並べ時間と量は中央値で出す(self) -> None:
        table = results_table({"before": "aaa", "after": "bbb"}, ANSWERS, [SOL, NEON])

        assert table.splitlines() == [
            "| | 改善前 | 改善後 |",
            "|---|---|---|",
            "| 測った commit | `aaa` | `bbb` |",
            "| 図や表の中の値が合っていた（1 問） | 0、1 | 1、1 |",
            "| 要点が入っていた（3 個） | 1、2 | 3、2 |",
            "| 間違いのある説明（2 件。少ないほどよい） | 2、1 | 1、0 |",
            "| この説明だけで続きを読めそう（2 件） | 0、1 | 2、1 |",
            "| 文の説明が終わるまで（2 件） | 45.0 秒 | 15.0 秒 |",
            "| 同じ、95 パーセンタイル | 49.5 秒 | 19.5 秒 |",
            "| 最初の字が出るまで（前置きも数える） | — | 8.2 秒 |",
            "| 説明の本文が始まるまで（前置きは数えない） | — | 9.2 秒 |",
            "| 図や表の値を聞いて、答えが終わるまで（1 問） | 60.0 秒 | 5.0 秒 |",
            "| 説明 1 回で AI が読む量（2 件） | 2,000 トークン | 600 トークン |",
            "| 説明 1 回で AI が書く量（2 件） | 200 トークン | 60 トークン |",
            "| 説明の後の問いも作るときに AI が読む量（1 件） "
            "| 1,000 トークン（問いはなく、説明だけ） | 5,000 トークン |",
        ]

    def test_量が分からない呼び出しがあれば合計を出さない(self) -> None:
        unknown = Call(200, True, None, None, None, None, 1, (), 1, 0, 0)
        quiz = _answer("after", "quiz", "p1", 30.0, _call(2000, 20), unknown)
        known = [answer for answer in ANSWERS if answer.kind != "quiz"]

        table = results_table({"before": "aaa", "after": "bbb"}, [*known, quiz], [])

        assert table.splitlines()[-1].endswith("| 1,000 トークン（問いはなく、説明だけ） | — |")

    def test_判定がまだなら時間と量だけを出す(self) -> None:
        table = results_table({"before": "aaa", "after": "bbb"}, ANSWERS, [])

        assert "要点" not in table
        assert "文の説明が終わるまで（2 件）" in table


class TestReasonsTable:
    def test_時間の内訳と失敗と判定が一致した間違いを出す(self) -> None:
        failed = Call(502, False, None, None, None, None, 0, (), 0, 0, 0)
        silent = Answer("lru", "after", "passage", "p3", Heard("", 0.1, error="失敗"), (failed,))

        table = reasons_table([*ANSWERS, silent], [SOL, NEON])

        assert table.splitlines()[2:] == [
            "| 文の説明が終わるまでの平均 | 45.0 秒 | 15.0 秒 |",
            "| そのうち、AI が読む時間の平均 | 1.5 秒 | 1.0 秒 |",
            "| そのうち、AI が書く時間の平均 | 3.0 秒 | 2.0 秒 |",
            "| 1 つの説明で AI を呼んだ回数 | 1〜2 | 1 |",
            "| 1 つの説明で検索した回数 | 2〜3 | 0 |",
            "| 問いが出た数 | 0 / 0 | 1 / 1 |",
            "| 判定者の全員が、間違いがあると言った説明 | 1 | 0 |",
            "| 返事が出なかった質問 | 0 | 1 |",
            "| 失敗した AI の呼び出し | 0 / 4 | 1 / 6 |",
        ]
