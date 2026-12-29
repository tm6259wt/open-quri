"""pnpm dev（リポジトリルートの scripts/dev.sh）が demo-api を起動するかの判定のテスト

dev.sh を、pnpm と uv だけをスタブにした仮のリポジトリで実行する。設定の確認には本物の
scripts/check_settings.py を使い、.env の解釈がサーバと同じであることを通しで確かめる。
"""

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

_DEMO_API_DIR = Path(__file__).resolve().parent.parent
_DEV_SCRIPT = _DEMO_API_DIR.parent.parent / "scripts" / "dev.sh"

# check_settings.py だけは本物の Python で実行し、サーバ（uvicorn）は起動しない
_FAKE_UV = f"""#!/usr/bin/env bash
if [ "$1 $2 $3 $4" = "run --quiet --no-build python" ]; then
  shift 4
  exec "{sys.executable}" "$@"
fi
"""
# learning-app がどの API に繋がるか（VITE_API_BASE_URL）を記録する。未設定なら MSW モック
_FAKE_PNPM = """#!/usr/bin/env bash
echo "[fake pnpm] $* VITE_API_BASE_URL=${VITE_API_BASE_URL:-}"
"""


@pytest.fixture
def fake_repo(tmp_path: Path) -> Path:
    """scripts/dev.sh と apps/demo-api（src と scripts は本物へのリンク）だけの仮のリポジトリ"""
    repo = tmp_path / "repo"
    (repo / "scripts").mkdir(parents=True)
    shutil.copy(_DEV_SCRIPT, repo / "scripts" / "dev.sh")
    demo_api = repo / "apps" / "demo-api"
    (demo_api / "data").mkdir(parents=True)
    (demo_api / "data" / "index.sqlite").touch()
    (demo_api / "src").symlink_to(_DEMO_API_DIR / "src")
    (demo_api / "scripts").symlink_to(_DEMO_API_DIR / "scripts")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name, body in (("uv", _FAKE_UV), ("pnpm", _FAKE_PNPM)):
        (bin_dir / name).write_text(body)
        (bin_dir / name).chmod(0o755)
    return repo


def _run_dev(repo: Path, env_file: str) -> str:
    (repo / "apps" / "demo-api" / ".env").write_text(env_file, encoding="utf-8")
    env = {
        "HOME": os.environ.get("HOME", "/tmp"),
        "PATH": f"{repo.parent / 'bin'}{os.pathsep}{os.environ['PATH']}",
    }
    result = subprocess.run(
        ["bash", str(repo / "scripts" / "dev.sh")],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )
    return result.stdout


class TestDevScript:
    def test_行末コメントや引用符つきの_env_でGeminiを指定するとdemo_apiを起動する(
        self, fake_repo: Path
    ) -> None:
        out = _run_dev(
            fake_repo,
            "LLM_PROVIDER=gemini                    # 無料枠\n"
            'GEMINI_API_KEY="gemini-fake-key"       # 引用符つき\n'
            "ANSWER_AGENT_MODEL_NAME='gemini-3.5-flash-lite'  # 例\n",
        )

        assert "LLM_PROVIDER=gemini) と learning-app を起動します" in out
        assert "VITE_API_BASE_URL=http://localhost:8001" in out
        assert "MSW モックモード" not in out

    def test_行末コメントつきの_env_でOpenAIの既存の設定ならdemo_apiを起動する(
        self, fake_repo: Path
    ) -> None:
        out = _run_dev(
            fake_repo,
            "LLM_PROVIDER=openai                    # 既定値\n"
            "OPENAI_API_KEY=sk-fake\n"
            "ANSWER_AGENT_MODEL_NAME=gpt-5.4        # 必須\n",
        )

        assert "LLM_PROVIDER=openai) と learning-app を起動します" in out
        assert "VITE_API_BASE_URL=http://localhost:8001" in out
        assert "MSW モックモード" not in out

    def test_APIキーがなければ理由を示してモックモードで起動する(self, fake_repo: Path) -> None:
        out = _run_dev(
            fake_repo, "LLM_PROVIDER=gemini\nANSWER_AGENT_MODEL_NAME=gemini-3.5-flash-lite\n"
        )

        assert "MSW モックモードで起動します" in out
        assert "  - GEMINI_API_KEY が設定されていません（LLM_PROVIDER=gemini）。" in out
        assert "[fake pnpm] --filter learning-app dev VITE_API_BASE_URL=\n" in out

    def test_envで指定したoMLXの索引だけがあれば起動する(self, fake_repo: Path) -> None:
        data = fake_repo / "apps/demo-api/data"
        (data / "index.sqlite").rename(data / "index.omlx.sqlite")
        out = _run_dev(
            fake_repo,
            "LLM_PROVIDER=omlx\n"
            "OMLX_BASE_URL=http://omlx.test/v1\n"
            "OMLX_API_KEY=fake\n"
            "ANSWER_AGENT_MODEL_NAME=local\n"
            "INDEX_DB_PATH=data/index.omlx.sqlite\n",
        )
        assert "LLM_PROVIDER=omlx) と learning-app を起動します" in out
        assert "VITE_API_BASE_URL=http://localhost:8001" in out
