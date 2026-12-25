"""手元のスライドの保存（教材のフォルダにチェックポイントを残す）のテスト"""

import json
from pathlib import Path

import pytest

from quri_desktop_backend.artifacts import SLIDES, ArtifactReader, ArtifactRepository


@pytest.fixture
def repo(tmp_path: Path) -> ArtifactRepository:
    return ArtifactRepository(tmp_path / "artifacts", kind=SLIDES)


def test_作ったスライドは1つ目のチェックポイントの原稿として読める(
    repo: ArtifactRepository,
) -> None:
    artifact_id = repo.create(title="第1週", source="## 一枚目")

    deck = repo.get(artifact_id)

    assert deck is not None
    assert (deck.title, deck.current_checkpoint, deck.source) == ("第1週", 1, "## 一枚目")


def test_チェックポイントを足すと最新の原稿が変わり_前のチェックポイントも読める(
    repo: ArtifactRepository,
) -> None:
    artifact_id = repo.create(title="第1週", source="## 一枚目")

    checkpoint = repo.add_checkpoint(artifact_id, source="## 直した一枚目")

    deck = repo.get(artifact_id)
    assert checkpoint == 2
    assert deck is not None
    assert (deck.current_checkpoint, deck.source) == (2, "## 直した一枚目")
    assert repo.get_checkpoint(artifact_id, 1).source == "## 一枚目"


def test_ないスライドにチェックポイントを足そうとすると断る(repo: ArtifactRepository) -> None:
    with pytest.raises(KeyError):
        repo.add_checkpoint("missing", source="## 一枚目")


def test_教材のフォルダに目録と原稿を置き_手元だけのものは公開されないようにする(
    tmp_path: Path, repo: ArtifactRepository
) -> None:
    artifact_id = repo.create(title="第1週", source="## 一枚目")
    repo.add_checkpoint(artifact_id, source="## 直した一枚目")

    folder = tmp_path / "artifacts" / artifact_id
    assert json.loads((folder / "manifest.json").read_text(encoding="utf-8")) == {
        "format_version": 1,
        "kind": "slides",
        "title": "第1週",
    }
    assert (folder / "slides.md").read_text(encoding="utf-8") == "## 直した一枚目"
    assert (folder / ".gitignore").read_text(encoding="utf-8") == ".local/\n"
    assert (folder / ".local" / "checkpoints" / "1.md").read_text(encoding="utf-8") == "## 一枚目"


def test_IDでないものを指されてもフォルダの外を読まない(
    tmp_path: Path, repo: ArtifactRepository
) -> None:
    (tmp_path / "outside").mkdir()
    (tmp_path / "outside" / "slides.md").write_text("## 外", encoding="utf-8")

    assert repo.get("../outside") is None
    assert repo.get_checkpoint("../outside", 1) is None
    with pytest.raises(KeyError):
        repo.add_checkpoint("../outside", source="## 書き換え")


def test_チェックポイントを足す途中で止まっても_チェックポイントの一覧と原稿は前のチェックポイントのまま揃っている(
    repo: ArtifactRepository, monkeypatch: pytest.MonkeyPatch
) -> None:
    from quri_desktop_backend import artifacts

    artifact_id = repo.create(title="第1週", source="## 一枚目")
    write = artifacts._write_atomically

    def stop_before_checkpoints_list(path: Path, text: str) -> None:
        if path.name == "checkpoints.json":
            raise OSError("止まった")
        write(path, text)

    monkeypatch.setattr(artifacts, "_write_atomically", stop_before_checkpoints_list)
    with pytest.raises(OSError):
        repo.add_checkpoint(artifact_id, source="## 直した一枚目")
    monkeypatch.undo()

    deck = repo.get(artifact_id)
    assert deck is not None
    assert (deck.current_checkpoint, deck.source) == (1, "## 一枚目")
    assert [v.checkpoint for v in deck.checkpoints] == [1]
    assert repo.get_checkpoint(artifact_id, 2) is None


def test_同時にチェックポイントを足しても_どちらの原稿も別のチェックポイントとして残る(
    repo: ArtifactRepository, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    import time

    artifact_id = repo.create(title="第1週", source="## 一枚目")
    read_checkpoints = ArtifactReader._checkpoints

    def slow_read(self: ArtifactReader, folder: Path) -> list:
        checkpoints = read_checkpoints(self, folder)
        time.sleep(0.05)
        return checkpoints

    monkeypatch.setattr(ArtifactReader, "_checkpoints", slow_read)
    threads = [
        threading.Thread(target=repo.add_checkpoint, args=(artifact_id,), kwargs={"source": text})
        for text in ("## 甲", "## 乙")
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    monkeypatch.undo()

    deck = repo.get(artifact_id)
    assert deck is not None
    assert [v.checkpoint for v in deck.checkpoints] == [1, 2, 3]
    assert {
        repo.get_checkpoint(artifact_id, 2).source,
        repo.get_checkpoint(artifact_id, 3).source,
    } == {
        "## 甲",
        "## 乙",
    }


def test_原稿の改行の文字は_書いたとおりに読める(repo: ArtifactRepository) -> None:
    markdown = "## 一枚目\r\n本文\r\n\r末尾"
    artifact_id = repo.create(title="第1週", source=markdown)
    repo.add_checkpoint(artifact_id, source=markdown + "\r\n")

    deck = repo.get(artifact_id)
    assert deck is not None
    assert deck.source == markdown + "\r\n"
    assert repo.get_checkpoint(artifact_id, 1).source == markdown


def test_同じ返事の中で保存し直すと_チェックポイントを増やさずにそのチェックポイントを書き換える(
    repo: ArtifactRepository,
) -> None:
    artifact_id = repo.create(title="第1週", source="## 最初", run_id="run-1")

    first = repo.add_checkpoint(artifact_id, source="## 直した", run_id="run-2")
    second = repo.add_checkpoint(artifact_id, source="## もう一度直した", run_id="run-2")
    third = repo.add_checkpoint(artifact_id, source="## 次の返事で直した", run_id="run-3")

    assert (first, second, third) == (2, 2, 3)
    assert repo.get_checkpoint(artifact_id, 2).source == "## もう一度直した"
    assert repo.get_checkpoint(artifact_id, 1).source == "## 最初"


def test_一覧は新しく作った_直した順に返す(repo: ArtifactRepository) -> None:
    first = repo.create(title="第1週", source="## 一")
    second = repo.create(title="第2週", source="## 二")
    repo.add_checkpoint(first, source="## 一（直した）")

    assert [(d.id, d.title, d.current_checkpoint) for d in repo.recent()] == [
        (first, "第1週", 2),
        (second, "第2週", 1),
    ]


def _readers_and_writers(root: Path) -> dict[str, tuple[ArtifactReader, ArtifactRepository]]:
    same = ArtifactRepository(root, kind=SLIDES)
    every_kind = ArtifactReader(root)
    return {
        "同じ種類の置き場所": (same, same),
        "API が使う、種類を決めない置き場所": (every_kind, every_kind.of(SLIDES)),
    }


@pytest.mark.parametrize("pair", ["同じ種類の置き場所", "API が使う、種類を決めない置き場所"])
def test_読んでいる途中に同じ返事のチェックポイントを書き換えても_読む側は失敗しない(
    pair: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    import time

    reader_repo, repo = _readers_and_writers(tmp_path / "artifacts")[pair]
    artifact_id = repo.create(title="第1週", source="## 最初", run_id="run-1")
    repo.add_checkpoint(artifact_id, source="## 一度目", run_id="run-2")
    read_checkpoints = ArtifactReader._checkpoints
    reading = threading.Event()

    def slow_read(self: ArtifactReader, folder: Path) -> list:
        checkpoints = read_checkpoints(self, folder)
        if threading.current_thread().name == "reader":
            reading.set()
            time.sleep(0.05)
        return checkpoints

    monkeypatch.setattr(ArtifactReader, "_checkpoints", slow_read)
    results: list = []
    reader = threading.Thread(
        target=lambda: results.append(reader_repo.get(artifact_id)), name="reader"
    )
    reader.start()
    assert reading.wait(timeout=5)
    repo.add_checkpoint(artifact_id, source="## 二度目", run_id="run-2")
    reader.join()

    assert results[0] is not None
    assert results[0].source in {"## 一度目", "## 二度目"}
