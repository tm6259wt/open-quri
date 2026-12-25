"""差分取込と処理済み管理、保存失敗・手動編集時の原本保護を確認する。"""

import asyncio
import json
import os
import threading
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from pydantic_ai.messages import ModelResponse, ToolCallPart, ToolReturnPart, UserPromptPart
from pydantic_ai.models.function import FunctionModel

from quri_desktop_backend import memory_store
from quri_desktop_backend.file_lock import try_lock
from quri_desktop_backend.memory_increment import PatchMemory, SkipMemory
from quri_desktop_backend.memory_models import MemoryMessage, ProcessedThread
from quri_desktop_backend.memory_source import read_export
from quri_desktop_backend.memory_store import PROCESSING_FILE, MemoryRepository, MemorySnapshot
from quri_desktop_backend.memory_update import update_memory


def _seed(tmp_path):
    fixture = Path(__file__).parent / "fixtures/memory/synthetic-conversations.json"
    conversations = read_export(fixture, base=fixture.parent)[2:]
    files = {
        "memory.md": "# 学習メモ\n\n[Git](details/old-git.md)\n",
        "details/old-git.md": f"# Git\n未共有のブランチを整理したいと質問した。 [1](/chat/{conversations[0].external_id})\n",
    }
    destination = tmp_path / "memory"
    MemoryRepository(destination, base=tmp_path).create(files)
    return destination, conversations, MemorySnapshot.from_markdown(files)


def _answer(info, output):
    tool = next(t for t in info.output_tools if t.name.endswith(type(output).__name__))
    return ModelResponse(parts=[ToolCallPart(tool.name, output.model_dump(mode="json"))])


def _model(conversations, *, overview_only=False):
    def respond(messages, info):
        if not overview_only and not any(
            isinstance(p, ToolReturnPart) for m in messages for p in m.parts
        ):
            return ModelResponse(
                parts=[ToolCallPart("read_detail", {"path": "details/old-git.md"})]
            )
        links = " ".join(f"[根拠](/chat/{c.external_id})" for c in conversations)
        return _answer(
            info,
            PatchMemory(
                overview=f"# 学習メモ\n現在は共有済み。 {links}\n[Git](details/old-git.md)\n"
                if overview_only
                else None,
                details={}
                if overview_only
                else {"details/old-git.md": f"# Git\n以前は未共有、現在は共有済み。 {links}\n"},
            ),
        )

    return FunctionModel(respond)


def _skip(seen):
    def respond(messages, info):
        payload = next(
            p.content for m in messages for p in m.parts if isinstance(p, UserPromptPart)
        )
        seen.append(json.loads(payload))
        return _answer(info, SkipMemory(reason="合成テストで保存不要と判断"))

    return FunctionModel(respond)


def _update(destination, conversations, model):
    return asyncio.run(
        update_memory(
            conversations,
            repository=MemoryRepository(destination, base=destination.parent),
            model=model,
        )
    )


def _assert_original(destination, memory):
    assert {
        p.relative_to(destination).as_posix(): p.read_text(encoding="utf-8")
        for p in destination.rglob("*")
        if p.is_file()
    } == memory.files
    assert not list(destination.parent.glob(".memory.previous-*"))


@pytest.fixture
def stored(tmp_path):
    destination, _, original = _seed(tmp_path)
    original = replace(original, processing={})
    (destination / PROCESSING_FILE).write_text(original.files[PROCESSING_FILE], encoding="utf-8")
    candidate = replace(
        original,
        details={"details/old-git.md": "合成の更新"},
        processing={"synthetic": ProcessedThread(title="更新後のハッシュ", messages=())},
    )
    return MemoryRepository(destination, base=tmp_path), original, candidate


@pytest.mark.parametrize("failure", ["staging", "move-old", "publish"])
def test_書込や反映に失敗したらメモリと処理位置を維持する(stored, monkeypatch, failure):
    repository, original, candidate = stored
    destination = repository.destination
    if failure == "staging":
        write = Path.write_text

        def fail_write(path, *args, **kwargs):
            if path.name == "old-git.md":
                raise OSError("合成の書込失敗")
            return write(path, *args, **kwargs)

        monkeypatch.setattr(Path, "write_text", fail_write)
    else:
        rename = memory_store.os.rename

        def fail_rename(source, target):
            if (failure == "move-old" and Path(source) == destination) or (
                failure == "publish"
                and Path(target) == destination
                and Path(source).name == "memory"
            ):
                raise OSError("合成の反映失敗")
            return rename(source, target)

        monkeypatch.setattr(memory_store.os, "rename", fail_rename)
    with pytest.raises(OSError):
        repository.replace(candidate, previous=original)
    _assert_original(destination, original)


def test_モデル実行中の手動編集を上書きしない(tmp_path):
    destination, conversations, original = _seed(tmp_path)
    model = _model(conversations).function

    def edit(messages, info):
        (destination / "memory.md").write_text("利用者が編集中", encoding="utf-8")
        return model(messages, info)

    with pytest.raises(ValueError, match="変更"):
        _update(destination, conversations, FunctionModel(edit))
    _assert_original(destination, replace(original, overview="利用者が編集中"))


def test_退避直前の手動編集も元に戻して保持する(stored, monkeypatch):
    repository, original, candidate = stored
    destination = repository.destination
    rename = memory_store.os.rename

    def edit(source, target):
        if Path(source) == destination:
            (destination / "memory.md").write_text("反映直前の合成編集", encoding="utf-8")
        return rename(source, target)

    monkeypatch.setattr(memory_store.os, "rename", edit)
    with pytest.raises(ValueError, match="変更"):
        repository.replace(candidate, previous=original)
    _assert_original(destination, replace(original, overview="反映直前の合成編集"))


def test_別の更新が実行中ならモデルを呼ばず停止する(tmp_path):
    destination, conversations, original = _seed(tmp_path)

    def fail(messages, info):
        pytest.fail("同時更新時にモデルが実行された")

    with (tmp_path / ".memory.update-lock").open("w") as handle:
        try_lock(handle.fileno())
        with pytest.raises(FileExistsError):
            _update(destination, conversations, FunctionModel(fail))
    _assert_original(destination, original)


def test_公開後の掃除失敗でも更新結果と退避原本を保持する(stored, monkeypatch):
    repository, original, candidate = stored
    destination = repository.destination
    remove = memory_store.shutil.rmtree

    def fail(path, *args, **kwargs):
        if ".previous-" in Path(path).name:
            raise OSError("合成の掃除失敗")
        return remove(path, *args, **kwargs)

    monkeypatch.setattr(memory_store.shutil, "rmtree", fail)
    with pytest.warns(UserWarning, match="退避"):
        assert repository.replace(candidate, previous=original)
    assert repository.get() == candidate
    backup = next(destination.parent.glob(".memory.previous-*"))
    assert MemoryRepository(backup, base=destination.parent).get() == original


def test_反映と復元の両方が失敗しても退避原本を削除しない(stored, monkeypatch):
    repository, original, candidate = stored
    destination = repository.destination
    rename = memory_store.os.rename

    def fail(source, target):
        if Path(target) == destination:
            raise OSError("合成の反映・復元失敗")
        return rename(source, target)

    monkeypatch.setattr(memory_store.os, "rename", fail)
    with pytest.raises(OSError, match="復元失敗"):
        repository.replace(candidate, previous=original)
    backup = next(destination.parent.glob(".memory.previous-*"))
    assert MemoryRepository(backup, base=destination.parent).get() == original
    assert not destination.exists()


@pytest.mark.parametrize("overview_only", [False, True])
def test_update_memoryコマンドで概要または詳細だけを更新する(
    tmp_path, monkeypatch, capsys, overview_only
):
    import sys

    from quri_desktop_backend import cli

    destination, conversations, old = _seed(tmp_path)
    export = tmp_path / "conversations.json"
    export.write_text(
        json.dumps([c.model_dump(mode="json") for c in conversations]), encoding="utf-8"
    )
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    monkeypatch.setattr(cli, "credential_store", lambda: SimpleNamespace(exists=lambda: True))
    monkeypatch.setattr(cli, "OpenAIChatGPTProvider", lambda **kw: None)
    monkeypatch.setattr(
        cli,
        "OpenAIResponsesModel",
        lambda *a, **kw: _model(conversations, overview_only=overview_only),
    )
    options = ["--from-export", str(export), "--output", str(destination)]
    monkeypatch.setattr(sys, "argv", ["quri-desktop-backend", "update-memory", *options])
    cli.main()
    result = json.loads(capsys.readouterr().out)
    assert result["changed"] is True
    assert result["threads"] == 2
    if overview_only:
        assert "現在は共有済み" in (destination / "memory.md").read_text(encoding="utf-8")
        assert (destination / "details/old-git.md").read_text(encoding="utf-8") == old.details[
            "details/old-git.md"
        ]
        snapshot = MemoryRepository(destination, base=tmp_path).get()
        assert snapshot.overview == (destination / "memory.md").read_text(encoding="utf-8")
        assert snapshot.details == old.details
        assert snapshot.processing is not None
        assert set(snapshot.processing) == {str(c.external_id) for c in conversations}
    else:
        assert "現在は共有済み" in (destination / "details/old-git.md").read_text(encoding="utf-8")
        assert (destination / "memory.md").read_text(encoding="utf-8") == old.overview


@pytest.mark.parametrize("problem", ["extra-file", "symlink", "missing"])
def test_管理外ファイルやリンクや初回メモリなしでは生成を始めない(tmp_path, problem):
    destination, conversations, original = _seed(tmp_path)
    if problem == "missing":
        destination = tmp_path / "missing"
    elif problem == "extra-file":
        (destination / "personal.txt").write_text("合成の手書きメモ", encoding="utf-8")
    else:
        (tmp_path / "outside.md").write_text("合成の外部ファイル", encoding="utf-8")
        (destination / "details/link.md").symlink_to(tmp_path / "outside.md")

    def fail(messages, info):
        pytest.fail("入力検査で停止せずモデルを実行した")

    with pytest.raises(FileNotFoundError if problem == "missing" else ValueError):
        _update(destination, conversations, FunctionModel(fail))
    if problem != "missing":
        assert (destination / "memory.md").read_text(encoding="utf-8") == original.overview
        assert (
            ((destination / "personal.txt") if problem == "extra-file" else tmp_path / "outside.md")
            .read_text(encoding="utf-8")
            .startswith("合成の")
        )
    else:
        assert not destination.exists()


def test_保存不要も処理済みにし_初回も再実行もMarkdownを書き換えない(tmp_path):
    destination, conversations, _ = _seed(tmp_path)
    first = conversations[0]
    earlier = tuple(
        m.model_copy(
            update={
                "content": "古い文脈は今回送信しない",
                "sent_at": m.sent_at - timedelta(minutes=1),
            }
        )
        for m in first.messages
    )
    first = first.model_copy(update={"messages": (*earlier, *first.messages)})
    seen = []
    model = _skip(seen)
    before = {p: (p.stat().st_ino, p.stat().st_mtime_ns) for p in destination.rglob("*.md")}
    _, changed = _update(destination, (first,), model)
    assert not changed
    assert before == {p: (p.stat().st_ino, p.stat().st_mtime_ns) for p in destination.rglob("*.md")}
    _update(destination, (first,), model)
    assert len(seen) == 1
    extra = MemoryMessage(
        role="user",
        content="合成の追加質問",
        sent_at=first.messages[-1].sent_at + timedelta(minutes=1),
    )
    _update(destination, (first.model_copy(update={"messages": (*first.messages, extra)}),), model)
    change = seen[-1]["changes"][0]
    assert change["start"] == 4
    assert change["messages"][0]["content"] == "合成の追加質問"
    assert len(change["context"]) == 2
    assert "古い文脈は今回送信しない" not in json.dumps(change, ensure_ascii=False)


def test_途中の編集の生成失敗で原本と処理位置を変えず_再試行できる(tmp_path):
    destination, conversations, _ = _seed(tmp_path)
    seen = []
    model = _skip(seen)
    _update(destination, conversations, model)
    original = MemoryRepository(destination, base=tmp_path).get()
    first = conversations[0]
    edited = first.model_copy(
        update={
            "messages": (
                first.messages[0].model_copy(update={"content": "合成の訂正条件"}),
                *first.messages[1:],
            )
        }
    )

    def fail(messages, info):
        raise RuntimeError("合成のモデル障害")

    with pytest.raises(RuntimeError):
        _update(destination, (edited,), FunctionModel(fail))
    _assert_original(destination, original)
    _update(destination, (edited,), model)
    change = seen[-1]["changes"][0]
    assert change["revised"] is True
    assert change["messages"][0]["content"] == "合成の訂正条件"
    assert len(seen[-1]["changes"]) == 1


def test_finder_metadata_does_not_block_memory_updates(stored):
    """Finderのメタデータを概要・詳細に混ぜず、更新を完了できる。"""
    repository, original, candidate = stored
    for directory in (repository.destination, repository.destination / "details"):
        (directory / ".DS_Store").write_bytes(b"synthetic Finder metadata")
    assert repository.get() == original
    assert repository.replace(candidate, previous=original)
    assert repository.get() == candidate


def test_cancelling_slow_lock_open_keeps_loop_responsive_and_closes_fd(tmp_path, monkeypatch):
    """ロックファイルの作成待ちで回答処理を止めず、キャンセル後のFDも解放する。"""
    from quri_desktop_backend import memory_update

    destination, conversations, original = _seed(tmp_path)
    started, release = threading.Event(), threading.Event()
    descriptors = []
    open_file = os.open

    def slow_open(*args):
        started.set()
        if not release.wait(timeout=2):
            raise TimeoutError("ロック作成待ちでイベントループが停止した")
        descriptor = open_file(*args)
        descriptors.append(descriptor)
        return descriptor

    monkeypatch.setattr(memory_update.os, "open", slow_open)

    async def run():
        task = asyncio.create_task(
            update_memory(
                conversations,
                repository=MemoryRepository(destination, base=tmp_path),
                model=_skip([]),
            )
        )
        try:
            assert await asyncio.to_thread(started.wait, 2)
            assert not task.done()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        finally:
            release.set()

    asyncio.run(run())
    with pytest.raises(OSError):
        os.fstat(descriptors[0])
    _assert_original(destination, original)
