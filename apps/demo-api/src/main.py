"""Composition Root - アプリケーションエントリーポイント"""

import asyncio
import sqlite3
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from quri_chat_core.application.chat_engine import ChatEngine
from quri_chat_core.application.focus_question_writer import FocusQuestionWriter
from quri_chat_core.application.recall_question_writer import RecallQuestionWriter
from quri_chat_core.infrastructure.agent_factory import DEFAULT_USAGE_LIMITS
from quri_chat_core.infrastructure.focus_question_writer import PydanticAIFocusQuestionWriter
from quri_chat_core.infrastructure.page_question_sorter import PydanticAIPageQuestionSorter
from quri_chat_core.infrastructure.recall_question_writer import PydanticAIRecallQuestionWriter
from quri_chat_core.retriever import build_retrieval_tool_factory
from starlette.middleware.trustedhost import TrustedHostMiddleware

from src.application.answering import Answering
from src.application.chat import ChatUseCase
from src.application.focus_questions import FocusQuestions
from src.application.recall import Recall
from src.application.recall_writing import RecallWriting
from src.config import AgentSettings, LlmProviderName
from src.infrastructure.catalog_query_service import CatalogQueryService
from src.infrastructure.chat_db import init_chat_db
from src.infrastructure.index_db import connect_index, ensure_index_embedding_model
from src.infrastructure.llm_provider import LlmProvider, create_llm_provider
from src.infrastructure.pdf_focus_reader import PdfFocusReader
from src.infrastructure.repositories.recall_repository import SqliteRecallRepository
from src.infrastructure.repositories.thread_repository import SqliteThreadRepository
from src.infrastructure.retrieval.sqlite_retriever import (
    SqliteKeywordRetriever,
    SqliteVectorRetriever,
)
from src.infrastructure.trace_log import IndexVersion, TraceLog
from src.presentation.rest.courses import router as courses_router
from src.presentation.rest.health import router as health_router
from src.presentation.rest.messages import router as messages_router
from src.presentation.rest.quiz import router as quiz_router
from src.presentation.rest.recall import router as recall_router
from src.presentation.rest.threads import router as threads_router
from src.presentation.rest.users import router as users_router
from src.presentation.streaming.chat import router as chat_router

_EXAMPLE_MODEL_NAMES: dict[LlmProviderName, str] = {
    "openai": "gpt-5.6-luna",
    "gemini": "gemini-3.5-flash-lite（Gemini API の無料枠で使える）",
    "omlx": "Muse-Glimmer-1.5-30B-MLX-4bit",
}


def validate_settings(settings: AgentSettings) -> None:
    """起動時設定検証

    Raises:
        RuntimeError: 必須設定が未設定の場合
    """
    settings.require_api_key()
    if settings.llm_provider == "omlx":
        settings.require_omlx_base_url()
    if not settings.answer_agent_model_name:
        raise RuntimeError(
            "ANSWER_AGENT_MODEL_NAME が設定されていません。\n"
            ".env ファイルに以下を設定してください:\n"
            "  ANSWER_AGENT_MODEL_NAME=<model-name>  # 例: "
            f"{_EXAMPLE_MODEL_NAMES[settings.llm_provider]}"
        )


def build_trace_log(settings: AgentSettings) -> TraceLog | None:
    """QURI_TRACE=1 のときだけ、回答までの流れを書き出す TraceLog を作る"""
    if not settings.quri_trace:
        return None
    return TraceLog(
        trace_file=Path(settings.quri_trace_file),
        # 起動時に開いた索引を、回答に使った索引の版として記録する
        index=IndexVersion.of(Path(settings.index_db_path)),
        out=sys.stdout,
    )


def create_app(
    settings: AgentSettings | None = None,
    *,
    chat_engine: ChatEngine | None = None,
    focus_question_writer: FocusQuestionWriter | None = None,
    recall_question_writer: RecallQuestionWriter | None = None,
    index_conn: sqlite3.Connection | None = None,
    llm_provider: LlmProvider | None = None,
) -> FastAPI:
    """FastAPI アプリを生成する。

    Args:
        settings: 設定。None の場合は AgentSettings() で環境変数・.env から読み込む。
        focus_question_writer: テスト用の問いの作り手。
        recall_question_writer: テスト用の思い出す問いの作り手。
        chat_engine: テスト用フェイクエンジン。None の場合は PydanticAIChatEngine を生成。
        index_conn: テスト用索引コネクション。None の場合は settings.index_db_path から接続。
        llm_provider: テスト用 LlmProvider（HTTP を差し替えたもの）。None の場合は
            settings.llm_provider から生成。説明と問いで同じモデルを使う。

    Raises:
        RuntimeError: 提供元の必須設定または ANSWER_AGENT_MODEL_NAME が未設定
        IndexNotFoundError: index.sqlite が見つからない
        IndexEmbeddingModelMismatchError: 索引の埋め込みモデルが LLM_PROVIDER の埋め込みと違う
    """
    if settings is None:
        settings = AgentSettings()

    validate_settings(settings)

    # 索引 DB 接続
    _index_conn: sqlite3.Connection
    if index_conn is not None:
        _index_conn = index_conn
    else:
        _index_conn = connect_index(Path(settings.index_db_path))  # IndexNotFoundError を伝播

    # チャット DB 初期化
    chat_conn = init_chat_db(Path(settings.chat_db_path))

    # インフラ層の構築
    catalog_service = CatalogQueryService(
        _index_conn,
        public_base_url=settings.public_base_url,
        passage_help_enabled=settings.passage_help_enabled,
    )
    thread_repo = SqliteThreadRepository(chat_conn)
    trace_log = build_trace_log(settings)

    if llm_provider is None:
        llm_provider = create_llm_provider(settings)
    model = llm_provider.create_chat_model(settings.answer_agent_model_name)
    if focus_question_writer is None:
        focus_question_writer = PydanticAIFocusQuestionWriter(
            model, trace_sink=trace_log.receive_question if trace_log else None
        )

    # エンジン構築（テスト時は注入されたエンジンを使用）
    if chat_engine is None:
        embedder = llm_provider.create_embedder()
        # IndexEmbeddingModelMismatchError を伝播（違うモデルの埋め込みでは検索が的外れになる）
        ensure_index_embedding_model(_index_conn, embedder.model)
        # ツール名・説明は matsuolab/quri の検索ツール（keyword_search_tool / material_search_tool）と同一にする
        keyword_factory = build_retrieval_tool_factory(
            SqliteKeywordRetriever(_index_conn),
            tool_name="keyword_search",
            description=(
                "Search course materials by keyword using ILIKE matching.\n\n"
                "Args:\n"
                "    query: Space-separated keywords. Wrap multi-word phrases in double quotes "
                'to keep them together, e.g. `"Fast R-CNN" perceptron "machine learning"`. '
                "Each token is matched independently with OR logic.\n"
            ),
        )
        vector_factory = build_retrieval_tool_factory(
            SqliteVectorRetriever(_index_conn, embedder),
            tool_name="vector_search",
            description=(
                "Search course materials by semantic similarity.\n\nArgs:\n    query: Search query\n"
            ),
        )
        from quri_chat_core.infrastructure.pydantic_ai_engine import PydanticAIChatEngine

        chat_engine = PydanticAIChatEngine(
            model=model,
            tool_factories=[keyword_factory, vector_factory],
            usage_limits=DEFAULT_USAGE_LIMITS,
            trace_sink=trace_log.receive if trace_log is not None else None,
        )

    # アプリケーション層の構築
    recall_enabled = settings.recall_enabled and settings.passage_help_enabled
    answering = Answering() if recall_enabled else None
    use_case = ChatUseCase(
        thread_repo,
        chat_engine,
        catalog_service,
        trace_recorder=trace_log,
        answering=answering,
        page_sorter=PydanticAIPageQuestionSorter(model) if settings.passage_help_enabled else None,
    )

    # FastAPI アプリ生成
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        task = asyncio.create_task(app.state.recall_writing.run())
        try:
            yield
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    app = FastAPI(
        title="Quri Agent API", version="0.1.0", lifespan=lifespan if recall_enabled else None
    )

    @app.exception_handler(RequestValidationError)
    async def request_validation_error_handler(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        detail = "; ".join(
            f"{'.'.join(str(part) for part in error['loc'])}: {error['msg']}"
            for error in exc.errors()
        )
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content={"detail": detail},
        )

    # DNS rebinding 対策: Host をループバックと PUBLIC_BASE_URL のホストに限る
    allowed_hosts = {"localhost", "127.0.0.1", "[::1]"}
    public_host = urlsplit(settings.public_base_url).hostname
    if public_host:
        allowed_hosts.add(public_host)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=sorted(allowed_hosts))

    # CORS 設定
    cors_origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # 静的ファイルのマウント（教材ファイル配信）
    materials_path = Path(settings.materials_dir)
    if materials_path.exists():
        app.mount(
            "/static/materials",
            StaticFiles(directory=str(materials_path)),
            name="materials",
        )

    # アプリ状態への格納
    app.state.thread_repo = thread_repo
    app.state.focus_reader = (
        PdfFocusReader(_index_conn, materials_path) if settings.passage_help_enabled else None
    )
    # 図の細かい文字を問いに使うため、説明のときより大きく描く。
    app.state.focus_questions = (
        FocusQuestions(
            thread_repo,
            PdfFocusReader(_index_conn, materials_path, long_side=2880),
            focus_question_writer,
            trace_log.complete_question if trace_log else None,
            answering=answering,
        )
        if settings.passage_help_enabled
        else None
    )
    app.state.catalog_service = catalog_service
    app.state.chat_use_case = use_case
    app.state.settings = settings
    app.state.chat_conn = chat_conn
    app.state.index_conn = _index_conn

    # ルーターの登録
    app.state.recall_enabled = recall_enabled
    if answering is not None:
        # 会話の保存と互いのトランザクションを確定しないよう、接続を分ける。
        repo = SqliteRecallRepository(init_chat_db(Path(settings.chat_db_path)))
        if recall_question_writer is None:
            recall_question_writer = PydanticAIRecallQuestionWriter(
                model, trace_sink=trace_log.receive_question if trace_log else None
            )
        app.state.recall_writing = RecallWriting(
            repo,
            thread_repo,
            app.state.focus_reader,
            recall_question_writer,
            answering,
            trace_log.complete_recall if trace_log else None,
        )
        app.state.recall = Recall(
            repo,
            thread_repo,
            app.state.focus_reader,
            catalog_service,
            lambda: datetime.now(UTC),
            app.state.recall_writing.notify,
        )
        app.include_router(recall_router)
    app.include_router(health_router)
    app.include_router(users_router)
    app.include_router(courses_router)
    app.include_router(threads_router)
    app.include_router(messages_router)
    app.include_router(quiz_router)
    app.include_router(chat_router)

    return app


# エントリーポイント（uvicorn ファクトリモード）
# 実際の起動は: uv run uvicorn "src.main:create_app" --factory --reload --port 8001
# テスト時は conftest.py で create_app(settings, chat_engine=fake, index_conn=conn) を直接呼ぶ。
