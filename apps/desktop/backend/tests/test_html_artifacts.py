"""HTML の教材の保存（スライドと同じ教材の置き場所に、種類を分けて置く）のテスト"""

import json
from pathlib import Path

import pytest

from quri_desktop_backend.artifacts import (
    HTML,
    SLIDES,
    ArtifactKind,
    ArtifactReader,
    ArtifactRepository,
    CheckpointSource,
)

PAGE = '<!doctype html>\n<html lang="ja">\n<body><button>押す</button></body>\n</html>\n'


@pytest.fixture
def repo(tmp_path: Path) -> ArtifactRepository:
    return ArtifactRepository(tmp_path / "artifacts", kind=HTML)


def test_HTMLの教材は_教材のフォルダに目録とindex_htmlを置く(
    tmp_path: Path, repo: ArtifactRepository
) -> None:
    artifact_id = repo.create(title="二分探索", source=PAGE)
    repo.add_checkpoint(artifact_id, source=PAGE.replace("押す", "もう一度"))

    folder = tmp_path / "artifacts" / artifact_id
    assert json.loads((folder / "manifest.json").read_text(encoding="utf-8")) == {
        "format_version": 1,
        "kind": "html",
        "title": "二分探索",
    }
    assert (folder / "index.html").read_text(encoding="utf-8") == PAGE.replace("押す", "もう一度")
    assert (folder / ".gitignore").read_text(encoding="utf-8") == ".local/\n"
    assert (folder / ".local" / "checkpoints" / "1.html").read_text(encoding="utf-8") == PAGE
    assert not (folder / "slides.md").exists()


@pytest.mark.parametrize(("own", "other"), [(SLIDES, HTML), (HTML, SLIDES)])
def test_同じ置き場所にあるほかの種類の教材は_一覧にも読み書きにも出てこない(
    tmp_path: Path, own: ArtifactKind, other: ArtifactKind
) -> None:
    mine = ArtifactRepository(tmp_path / "artifacts", kind=own)
    theirs = ArtifactRepository(tmp_path / "artifacts", kind=other)
    mine_id = mine.create(title="自分の種類", source="自分")
    their_id = theirs.create(title="ほかの種類", source="ほか")

    assert [m.id for m in mine.recent()] == [mine_id]
    assert mine.get(their_id) is None
    assert mine.get_checkpoint(their_id, 1) is None
    with pytest.raises(KeyError):
        mine.add_checkpoint(their_id, source="書き換え")
    assert theirs.get(their_id).source == "ほか"


def test_種類を決めない置き場所は_すべての種類を読めるが_書くメソッドを持たない(
    tmp_path: Path,
) -> None:
    every_kind = ArtifactReader(tmp_path / "artifacts")
    page_id = every_kind.of(HTML).create(title="押す", source=PAGE)
    slide_id = every_kind.of(SLIDES).create(title="第1週", source="## 一")

    assert [(m.id, m.kind) for m in every_kind.recent()] == [
        (slide_id, SLIDES),
        (page_id, HTML),
    ]
    assert every_kind.get(page_id).source == PAGE
    assert every_kind.get_checkpoint(slide_id, 1) == CheckpointSource(kind=SLIDES, source="## 一")
    # 書くメソッドは、種類を決めた ArtifactRepository だけが持つ
    assert not hasattr(every_kind, "create")
    assert not hasattr(every_kind, "add_checkpoint")


def test_知らない種類の教材のフォルダは_ないものとして扱う(tmp_path: Path) -> None:
    every_kind = ArtifactReader(tmp_path / "artifacts")
    page_id = every_kind.of(HTML).create(title="押す", source=PAGE)
    unknown_id = "00000000-0000-4000-8000-000000000001"
    unknown = tmp_path / "artifacts" / unknown_id
    (unknown / ".local" / "checkpoints").mkdir(parents=True)
    (unknown / "manifest.json").write_text(
        '{"format_version": 1, "kind": "video", "title": "知らない種類"}', encoding="utf-8"
    )

    assert [m.id for m in every_kind.summaries()] == [page_id]
    assert [m.id for m in every_kind.recent()] == [page_id]
    assert every_kind.get(unknown_id) is None
    assert every_kind.get_checkpoint(unknown_id, 1) is None


def test_一覧の要約は_原稿を読まずに_新しく作った_直した順に返す(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    every_kind = ArtifactReader(tmp_path / "artifacts")
    page_id = every_kind.of(HTML).create(title="押す", source=PAGE)
    slide_id = every_kind.of(SLIDES).create(title="第1週", source="## 一")
    every_kind.of(HTML).add_checkpoint(page_id, source=PAGE + "<p>直した</p>")
    latest = every_kind.get(page_id).checkpoints[-1].created_at

    def must_not_read(*_args: object) -> str:
        raise AssertionError("一覧のために原稿を読んだ")

    monkeypatch.setattr(ArtifactReader, "_read_checkpoint", must_not_read)

    assert [(m.id, m.kind, m.title) for m in every_kind.summaries()] == [
        (page_id, HTML, "押す"),
        (slide_id, SLIDES, "第1週"),
    ]
    assert every_kind.summaries()[0].updated_at == latest
