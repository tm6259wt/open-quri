"""測った結果を表にする"""

import statistics
from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence

from judging import ExplanationVerdict, Judged, ValueVerdict
from records import Answer, Kind, Side, answered

_SECONDS = "{:.1f} 秒"
_TOKENS = "{:,.0f} トークン"


def results_table(
    commits: Mapping[Side, str], answers: Sequence[Answer], judges: Sequence[Sequence[Judged]]
) -> str:
    """docs/evaluation.md の表と同じ並び。判定は judges の順に並べ、時間と量は中央値にする"""
    passages, values, quizzes = (_count(answers, k) for k in ("passage", "value", "quiz"))

    def column(side: Side) -> dict[str, str]:
        explained = answered(answers, side, "passage")
        times = [answer.heard for answer in explained]
        rows = {"測った commit": f"`{commits[side]}`"}
        if judges:
            points = _by_judge(judges[:1], side, ExplanationVerdict, lambda v: len(v.must))
            rows |= {
                f"図や表の中の値が合っていた（{values} 問）": _by_judge(
                    judges, side, ValueVerdict, lambda v: v.correct
                ),
                f"要点が入っていた（{points} 個）": _by_judge(
                    judges, side, ExplanationVerdict, lambda v: sum(v.must)
                ),
                f"間違いのある説明（{passages} 件。少ないほどよい）": _by_judge(
                    judges, side, ExplanationVerdict, lambda v: v.wrong != ""
                ),
                f"この説明だけで続きを読めそう（{passages} 件）": _by_judge(
                    judges, side, ExplanationVerdict, lambda v: v.easy == 3
                ),
            }
        rows |= {
            f"文の説明が終わるまで（{passages} 件）": _median(
                (heard.seconds for heard in times), _SECONDS
            ),
            "同じ、95 パーセンタイル": _cell(_p95, (heard.seconds for heard in times), _SECONDS),
            "最初の字が出るまで（前置きも数える）": _median(
                (heard.first_seconds for heard in times), _SECONDS
            ),
            "説明の本文が始まるまで（前置きは数えない）": _median(
                (heard.body_seconds for heard in times), _SECONDS
            ),
            f"図や表の値を聞いて、答えが終わるまで（{values} 問）": _median(
                (answer.heard.seconds for answer in answered(answers, side, "value")), _SECONDS
            ),
            f"説明 1 回で AI が読む量（{passages} 件）": _median(map(_read, explained), _TOKENS),
            f"説明 1 回で AI が書く量（{passages} 件）": _median(
                (_total(call.output_tokens for call in answer.calls) for answer in explained),
                _TOKENS,
            ),
        }
        if quizzes:
            rows[f"説明の後の問いも作るときに AI が読む量（{quizzes} 件）"] = _read_with_quiz(
                answers, side
            )
        return rows

    return _table(column("before"), column("after"))


def reasons_table(answers: Sequence[Answer], judges: Sequence[Sequence[Judged]]) -> str:
    """どうしてその時間と量になったかと、測り損ないがないかを見る表"""

    def column(side: Side) -> dict[str, str]:
        explained = answered(answers, side, "passage")
        quizzed = answered(answers, side, "quiz")
        errors = [a.heard.error for a in answers if a.side == side]
        calls = [call for a in answers if a.side == side for call in a.calls]
        wrong = [
            {(j.questions, j.name) for j in judge if j.side == side and _is_wrong(j.verdict)}
            for judge in judges
        ]
        reading = (_total(call.reading_seconds for call in a.calls) for a in explained)
        writing = (_total(call.writing_seconds for call in a.calls) for a in explained)
        return {
            "文の説明が終わるまでの平均": _mean((a.heard.seconds for a in explained), _SECONDS),
            "そのうち、AI が読む時間の平均": _mean(reading, _SECONDS),
            "そのうち、AI が書く時間の平均": _mean(writing, _SECONDS),
            "1 つの説明で AI を呼んだ回数": _spread(len(a.calls) for a in explained),
            "1 つの説明で検索した回数": _spread(a.heard.searches for a in explained),
            "問いが出た数": f"{sum(a.heard.reply != '' for a in quizzed)} / {len(quizzed)}",
            "判定者の全員が、間違いがあると言った説明": (
                str(len(set.intersection(*wrong))) if wrong else "—"
            ),
            "返事が出なかった質問": str(sum(error is not None for error in errors)),
            "失敗した AI の呼び出し": f"{sum(call.failed for call in calls)} / {len(calls)}",
        }

    return _table(column("before"), column("after"))


def _read(answer: Answer) -> float | None:
    """1 つの質問で AI を何回呼んでも、全部足す"""
    return _total(call.input_tokens for call in answer.calls)


def _read_with_quiz(answers: Sequence[Answer], side: Side) -> str:
    """問いを作らせた文だけで、説明と問いを足す。問いを作れない版は、同じ文の説明だけになる"""
    names = {(a.questions, a.name) for a in answers if a.kind == "quiz"}
    quizzed = answered(answers, side, "quiz")
    read: defaultdict[tuple[str, str], list[float | None]] = defaultdict(list)
    for answer in [*answered(answers, side, "passage"), *quizzed]:
        if (answer.questions, answer.name) in names:
            read[answer.questions, answer.name].append(_read(answer))
    note = "" if quizzed else "（問いはなく、説明だけ）"
    return _median(map(_total, read.values()), _TOKENS) + note


def _count(answers: Sequence[Answer], kind: Kind) -> int:
    return len({(a.questions, a.name) for a in answers if a.kind == kind})


def _by_judge[V](
    judges: Sequence[Sequence[Judged]], side: Side, kind: type[V], count: Callable[[V], int]
) -> str:
    return "、".join(
        str(sum(count(j.verdict) for j in judge if j.side == side and isinstance(j.verdict, kind)))
        for judge in judges
    )


def _is_wrong(verdict: ExplanationVerdict | ValueVerdict) -> bool:
    return isinstance(verdict, ExplanationVerdict) and verdict.wrong != ""


def _total(amounts: Iterable[float | None]) -> float | None:
    """1 つでも分からない量があれば、合計も分からないことにする"""
    found = list(amounts)
    return None if None in found else sum(amount for amount in found if amount is not None)


def _p95(amounts: Sequence[float]) -> float:
    return statistics.quantiles(amounts, n=20, method="inclusive")[-1]


def _cell(
    summary: Callable[[Sequence[float]], float], amounts: Iterable[float | None], unit: str
) -> str:
    found = [amount for amount in amounts if amount is not None]
    return unit.format(summary(found)) if found else "—"


def _median(amounts: Iterable[float | None], unit: str) -> str:
    return _cell(statistics.median, amounts, unit)


def _mean(amounts: Iterable[float | None], unit: str) -> str:
    return _cell(statistics.fmean, amounts, unit)


def _spread(counts: Iterable[int]) -> str:
    found = sorted(set(counts))
    return "〜".join(map(str, dict.fromkeys([found[0], found[-1]]))) if found else "—"


def _table(before: Mapping[str, str], after: Mapping[str, str]) -> str:
    lines = [f"| {label} | {before[label]} | {after[label]} |" for label in before]
    return "\n".join(["| | 改善前 | 改善後 |", "|---|---|---|", *lines])
