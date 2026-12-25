"""未処理の会話差分だけを取り込み、メモリと処理済み範囲を一緒に保存する。"""

import asyncio
import hashlib
import os

from pydantic_ai.models import Model
from pydantic_ai.usage import RunUsage

from quri_desktop_backend.file_lock import try_lock
from quri_desktop_backend.memory import GeneratedMemory, MemoryLimits
from quri_desktop_backend.memory_increment import generate_increment
from quri_desktop_backend.memory_models import MemoryConversation, ProcessedThread
from quri_desktop_backend.memory_store import MemoryRepository, MemorySnapshot

_DEFAULT_LIMITS = MemoryLimits()
# Windows には O_NOFOLLOW がない
_LOCK_FLAGS = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _change_start(old: ProcessedThread | None, current: ProcessedThread) -> int:
    if old is None:
        return 0
    for start, (before, after) in enumerate(zip(old.messages, current.messages)):
        if before != after:
            return start
    return min(len(old.messages), len(current.messages))


def _close_opened_lock(opening: asyncio.Future[int]) -> None:
    if not opening.cancelled() and opening.exception() is None:
        os.close(opening.result())


async def update_memory(
    conversations: tuple[MemoryConversation, ...],
    *,
    repository: MemoryRepository,
    model: Model,
    limits: MemoryLimits = _DEFAULT_LIMITS,
) -> tuple[GeneratedMemory, bool]:
    """呼出側が指定したスレッドだけを処理する。未指定の過去会話は削除扱いにしない。"""
    destination = repository.destination
    lock = destination.with_name(f".{destination.name}.update-lock")
    opening = asyncio.get_running_loop().run_in_executor(None, os.open, lock, _LOCK_FLAGS, 0o600)
    try:
        descriptor = await asyncio.shield(opening)
    except asyncio.CancelledError:
        # 作成待ちのキャンセル後も、遅れて返るFDを取りこぼさず解放する。
        opening.add_done_callback(_close_opened_lock)
        raise
    try:
        try:
            try_lock(descriptor)
        except BlockingIOError:
            raise FileExistsError("別のメモリ更新が実行中です。") from None
        previous = repository.get()
        processed = dict(previous.processing or {})
        if len({c.external_id for c in conversations}) != len(conversations):
            raise ValueError("スレッドIDが重複しています。")
        changes = []
        for conversation in conversations:
            key = str(conversation.external_id)
            current = ProcessedThread(
                title=_hash(conversation.title),
                messages=tuple(_hash(m.model_dump_json()) for m in conversation.messages),
            )
            old = processed.get(key)
            if old == current:
                continue
            start = _change_start(old, current)
            changes.append(
                {
                    "external_id": key,
                    "title": conversation.title,
                    "start": start,
                    "revised": old is not None and start < len(old.messages),
                    "context": [
                        m.model_dump(mode="json")
                        for m in conversation.messages[max(0, start - 2) : start]
                    ],
                    "messages": [m.model_dump(mode="json") for m in conversation.messages[start:]],
                }
            )
            processed[key] = current
        markdown = previous.markdown
        if not changes:
            return GeneratedMemory(markdown, RunUsage()), False
        generated = await generate_increment(changes, previous=markdown, model=model, limits=limits)
        repository.replace(
            MemorySnapshot.from_markdown(generated.files, processing=processed), previous=previous
        )
        return generated, generated.files != markdown
    finally:
        os.close(descriptor)
