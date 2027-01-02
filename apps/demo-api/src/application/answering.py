"""説明とその後の問いを待つ人がいる間、手元のモデルを空ける。"""

import asyncio
from collections.abc import Iterator
from contextlib import contextmanager


class Answering:
    def __init__(self) -> None:
        self._count = 0
        self._idle = asyncio.Event()
        self._idle.set()
        self._since: float | None = None
        self._started: asyncio.Future[None] | None = None

    @contextmanager
    def hold(self) -> Iterator[None]:
        self._count += 1
        self._idle.clear()
        if self._started is not None:
            self._started.set_result(None)
            self._started = None
        try:
            yield
        finally:
            self._count -= 1
            if not self._count:
                self._since = asyncio.get_running_loop().time()
                self._idle.set()

    async def wait_until_quiet(self, seconds: float) -> asyncio.Future[None]:
        """最後の回答から指定の時間が過ぎたら、次の質問を知らせる印を返す。"""
        loop = asyncio.get_running_loop()
        if self._since is None:
            self._since = loop.time()
        while True:
            await self._idle.wait()
            remaining = self._since + seconds - loop.time()
            if remaining <= 0 and not self._count:
                if self._started is None:
                    self._started = loop.create_future()
                return self._started
            await asyncio.sleep(max(remaining, 0))
