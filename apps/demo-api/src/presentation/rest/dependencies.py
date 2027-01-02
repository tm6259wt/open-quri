"""依存性注入ヘルパー

app.state に格納したコンポーネントを FastAPI Depends() で注入するための
アノテーション付きエイリアスを定義する。
"""

from typing import Annotated

from fastapi import Depends, Request
from quri_chat_core.domain.value_objects.user_id import UserId

from src.application.catalog import CatalogService
from src.application.chat import ChatUseCase
from src.application.focus_questions import FocusQuestions
from src.application.focus_reader import FocusReader
from src.application.recall import Recall
from src.infrastructure.repositories.thread_repository import SqliteThreadRepository

# 単一ユーザーモード: 全リクエストで固定の UserId を使用
SINGLE_USER = UserId(value="local-user")


def _thread_repo(request: Request) -> SqliteThreadRepository:
    return request.app.state.thread_repo  # type: ignore[no-any-return]


def _catalog_service(request: Request) -> CatalogService:
    return request.app.state.catalog_service  # type: ignore[no-any-return]


def _chat_use_case(request: Request) -> ChatUseCase:
    return request.app.state.chat_use_case  # type: ignore[no-any-return]


def _focus_reader(request: Request) -> FocusReader | None:
    reader: FocusReader | None = request.app.state.focus_reader
    return reader


def _focus_questions(request: Request) -> FocusQuestions | None:
    questions: FocusQuestions | None = request.app.state.focus_questions
    return questions


def _recall(request: Request) -> Recall:
    recall: Recall = request.app.state.recall
    return recall


RecallDep = Annotated[Recall, Depends(_recall)]
FocusQuestionsDep = Annotated[FocusQuestions | None, Depends(_focus_questions)]
FocusReaderDep = Annotated[FocusReader | None, Depends(_focus_reader)]
ThreadRepoDep = Annotated[SqliteThreadRepository, Depends(_thread_repo)]
CatalogServiceDep = Annotated[CatalogService, Depends(_catalog_service)]
ChatUseCaseDep = Annotated[ChatUseCase, Depends(_chat_use_case)]
