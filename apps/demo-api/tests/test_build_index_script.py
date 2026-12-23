"""索引ビルド CLI（scripts/build_index.py）のテスト"""

from pathlib import Path

import pytest

from scripts.build_index import main


@pytest.fixture(autouse=True)
def _isolate_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """開発者の .env や環境変数のキーを読まないようにする"""
    monkeypatch.chdir(tmp_path)
    for name in (
        "LLM_PROVIDER",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "OMLX_API_KEY",
        "OMLX_BASE_URL",
        "INDEX_DB_PATH",
    ):
        monkeypatch.delenv(name, raising=False)


class TestBuildIndexScript:
    def test_GeminiでGEMINI_API_KEYが未設定なら設定方法を示して失敗する(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        materials_dir: Path,
        tmp_path: Path,
    ) -> None:
        monkeypatch.setenv("LLM_PROVIDER", "gemini")
        monkeypatch.setenv("OPENAI_API_KEY", "sk-not-used")
        output = tmp_path / "index.sqlite"

        exit_code = main(["--materials-dir", str(materials_dir), "--output", str(output)])

        assert exit_code == 1
        assert "GEMINI_API_KEY" in capsys.readouterr().err
        assert not output.exists()

    def test_LLM_PROVIDERを指定しなければOPENAI_API_KEYを求める(
        self, capsys: pytest.CaptureFixture[str], materials_dir: Path, tmp_path: Path
    ) -> None:
        exit_code = main(
            ["--materials-dir", str(materials_dir), "--output", str(tmp_path / "index.sqlite")]
        )

        assert exit_code == 1
        assert "OPENAI_API_KEY" in capsys.readouterr().err

    @pytest.mark.parametrize("missing", ["OMLX_API_KEY", "OMLX_BASE_URL"])
    def test_oMLXの設定不足なら不足項目を示し索引を作らない(
        self,
        missing: str,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        materials_dir: Path,
        tmp_path: Path,
    ) -> None:
        monkeypatch.setenv("LLM_PROVIDER", "omlx")
        monkeypatch.setenv("OMLX_API_KEY", "fake")
        monkeypatch.setenv("OMLX_BASE_URL", "http://omlx.test/v1")
        monkeypatch.delenv(missing)
        output = tmp_path / "index.omlx.sqlite"
        assert main(["--materials-dir", str(materials_dir), "--output", str(output)]) == 1
        error = capsys.readouterr().err
        assert missing in error
        assert "API キーが必要です" not in error
        assert not output.exists()
