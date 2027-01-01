"""測定の置き場所と、別の作業場所に渡す設定のテスト"""

import json
import os
import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from evaluate import Measurement, parser, prepare, read_sets
from questions import Passage, Questions
from records import SIDES, Answer, EvaluationError, Heard, append_answer
from versions import commit_of, environment, read_settings

from src.config import AgentSettings

QUESTIONS = Questions("lru", "i", "m", "c", "l", (Passage("p1", 1, "文", ("a",)),), ())
MEASUREMENT = Measurement({"before": "aaa", "after": "bbb"}, "model", (QUESTIONS,))


def _git(folder: Path, *command: str) -> None:
    author = ["-c", "user.name=t", "-c", "user.email=t@example.com"]
    subprocess.run(["git", *author, *command], cwd=folder, check=True, capture_output=True)


@pytest.fixture
def repository(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """.env のある main の作業場所と、.env のない worktree"""
    for name in ("LLM_PROVIDER", "OMLX_API_KEY", "ANSWER_AGENT_MODEL_NAME"):
        monkeypatch.delenv(name, raising=False)
    main = tmp_path / "main"
    (main / "apps/demo-api").mkdir(parents=True)
    (main / "apps/demo-api/README.md").write_text("demo")
    _git(main, "init")
    _git(main, "add", ".")
    _git(main, "commit", "-m", "first")
    (main / "apps/demo-api/.env").write_text("LLM_PROVIDER=omlx\nANSWER_AGENT_MODEL_NAME=main\n")
    _git(main, "worktree", "add", "--detach", str(tmp_path / "worktree"))
    return tmp_path


class TestMeasurement:
    def test_同じ測定なら続きとして開ける(self, tmp_path: Path) -> None:
        MEASUREMENT.claim(tmp_path)
        MEASUREMENT.claim(tmp_path)

        assert Measurement.of(tmp_path) == MEASUREMENT

    @pytest.mark.parametrize(
        "other",
        [
            replace(MEASUREMENT, commits={"before": "aaa", "after": "ccc"}),
            replace(MEASUREMENT, model="other"),
            replace(MEASUREMENT, questions=(replace(QUESTIONS, index="other"),)),
        ],
    )
    def test_版かAIか質問が違う測定は同じ置き場所に混ぜない(
        self, tmp_path: Path, other: Measurement
    ) -> None:
        MEASUREMENT.claim(tmp_path)

        with pytest.raises(EvaluationError, match="違う測定"):
            other.claim(tmp_path)
        assert Measurement.of(tmp_path) == MEASUREMENT


class TestSets:
    def test_同じ名前の質問セットは答えが混ざるので断る(self, tmp_path: Path) -> None:
        body = {"index": "i", "materials": "m", "course": "c", "lecture": "l"}
        paths = [tmp_path / folder / "lru.json" for folder in ("one", "two")]
        for path in paths:
            path.parent.mkdir()
            path.write_text(json.dumps(body | {"passages": [], "values": []}))

        with pytest.raises(EvaluationError, match="lru"):
            read_sets(paths)


class TestUnmeasured:
    @pytest.mark.parametrize("command", ["sheet", "report", "cost"])
    def test_まだ測っていない置き場所は断る(self, tmp_path: Path, command: str) -> None:
        args = parser().parse_args([command, str(tmp_path)])

        with pytest.raises(EvaluationError, match="まだ ask をしていない"):
            args.run(args)

    @pytest.mark.parametrize("command", ["sheet", "report", "cost"])
    @pytest.mark.parametrize("failures", [0, 2])
    def test_返事が1つも出ていないうちは数えない(
        self, tmp_path: Path, command: str, failures: int
    ) -> None:
        MEASUREMENT.claim(tmp_path)
        for side in SIDES[:failures]:
            heard = Heard("", 300.0, error="300 秒、返事が来ない")
            append_answer(
                tmp_path / "answers.jsonl", Answer("lru", side, "passage", "p1", heard, ())
            )
        args = parser().parse_args([command, str(tmp_path)])

        with pytest.raises(EvaluationError, match="まだ返事がありません"):
            args.run(args)


class TestYieldTo:
    def test_待つ相手のログがなければ測り始めない(self, tmp_path: Path) -> None:
        command = ["ask", str(tmp_path), "q.json", "--before", ".", "--after", "."]
        args = parser().parse_args([*command, "--yield-to", str(tmp_path / "none.log")])

        with pytest.raises(EvaluationError, match="none.log"):
            args.run(args)


class TestPrepare:
    def test_AIを使う準備のたびにほかのアプリを待つ(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        order: list[str] = []

        def run(command: list[str], **_: object) -> subprocess.CompletedProcess[str]:
            order.append(Path(command[1]).name)
            return subprocess.CompletedProcess(command, 0)

        monkeypatch.setattr(subprocess, "run", run)
        questions = replace(QUESTIONS, index=str(tmp_path / "data/lru.sqlite"))

        prepare((questions,), AgentSettings(_env_file=None), lambda: order.append("待つ"))

        assert order == ["待つ", "check_ai.py", "待つ", "build_index.py"]


class TestArguments:
    def test_置き場所は別の作業場所で動かす版にも通じる絶対パスにする(self) -> None:
        args = parser().parse_args(["sheet", "data/lru"])

        assert args.out == Path.cwd() / "data/lru"


class TestVersions:
    def test_commitしていない変更があれば印を付ける(self, repository: Path) -> None:
        clean = commit_of(repository / "main")
        (repository / "main/apps/demo-api/README.md").write_text("changed")

        assert commit_of(repository / "main") == f"{clean}-dirty"

    def test_worktreeに設定がなければmainの作業場所の設定を使う(self, repository: Path) -> None:
        demo_api = repository / "worktree/apps/demo-api"

        assert read_settings(demo_api).answer_agent_model_name == "main"

        (demo_api / ".env").write_text("ANSWER_AGENT_MODEL_NAME=own\n")
        assert read_settings(demo_api).answer_agent_model_name == "own"
        assert read_settings(demo_api).llm_provider == "omlx"

    def test_設定だけを渡しこの作業場所の部品は読ませない(
        self, repository: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("PYTHONPATH", os.getcwd())

        given = environment(read_settings(repository / "main/apps/demo-api"))

        assert given["LLM_PROVIDER"] == "omlx"
        assert "PYTHONPATH" not in given
