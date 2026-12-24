"""動作確認のとき、バックエンドの Python が起動時に読み込む（PYTHONPATH に置く）

OpenAI 宛ての要求だけを、手元の代わりのサーバーへ送る。資格情報の付け方やサインインの検証など、
その手前のコードは本物のまま動かす。
"""

import os

import httpx2

_FAKES_URL = httpx2.URL(os.environ["QURI_VERIFY_FAKES_URL"])
_OPENAI_HOSTS = {"api.openai.com", "auth.openai.com"}
_real_handle = httpx2.AsyncHTTPTransport.handle_async_request
# 環境変数のプロキシを通さずに、手元のサーバーへつなぐ
_direct = httpx2.AsyncHTTPTransport()


async def _handle(self: httpx2.AsyncHTTPTransport, request: httpx2.Request) -> httpx2.Response:
    if request.url.host not in _OPENAI_HOSTS:
        return await _real_handle(self, request)
    request.url = _FAKES_URL.copy_with(raw_path=b"/openai" + request.url.raw_path)
    return await _real_handle(_direct, request)


httpx2.AsyncHTTPTransport.handle_async_request = _handle
