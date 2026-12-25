"""生成から保存までの整合性と、失敗時に既存メモリを保護することを確認する。"""

import asyncio
import json
import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
from pydantic_ai.messages import ModelResponse, ToolCallPart
from pydantic_ai.models.function import FunctionModel

from quri_desktop_backend.memory import MemoryLimits, generate_memory
from quri_desktop_backend.memory_models import MemoryConversation, MemoryMessage
from quri_desktop_backend.memory_source import read_export
from quri_desktop_backend.memory_store import MemoryRepository


def _conversation(number: int = 1, text: str = "質問") -> MemoryConversation:
    return MemoryConversation(
        external_id=UUID(int=number),
        title=text,
        messages=(
            MemoryMessage(role="user", content=text, sent_at=datetime(2026, 7, 7, tzinfo=UTC)),
            MemoryMessage(
                role="assistant", content="説明", sent_at=datetime(2026, 7, 7, tzinfo=UTC)
            ),
        ),
    )


def _model(groups: list[dict], received: list[str] | None = None, goals=()) -> FunctionModel:
    def respond(messages, info):
        if received is not None:
            received.append(str(messages))
        draft = {"learning_goals": goals, "learning_style": [], "recent": [], "groups": groups}
        return ModelResponse(parts=[ToolCallPart(info.output_tools[0].name, draft)])

    return FunctionModel(respond)


def test_read_export_uses_utf8_with_ascii_locale(tmp_path: Path) -> None:
    """既定文字コードがASCIIでも、日本語のUTF-8会話JSONを読み込める。"""
    rows = [_conversation(text="条件付き確率の質問").model_dump(mode="json")]
    source = tmp_path / "source.json"
    source.write_bytes(json.dumps(rows, ensure_ascii=False).encode("utf-8"))
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import json, sys; from pathlib import Path; "
                "from quri_desktop_backend.memory_source import read_export; "
                "rows = read_export(Path(sys.argv[1]), base=Path(sys.argv[2])); "
                "print(json.dumps([row.model_dump(mode='json') for row in rows]))"
            ),
            str(source),
            str(tmp_path),
        ],
        env=os.environ | {"LC_ALL": "C", "PYTHONUTF8": "0", "PYTHONCOERCECLOCALE": "0"},
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr.decode("utf-8")
    assert json.loads(result.stdout) == rows


def test_全会話を渡して関連質問をまとめ_索引と根拠付きの詳細を保存する(tmp_path: Path) -> None:
    first, second = str(UUID(int=1)), str(UUID(int=2))
    source = tmp_path / "source.json"
    rows = [
        _conversation(i, text).model_dump(mode="json")
        for i, text in [(1, "QとKは何？ <|endoftext|>という表記も質問"), (2, "Vは何？")]
    ]
    for row in rows:
        for message in row["messages"]:
            message["sent_at"] = "2026-07-07 08:07:08+00"
    source.write_text(json.dumps(rows), encoding="utf-8")
    received = []
    group = {
        "slug": "transformer",
        "title": "Transformer",
        "notes": [
            {
                "text": "本人はQ・K・Vと<|endoftext|>の役割を質問。理解の確認はない。",
                "sources": [first, second],
            }
        ],
    }
    goals = [{"text": "QKVの役割を質問している。", "sources": [first]}]
    result = asyncio.run(
        generate_memory(read_export(source, base=tmp_path), model=_model([group], received, goals))
    )
    destination = tmp_path / ".quri"
    MemoryRepository(destination, base=tmp_path).create(result.files)

    assert "QとKは何？" in received[0]
    assert "Vは何？" in received[0]
    assert "[Transformer](details/transformer.md)" in (destination / "memory.md").read_text(
        encoding="utf-8"
    )
    detail = (destination / "details/transformer.md").read_text(encoding="utf-8")
    assert "QKVの役割を質問している。" in result.files["memory.md"]
    assert "本人はQ・K・V" in detail
    assert "<|endoftext|>" in detail
    assert "<|endoftext|>" in received[0]
    assert f"/chat/{first}" in detail
    assert f"/chat/{second}" in detail
    assert set(result.files) == {"memory.md", "details/transformer.md"}


@pytest.mark.parametrize("problem", ["missing", "unknown", "duplicate"])
def test_根拠の欠落や捏造や詳細名の重複は保存用の成果物にしない(problem: str) -> None:
    first, second = str(UUID(int=1)), str(UUID(int=2))
    conversations = (_conversation(1), _conversation(2))
    sources = [first] if problem == "missing" else [first, second]
    if problem == "unknown":
        sources.append(str(UUID(int=3)))
    group = {
        "slug": "group",
        "title": "まとまり",
        "notes": [{"text": "質問した。", "sources": sources}],
    }

    generation = generate_memory(
        conversations, model=_model([group, group] if problem == "duplicate" else [group])
    )
    with pytest.raises(ValueError, match="根拠|重複"):
        asyncio.run(generation)


def test_保存先が既存なら内容を変更せず失敗する(tmp_path: Path) -> None:
    destination = tmp_path / ".quri"
    destination.mkdir()
    (destination / "memory.md").write_text("既存のメモリ", encoding="utf-8")
    repository = MemoryRepository(destination, base=tmp_path)
    with pytest.raises(FileExistsError):
        repository.create({"memory.md": "上書き"})
    assert (destination / "memory.md").read_text(encoding="utf-8") == "既存のメモリ"


def test_書き込み途中の失敗では一部だけ公開しない(tmp_path: Path, monkeypatch) -> None:
    write = Path.write_text

    def fail_detail(path, *args, **kwargs):
        if path.name == "group.md":
            raise OSError("ディスク書き込み失敗")
        return write(path, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", fail_detail)
    destination = tmp_path / ".quri"
    repository = MemoryRepository(destination, base=tmp_path)
    with pytest.raises(OSError):
        repository.create({"memory.md": "概要", "details/group.md": "詳細"})
    assert not destination.exists()
    assert list(tmp_path.iterdir()) == []


def test_メモリ外のファイルパスは書き込まない(tmp_path: Path) -> None:
    repository = MemoryRepository(tmp_path / ".quri", base=tmp_path)
    with pytest.raises(ValueError, match="パス"):
        repository.create({"../../outside.md": "外への書き込み"})
    assert not (tmp_path / "outside.md").exists()


def test_入力上限を超えたらモデルを呼ばず_黙って切り捨てない() -> None:
    conversation = _conversation(text="長い質問" * 100)

    def model(messages, info):
        pytest.fail("上限を超えた入力をモデルへ送信した")

    with pytest.raises(ValueError, match="入力.*上限"):
        asyncio.run(
            generate_memory(
                (conversation,), model=FunctionModel(model), limits=MemoryLimits(input_tokens=20)
            )
        )


def test_出力上限を超えたら不完全な成果物に切り詰めず失敗する() -> None:
    tid = str(UUID(int=1))
    conversation = _conversation()
    group = {
        "slug": "group",
        "title": "まとまり",
        "notes": [{"text": "とても長い詳細" * 100, "sources": [tid]}],
    }

    generation = generate_memory(
        (conversation,), model=_model([group]), limits=MemoryLimits(detail_tokens=20)
    )
    with pytest.raises(ValueError, match="出力.*上限"):
        asyncio.run(generation)


def test_ローカルDBから表示中の分岐だけ取得し_空スレッドと非表示の発言は含めない(
    tmp_path: Path,
) -> None:
    from quri_chat_core.domain.entities.message import Message
    from quri_chat_core.domain.value_objects.message_id import MessageId
    from quri_chat_core.domain.value_objects.message_role import MessageRole
    from quri_chat_core.domain.value_objects.parent_ref import RootParent
    from quri_chat_core.domain.value_objects.user_id import UserId

    from quri_desktop_backend.chat.sqlite_thread_repository import SqliteThreadRepository
    from quri_desktop_backend.memory_source import read_repository
    from quri_desktop_backend.storage.database import open_database

    conn = open_database(tmp_path / "db.sqlite")
    repo = SqliteThreadRepository(conn)
    user = UserId("local-user")

    async def read():
        thread = await repo.create_thread(user, "分岐がある会話")
        await repo.create_thread(user, "空スレッド")
        for text in ["非表示の質問", "採用中の質問"]:
            await repo.add_sequence_with_messages(
                thread.id,
                (
                    Message(MessageId(UUID(int=0)), MessageRole.USER, text, datetime.now(UTC)),
                    Message(
                        MessageId(UUID(int=0)), MessageRole.ASSISTANT, "説明", datetime.now(UTC)
                    ),
                ),
                parent=RootParent(),
            )
        return await read_repository(repo, user)

    try:
        conversations = asyncio.run(read())
        assert len(conversations) == 1
        assert [m.content for m in conversations[0].messages] == ["採用中の質問", "説明"]
    finally:
        conn.close()


def test_生成コマンドも既存保存先なら入力取得やモデル呼び出しの前に停止する(
    tmp_path: Path, monkeypatch
) -> None:
    from argparse import Namespace

    from quri_desktop_backend.cli import _generate_memory

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    (tmp_path / "existing").mkdir()
    with pytest.raises(FileExistsError):
        asyncio.run(
            _generate_memory(
                Namespace(output=tmp_path / "existing", from_export=tmp_path / "missing.json")
            )
        )


def test_generation_reads_desktop_database(tmp_path: Path, monkeypatch) -> None:
    """生成コマンドはデスクトップ版の DB に保存した会話から根拠付きのメモリを保存する。"""
    from argparse import Namespace

    from quri_chat_core.domain.entities.message import Message
    from quri_chat_core.domain.value_objects.message_id import MessageId
    from quri_chat_core.domain.value_objects.message_role import MessageRole
    from quri_chat_core.domain.value_objects.user_id import UserId

    from quri_desktop_backend import cli
    from quri_desktop_backend.chat.sqlite_thread_repository import SqliteThreadRepository
    from quri_desktop_backend.credentials import FileCredentialStore
    from quri_desktop_backend.storage.database import open_database

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("QURI_DESKTOP_DATA_DIR", str(tmp_path / "app-data"))
    data_dir = cli.web_data_dir()
    data_dir.mkdir(parents=True)
    conn = open_database(data_dir / "db.sqlite")

    async def save():
        repo = SqliteThreadRepository(conn)
        thread = await repo.create_thread(UserId("local-user"), "QとKの役割")
        await repo.add_sequence_with_messages(
            thread.id,
            (Message(MessageId(UUID(int=1)), MessageRole.USER, "QとKは何？", datetime.now(UTC)),),
        )
        return thread

    try:
        thread = asyncio.run(save())
    finally:
        conn.close()
    source = str(thread.id.value)
    received = []
    model = _model(
        [{"slug": "qkv", "title": "QKV", "notes": [{"text": "QとKを質問。", "sources": [source]}]}],
        received,
    )
    monkeypatch.setattr(FileCredentialStore, "exists", lambda _self: True)
    monkeypatch.setattr(cli, "OpenAIResponsesModel", lambda *_args, **_kwargs: model)
    output = tmp_path / "memory"

    asyncio.run(cli._generate_memory(Namespace(output=output, from_export=None)))

    assert "QとKは何？" in received[0]
    assert "[QKV](details/qkv.md)" in (output / "memory.md").read_text(encoding="utf-8")
    assert f"/chat/{source}" in (output / "details/qkv.md").read_text(encoding="utf-8")
    assert not (data_dir / "chat.sqlite").exists()


def test_実データ書き出しに別ユーザーが混在していれば読み込まない(tmp_path: Path) -> None:
    source = tmp_path / "mixed.json"
    source.write_text(
        json.dumps(
            [
                {
                    "external_id": str(UUID(int=i)),
                    "user_sample": str(i),
                    "title": "質問",
                    "messages": [
                        {"role": "user", "content": "質問", "sent_at": "2026-07-07T00:00:00Z"},
                    ],
                }
                for i in [1, 2]
            ]
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="ユーザー"):
        read_export(source, base=tmp_path)


@pytest.mark.parametrize("duplicate", [False, True])
def test_空入力や重複した会話ではモデルを呼ばない(duplicate: bool) -> None:
    conversation = _conversation()

    def model(messages, info):
        pytest.fail("空入力か重複した会話でモデルを呼び出した")

    with pytest.raises(ValueError, match="会話|重複"):
        asyncio.run(
            generate_memory(
                (conversation, conversation) if duplicate else (), model=FunctionModel(model)
            )
        )


def test_相対データディレクトリでも読み取り専用で開き_存在しないDBを新規作成しない(
    tmp_path: Path, monkeypatch
) -> None:
    import sqlite3
    from argparse import Namespace

    from quri_desktop_backend import cli

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(cli, "web_data_dir", lambda: Path("relative/local-api"))
    with pytest.raises(sqlite3.OperationalError):
        asyncio.run(cli._generate_memory(Namespace(output=tmp_path / "out", from_export=None)))
    assert not (tmp_path / "relative/local-api/db.sqlite").exists()


def _home_with_outside_targets(tmp_path: Path) -> Path:
    """基準ディレクトリと、名前の前方一致だけでは区別できない隣のディレクトリを作る。"""
    home = tmp_path / "home"
    home.mkdir()
    (tmp_path / "home-other").mkdir()
    (home / "link").symlink_to(tmp_path / "home-other")
    return home


@pytest.mark.parametrize(
    "name",
    ["../outside.json", "../home-other/conversations.json", "link/conversations.json", "a.txt"],
)
def test_基準ディレクトリ外の会話ファイルや_json以外は読み込まない(
    tmp_path: Path, name: str
) -> None:
    home = _home_with_outside_targets(tmp_path)
    rows = json.dumps([_conversation().model_dump(mode="json")])
    for target in ["outside.json", "home-other/conversations.json", "home/a.txt"]:
        (tmp_path / target).write_text(rows, encoding="utf-8")

    with pytest.raises(ValueError, match="指定できません"):
        read_export(home / name, base=home)


@pytest.mark.parametrize("name", ["../outside", "../home-other/memory", "link/memory"])
def test_基準ディレクトリ外の保存先には何も書き込まない(tmp_path: Path, name: str) -> None:
    home = _home_with_outside_targets(tmp_path)
    repository = MemoryRepository(home / name, base=home)

    with pytest.raises(ValueError, match="指定できません"):
        repository.create({"memory.md": "概要"})
    assert sorted(p.name for p in tmp_path.iterdir()) == ["home", "home-other"]
    assert list((tmp_path / "home-other").iterdir()) == []


def test_生成コマンドはホーム外の保存先を入力取得やモデル呼び出しの前に拒否する(
    tmp_path: Path, monkeypatch
) -> None:
    from argparse import Namespace

    from quri_desktop_backend.cli import _generate_memory

    home = _home_with_outside_targets(tmp_path)
    monkeypatch.setattr(Path, "home", lambda: home)
    with pytest.raises(ValueError, match="指定できません"):
        asyncio.run(
            _generate_memory(
                Namespace(output=tmp_path / "outside", from_export=home / "missing.json")
            )
        )
    assert not (tmp_path / "outside").exists()


def test_タイムゾーンのない会話JSONを入力境界で拒否する(tmp_path: Path) -> None:
    from pydantic import ValidationError

    rows = [_conversation().model_dump(mode="json")]
    rows[0]["messages"][0]["sent_at"] = "2026-01-01T00:00:00"
    path = tmp_path / "naive.json"
    path.write_text(json.dumps(rows), encoding="utf-8")
    with pytest.raises(ValidationError, match="timezone"):
        read_export(path, base=tmp_path)
