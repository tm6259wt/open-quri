"""local_api が app.state に置いた部品を、API の関数に渡す"""

from typing import Annotated

from fastapi import Depends, Request
from quri_chat_core.domain.value_objects.user_id import UserId

from quri_desktop_backend.chat.sqlite_thread_repository import SqliteThreadRepository
from quri_desktop_backend.chat.use_case import ChatUseCase

# 1 台の PC の会話は 1 人のものなので、すべての要求で同じ利用者として扱う
SINGLE_USER = UserId(value="local-user")


def _thread_repo(request: Request) -> SqliteThreadRepository:
    return request.app.state.thread_repo  # type: ignore[no-any-return]


def _chat_use_case(request: Request) -> ChatUseCase:
    return request.app.state.chat_use_case  # type: ignore[no-any-return]


ThreadRepoDep = Annotated[SqliteThreadRepository, Depends(_thread_repo)]
ChatUseCaseDep = Annotated[ChatUseCase, Depends(_chat_use_case)]
