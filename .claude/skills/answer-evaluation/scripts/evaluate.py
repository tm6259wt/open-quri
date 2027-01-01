"""前の版と後の版の答えを比べ、費用を見積もる。進め方は SKILL.md にある"""

import argparse
import json
import signal
import subprocess
import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from functools import partial
from pathlib import Path

from asking import Version, ask_all
from cost import Prices, cost_tables
from judging import make_sheet, read_verdicts
from questions import Questions
from recorder import recording
from records import Answer, EvaluationError, Side, read_answers
from report import reasons_table, results_table
from versions import commit_of, environment, read_settings, running

from src.config import AgentSettings

_SKILL = Path(__file__).resolve().parents[1]
_DEMO_API = _SKILL.parents[2] / "apps/demo-api"
_CHECK_AI = _SKILL.parent / "web-app-verification/scripts/check_ai.py"
_IDLE_SECONDS = 120


@dataclass(frozen=True)
class Measurement:
    """何を比べたか。置き場所 1 つに 1 つだけ入れる"""

    commits: dict[Side, str]
    model: str
    questions: tuple[Questions, ...]

    @classmethod
    def of(cls, out: Path) -> "Measurement":
        path = out / "measurement.json"
        if not path.exists():
            raise EvaluationError(f"まだ ask をしていない置き場所です: {out}")
        data = json.loads(path.read_text(encoding="utf-8"))
        sets = tuple(map(Questions.from_json, data["questions"]))
        return cls(data["commits"], data["model"], sets)

    def claim(self, out: Path) -> None:
        """初めての置き場所なら書き込み、続きなら同じ測定かを確かめる"""
        out.mkdir(parents=True, exist_ok=True)
        path = out / "measurement.json"
        if path.exists() and Measurement.of(out) != self:
            raise EvaluationError(f"版か AI か質問が違う測定が入っています: {path}")
        path.write_text(json.dumps(asdict(self), ensure_ascii=False, indent=1), encoding="utf-8")


def read_sets(paths: Sequence[Path]) -> tuple[Questions, ...]:
    sets = tuple(map(Questions.from_file, paths))
    names = [questions.name for questions in sets]
    if len(set(names)) != len(names):
        raise EvaluationError(f"質問セットのファイル名が重なっています: {'、'.join(names)}")
    return sets


def prepare(sets: Sequence[Questions], settings: AgentSettings, wait: Callable[[], None]) -> None:
    """AI が答えるかを確かめ、足りない索引を作る。どちらも AI を使うので、その前に待つ"""

    def run(*command: str | Path) -> None:
        wait()
        if subprocess.run(
            [sys.executable, *command], cwd=_DEMO_API, env=environment(settings)
        ).returncode:
            raise EvaluationError(f"失敗しました: {Path(command[0]).name}")

    # モデルを読み込ませておくためにも、先に 1 度答えさせる
    run(_CHECK_AI)
    for questions in sets:
        index = Path(questions.index)
        if not index.exists():
            index.parent.mkdir(parents=True, exist_ok=True)
            materials = ("--materials-dir", questions.materials)
            run("scripts/build_index.py", *materials, "--output", index)


def _ask(args: argparse.Namespace) -> None:
    if args.yield_to and not args.yield_to.exists():
        raise EvaluationError(f"--yield-to のファイルがありません: {args.yield_to}")
    settings = read_settings(_DEMO_API)
    if settings.llm_provider != "omlx":
        raise EvaluationError("測れるのは、LLM_PROVIDER が omlx のときだけです")
    checkouts: dict[Side, Path] = {"before": args.before, "after": args.after}
    sets = read_sets(args.questions)
    commits = {side: commit_of(checkout) for side, checkout in checkouts.items()}
    Measurement(commits, settings.answer_agent_model_name, sets).claim(args.out)

    wait = partial(_wait_until_idle, args.yield_to) if args.yield_to else lambda: None
    prepare(sets, settings, wait)
    for questions in sets:
        with recording(settings.require_omlx_base_url()) as recorder:
            through = settings.model_copy(update={"omlx_base_url": recorder.url})
            start = partial(running, questions=questions, settings=through, run=args.out / "run")
            with (
                start("before", checkouts["before"]) as before,
                start("after", checkouts["after"]) as after,
            ):
                versions: dict[Side, Version] = {
                    "before": Version.connect(before, questions),
                    "after": Version.connect(after, questions),
                }
                ask_all(questions, versions, recorder, args.out / "answers.jsonl", wait)
    print("全部聞きました")


def _wait_until_idle(log: Path) -> None:
    """同じ AI を使うほかのアプリが log に書かなくなるまで待つ"""
    while (left := _IDLE_SECONDS - (time.time() - log.stat().st_mtime)) > 0:
        print(f"ほかのアプリが AI を使っているので待ちます: {log}", flush=True)
        time.sleep(left)


def _measured(out: Path) -> tuple[Measurement, list[Answer]]:
    measured, answers = Measurement.of(out), read_answers(out / "answers.jsonl")
    if all(answer.heard.error for answer in answers):
        raise EvaluationError(f"まだ返事がありません: {out}")
    return measured, answers


def _sheet(args: argparse.Namespace) -> None:
    measured, answers = _measured(args.out)
    for questions in measured.questions:
        print(make_sheet(questions, answers, args.out))


def _report(args: argparse.Namespace) -> None:
    measured, answers = _measured(args.out)
    judges = [
        [
            judged
            for questions in measured.questions
            for judged in read_verdicts(questions, args.out, judge)
        ]
        for judge in args.judges
    ]
    print(f"AI は {measured.model}。判定は {'、'.join(args.judges) or 'まだ'}\n")
    print(results_table(measured.commits, answers, judges), end="\n\n")
    print(reasons_table(answers, judges))


def _cost(args: argparse.Namespace) -> None:
    measured, answers = _measured(args.out)
    print(f"AI は {measured.model}。", end="")
    print(cost_tables(Prices.from_file(_SKILL / "prices.json"), answers))


def _absolute(path: str) -> Path:
    return Path(path).absolute()


def parser() -> argparse.ArgumentParser:
    top = argparse.ArgumentParser(prog="evaluate", description=__doc__)
    commands = top.add_subparsers(required=True)

    def command(name: str, run: object, explanation: str) -> argparse.ArgumentParser:
        added = commands.add_parser(name, help=explanation, description=explanation)
        added.set_defaults(run=run)
        added.add_argument("out", type=_absolute, help="結果の置き場所")
        return added

    ask = command("ask", _ask, "2 つの版に同じことを聞く。止めても、同じ命令で続きから始まる")
    ask.add_argument("questions", type=Path, nargs="+", help="質問セット")
    ask.add_argument("--before", type=Path, required=True, help="前の版の作業場所")
    ask.add_argument("--after", type=Path, required=True, help="後の版の作業場所")
    ask.add_argument("--yield-to", type=Path, help="このログに書かれている間は待つ")
    command("sheet", _sheet, "どの版の返事かを伏せた、判定の紙を作る")
    report = command("report", _report, "結果と、その理由を表にする")
    report.add_argument("judges", nargs="*", help="数える判定者の名前。この順に並べる")
    command("cost", _cost, "API を使ったときの費用を見積もる")
    return top


def main() -> int:
    args = parser().parse_args()
    # 止められたときも、動かした demo-api を残さない
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        args.run(args)
    except EvaluationError as error:
        print(f"エラー: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
