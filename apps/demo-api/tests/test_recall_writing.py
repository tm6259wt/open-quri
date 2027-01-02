import asyncio

import pytest

from src.application.answering import Answering


async def test_最後の説明から三秒たつ前に続きの問いが来たら待ち直す(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loop = asyncio.get_running_loop()
    now = loop.time()
    monkeypatch.setattr(loop, "time", lambda: now)
    answering = Answering()
    with answering.hold():
        waiting = asyncio.create_task(answering.wait_until_quiet(3))
        with answering.hold():
            await asyncio.sleep(0)
        now += 4
        await asyncio.sleep(0)
        assert not waiting.done()
    now += 2
    await asyncio.sleep(0)
    assert not waiting.done()
    with answering.hold():
        now += 4
        await asyncio.sleep(0)
        assert not waiting.done()
    now += 2
    await asyncio.sleep(0)
    assert not waiting.done()
    now += 1
    await waiting
