"""ローカルで処理する API（チャット・スレッド・メッセージ）を、ポートを開かずに処理する

learning-app の契約どおりのチャット・スレッド・フィードバックの API（chat/）を、利用者の接続（ChatGPT のプランか
OpenAI の API キー）のモデルと組み合わせる。会話とプロジェクトは、デスクトップ版の SQLite（data_dir の db.sqlite）に保存する。
Electron のメインプロセスが app:// で受けた要求を標準入出力で渡し、この FastAPI に ASGI で直接流す。

講座・講義の名前（回答の前提として AI に伝える）はクラウドの Quri にあるため、メインプロセスにクラウドへの GET を
頼んで取得する（クラウドのトークンはメインプロセスだけが持つ）。教材検索は、クラウドに検索の API がまだないので使わない。
"""

import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from functools import partial
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic_ai.exceptions import ModelAPIError
from pydantic_ai.models import Model
from pydantic_ai.usage import UsageLimits
from quri_chat_core.application.chat_engine import ChatEngine
from quri_chat_core.application.chat_engine_event import ChatEngineEvent
from quri_chat_core.application.chat_stream_event import (
    ChatEvent,
    ChatGPTPlanLimitExceededError,
    StreamCompleted,
    ThreadConfirmed,
)
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.errors import ScopeResolutionError
from quri_chat_core.domain.value_objects.focus_view import FocusView
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.resolved_scope import ResolvedScope
from quri_chat_core.domain.value_objects.scope import LectureScope, Scope
from quri_chat_core.domain.value_objects.thread_id import ThreadId
from quri_chat_core.infrastructure.pydantic_ai_engine import PydanticAIChatEngine

from quri_desktop_backend.ai_connection import plan_limit_exceeded
from quri_desktop_backend.artifacts import (
    HTML,
    MARKDOWN,
    SLIDES,
    ArtifactReader,
    artifacts_router,
)
from quri_desktop_backend.chat.dependencies import SINGLE_USER
from quri_desktop_backend.chat.messages_api import router as messages_router
from quri_desktop_backend.chat.sqlite_thread_repository import SqliteThreadRepository
from quri_desktop_backend.chat.stream_api import router as chat_router
from quri_desktop_backend.chat.threads_api import router as threads_router
from quri_desktop_backend.chat.use_case import ChatInput, ChatUseCase
from quri_desktop_backend.html.tools import HTML_INSTRUCTIONS, VISIBLE_HTML_TOOLS, html_tools
from quri_desktop_backend.local_files.folders import LocalFolders
from quri_desktop_backend.local_files.tools import LOCAL_FILES_INSTRUCTIONS, local_file_tools
from quri_desktop_backend.markdown.tools import (
    MARKDOWN_INSTRUCTIONS,
    VISIBLE_MARKDOWN_TOOLS,
    markdown_tools,
)
from quri_desktop_backend.memory_background import MemoryAfterResponse, MemoryJobs, record_delivery
from quri_desktop_backend.memory_source import read_repository
from quri_desktop_backend.memory_store import MemoryRepository
from quri_desktop_backend.memory_update import update_memory
from quri_desktop_backend.project.api import router as projects_router
from quri_desktop_backend.project.proposals import ProposalRepository
from quri_desktop_backend.project.proposals_api import router as proposals_router
from quri_desktop_backend.project.repository import ProjectRepository
from quri_desktop_backend.project.tools import (
    PROJECT_INSTRUCTIONS,
    VISIBLE_PROJECT_TOOLS,
    project_tools,
)
from quri_desktop_backend.slides.tools import (
    SLIDES_INSTRUCTIONS,
    VISIBLE_SLIDE_TOOLS,
    Check,
    slide_tools,
)
from quri_desktop_backend.storage.database import open_database

logger = logging.getLogger(__name__)

# メインプロセスにクラウドへの GET を頼む関数。パスを渡すと JSON（見つからなければ None）を返す
CloudGet = Callable[[str], Awaitable[dict[str, Any] | None]]

# AI に渡すツール
Tool = Callable[..., Awaitable[str] | str]


class CloudScopeResolver:
    """講座・講義の slug を、クラウドの Quri の名前に解決する（chat の ScopeResolver）"""

    def __init__(self, cloud_get: CloudGet) -> None:
        self._cloud_get = cloud_get

    async def resolve_scope(self, scope: Scope | None) -> ResolvedScope | None:
        if scope is None:
            return None
        course = await self._cloud_get(f"/v1/courses/{scope.course_slug}")
        if course is None:
            raise ScopeResolutionError("コース", scope.course_slug)
        if not isinstance(scope, LectureScope):
            return ResolvedScope(course_slug=scope.course_slug, course_name=course["title"])
        lecture = await self._cloud_get(
            f"/v1/courses/{scope.course_slug}/lectures/{scope.lecture_slug}"
        )
        if lecture is None:
            raise ScopeResolutionError("講義", scope.lecture_slug)
        return ResolvedScope(
            course_slug=scope.course_slug,
            course_name=course["title"],
            lecture_slug=scope.lecture_slug,
            lecture_name=lecture["title"],
        )


# スライドは 1 回の返事でツールを何度も使い、Web 版の上限（ツール 6 回）では書いてから問題を直す途中で止まる
USAGE_LIMITS = UsageLimits(request_limit=30, tool_calls_limit=24)


def create_chat_engine(
    model: Model, *, shared_tools: Sequence[Tool], project_tools: Sequence[Tool]
) -> PydanticAIChatEngine:
    return PydanticAIChatEngine(
        model=model,
        usage_limits=USAGE_LIMITS,
        extra_tools=[*project_tools, *shared_tools],
        visible_tool_names=(
            *VISIBLE_PROJECT_TOOLS,
            *VISIBLE_SLIDE_TOOLS,
            *VISIBLE_HTML_TOOLS,
            *VISIBLE_MARKDOWN_TOOLS,
        ),
        extra_instructions=(
            f"{PROJECT_INSTRUCTIONS}\n"
            f"{SLIDES_INSTRUCTIONS}\n{HTML_INSTRUCTIONS}\n{MARKDOWN_INSTRUCTIONS}\n"
            f"{LOCAL_FILES_INSTRUCTIONS}"
        ),
        # スライドとテキスト教材の図の種類の書き方。Web 版の回答の図と同じものを、使う種類だけ読み込ませる
        figure_kinds_enabled=True,
    )


def _log_plan_limit(error: ModelAPIError) -> None:
    """断られ方は文書にないので、見分け方を直せるようにコードと項目の名前を残す。値は利用者の情報を含みうるので残さない"""
    logger.warning(
        "ChatGPT のプランの利用上限に達しました: in_stream=%s, code=%s, type=%s, keys=%s",
        error.in_stream,
        error.provider_error_code,
        error.provider_error_type,
        sorted(error.body) if isinstance(error.body, dict) else None,
    )


class ConnectedChatEngine:
    """質問を受けたときの AI への接続で答える（ChatEngine）

    接続は設定画面でいつでも替わるので、起動したときのモデルに固定しない。
    """

    def __init__(
        self,
        current_model: Callable[[], Awaitable[Model]],
        create_engine: Callable[[Model], ChatEngine],
        on_failure: Callable[[Model, Exception], Awaitable[None]],
    ) -> None:
        self._current_model = current_model
        self._create_engine = create_engine
        self._on_failure = on_failure

    async def stream_response(
        self,
        message: str,
        history: tuple[Message, ...],
        resolved_scope: ResolvedScope | None = None,
        focus_view: FocusView | None = None,
    ) -> AsyncIterator[ChatEngineEvent]:
        model = await self._current_model()
        engine = self._create_engine(model)
        try:
            async for event in engine.stream_response(
                message,
                history,
                resolved_scope=resolved_scope,
                # focus_view を受け取らないエンジン（テストの代役など）も動くように、あるときだけ渡す
                **({"focus_view": focus_view} if focus_view else {}),
            ):
                yield event
        except Exception as error:
            # 接続が切れたことは画面まで届かない（SSE の契約にない）ので、ここで確かめてもらう
            await self._on_failure(model, error)
            if plan_limit_exceeded(error):
                _log_plan_limit(error)
                raise ChatGPTPlanLimitExceededError from error
            raise


class MemoryChatUseCase(ChatUseCase):
    async def execute(
        self, input_data: ChatInput, *, assistant_message_id: MessageId
    ) -> AsyncIterator[ChatEvent]:
        thread_id = None
        async for event in super().execute(input_data, assistant_message_id=assistant_message_id):
            if isinstance(event, ThreadConfirmed):
                thread_id = event.thread_id.value
            if isinstance(event, StreamCompleted) and thread_id is not None:
                record_delivery(thread_id, event.sequence_id.value)
            yield event


def create_local_api(
    *,
    data_dir: Path,
    current_model: Callable[[], Awaitable[Model]],
    on_answer_failure: Callable[[Model, Exception], Awaitable[None]],
    cloud_get: CloudGet,
    slide_check: Check,
    html_check: Check,
    local_folders: LocalFolders,
    memory_destination: Path | None = None,
) -> FastAPI:
    data_dir.mkdir(parents=True, exist_ok=True)
    db_path = data_dir / "db.sqlite"
    thread_repo = SqliteThreadRepository(open_database(db_path))
    project_repo = ProjectRepository(open_database(db_path))
    proposal_repo = ProposalRepository(open_database(db_path))
    # 読む API はすべての種類を読み、AI のツールは種類ごとに読み書きする
    artifact_reader = ArtifactReader(data_dir / "artifacts")
    # 同じ教材への直しを 1 つずつにするロックをツールが持つので、教材のツールは会話ごとに作らず共有する
    shared_tools: list[Tool] = [
        *slide_tools(repo=artifact_reader.of(SLIDES), check=slide_check),
        *html_tools(repo=artifact_reader.of(HTML), check=html_check),
        *markdown_tools(repo=artifact_reader.of(MARKDOWN)),
        *local_file_tools(folders=local_folders),
    ]

    def engine_for(thread_id: ThreadId) -> ChatEngine:
        return ConnectedChatEngine(
            current_model,
            partial(
                create_chat_engine,
                shared_tools=shared_tools,
                project_tools=project_tools(
                    repo=project_repo, proposals=proposal_repo, thread_id=thread_id
                ),
            ),
            on_answer_failure,
        )

    app = FastAPI(title="Quri Desktop local API")

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
        detail = "; ".join(
            f"{'.'.join(str(part) for part in error['loc'])}: {error['msg']}"
            for error in exc.errors()
        )
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, content={"detail": detail}
        )

    app.state.thread_repo = thread_repo
    use_case = ChatUseCase if memory_destination is None else MemoryChatUseCase
    app.state.chat_use_case = use_case(thread_repo, engine_for, CloudScopeResolver(cloud_get))
    if memory_destination is not None:
        memory_repository = MemoryRepository(memory_destination, base=Path.home())

        async def process(thread_id, revision):
            conversations = await read_repository(thread_repo, SINGLE_USER, thread_ids=(thread_id,))
            if not jobs.current(thread_id, revision):
                return False
            await update_memory(
                conversations, repository=memory_repository, model=await current_model()
            )

            return True

        jobs = MemoryJobs(db_path, process=process)
        app.state.memory_jobs = jobs
        app.add_middleware(MemoryAfterResponse, jobs=jobs)
    app.include_router(threads_router)
    app.include_router(messages_router)
    app.include_router(chat_router)
    app.state.artifact_reader = artifact_reader
    app.include_router(artifacts_router)
    app.state.project_repo = project_repo
    app.include_router(projects_router)
    app.state.proposal_repo = proposal_repo
    app.include_router(proposals_router)
    return app
