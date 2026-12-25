"""テキストの教材の保存（ほかの教材と同じ置き場所に、種類を分けて置く）のテスト"""

import json
from pathlib import Path

import pytest

from quri_desktop_backend.artifacts import (
    HTML,
    MARKDOWN,
    SLIDES,
    ArtifactKind,
    ArtifactRepository,
)

TEXT = "# 二分探索\n\n探す範囲を毎回半分にする。\n"


@pytest.fixture
def repo(tmp_path: Path) -> ArtifactRepository:
    return ArtifactRepository(tmp_path / "artifacts", kind=MARKDOWN)


def test_テキストの教材は_教材のフォルダに目録とindex_mdを置く(
    tmp_path: Path, repo: ArtifactRepository
) -> None:
    artifact_id = repo.create(title="二分探索", source=TEXT)
    repo.add_checkpoint(artifact_id, source=TEXT + "\n## 例\n")

    folder = tmp_path / "artifacts" / artifact_id
    assert json.loads((folder / "manifest.json").read_text(encoding="utf-8")) == {
        "format_version": 1,
        "kind": "markdown",
        "title": "二分探索",
    }
    assert (folder / "index.md").read_text(encoding="utf-8") == TEXT + "\n## 例\n"
    assert (folder / ".local" / "checkpoints" / "1.md").read_text(encoding="utf-8") == TEXT


@pytest.mark.parametrize("other", [SLIDES, HTML])
def test_同じ置き場所にあるスライドやHTMLの教材は_テキストの教材として見えない(
    tmp_path: Path, repo: ArtifactRepository, other: ArtifactKind
) -> None:
    mine_id = repo.create(title="テキスト", source=TEXT)
    their_id = ArtifactRepository(tmp_path / "artifacts", kind=other).create(
        title="ほかの種類", source="ほか"
    )

    assert [m.id for m in repo.recent()] == [mine_id]
    assert repo.get(their_id) is None
    with pytest.raises(KeyError):
        repo.add_checkpoint(their_id, source="書き換え")
