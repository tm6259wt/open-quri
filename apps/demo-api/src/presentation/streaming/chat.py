"""チャットストリーミング API ルート（SSE）

matsuolab/quri の presentation/streaming/chat.py から認可チェック・course membership を除いた移植。
"""

from collections.abc import AsyncIterator
from typing import assert_never
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, status
from py_models import (
    ChatRequest,
    ContextReference1,
    ContextReference2,
    Scope1,
    Scope2,
)
from py_models import MaterialPage as ContractPage
from py_models import MaterialPassage as ContractPassage
from py_models import MaterialRegion as ContractRegion
from py_models import RootParent as ContractRootParent
from py_models import SequenceParent as ContractSequenceParent
from quri_chat_core.application.chat_stream_event import ChatEvent
from quri_chat_core.domain.errors import ScopeResolutionError
from quri_chat_core.domain.value_objects.context_reference import (
    ContextReference as DomainContextReference,
)
from quri_chat_core.domain.value_objects.context_reference import (
    MaterialReference,
    ProbingResultReference,
)
from quri_chat_core.domain.value_objects.focus_view import PageView
from quri_chat_core.domain.value_objects.message_focus import (
    MaterialPage,
    MaterialPassage,
    MaterialRegion,
    MessageFocus,
    PageBox,
)
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.parent_ref import (
    ParentRef,
    RootParent,
    SequenceParent,
)
from quri_chat_core.domain.value_objects.scope import CourseScope, LectureScope
from quri_chat_core.domain.value_objects.scope import Scope as DomainScope
from quri_chat_core.domain.value_objects.sequence_id import SequenceId
from quri_chat_core.domain.value_objects.thread_id import ThreadId
from quri_chat_presentation_adapters.sse_chat_serializer import serialize_chat_stream
from starlette.responses import StreamingResponse

from src.application.chat import ChatInput, OpenPage
from src.application.focus_reader import FocusNotFoundError
from src.presentation.rest.dependencies import (
    SINGLE_USER,
    ChatUseCaseDep,
    FocusReaderDep,
    ThreadRepoDep,
)

router = APIRouter(tags=["chat"])


def _contract_scope_to_domain(scope: Scope1 | Scope2 | None) -> DomainScope | None:
    if scope is None:
        return None
    if isinstance(scope, Scope1):
        return CourseScope(course_slug=scope.course_slug)
    return LectureScope(course_slug=scope.course_slug, lecture_slug=scope.lecture_slug)


def _contract_reference_to_domain(
    ref: ContextReference1 | ContextReference2,
) -> DomainContextReference:
    if isinstance(ref, ContextReference1):
        return MaterialReference(material_id=ref.material_id)
    return ProbingResultReference(probing_result_id=ref.probing_result_id)


def _contract_parent_to_domain(
    parent: ContractRootParent | ContractSequenceParent | None,
) -> ParentRef | None:
    if parent is None:
        return None
    if isinstance(parent, ContractRootParent):
        return RootParent()
    return SequenceParent(sequence_id=SequenceId(value=parent.sequence_id))


def _open_page(request: ChatRequest) -> MaterialPage | None:
    """画面で開いているページ。手がかりなので、1 つに決まらなければ質問を断らずに無視する"""
    if not request.location:
        return None
    materials = [s for s in request.location.segments if s.type == "material"]
    if len(materials) != 1:
        return None
    segment = materials[0]
    if not segment.id or segment.page_number is None:
        return None
    try:
        return MaterialPage(UUID(segment.id), segment.page_number)
    except ValueError:
        return None


@router.post("/v1/chat")
async def stream_chat(
    request: ChatRequest,
    use_case: ChatUseCaseDep,
    thread_repo: ThreadRepoDep,
    focus_reader: FocusReaderDep,
) -> StreamingResponse:
    """チャットストリーミングを実行する（SSE）"""
    domain_scope = _contract_scope_to_domain(request.scope.root if request.scope else None)
    domain_references: tuple[DomainContextReference, ...] = ()
    if request.references:
        domain_references = tuple(
            _contract_reference_to_domain(ref.root) for ref in request.references
        )

    domain_parent = _contract_parent_to_domain(request.parent.root if request.parent else None)

    # {type: sequence} の編集は既存スレッドが前提。{type: root} は新規スレッドの初回送信と
    # 同一の操作のため thread_id が null でも指定できる（契約 ChatRequest.parent 参照）。
    if request.thread_id is None and isinstance(domain_parent, SequenceParent):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="parent {type: sequence} requires an existing thread_id.",
        )

    # scope + 既存 thread_id の同時指定チェック
    if request.thread_id is not None and domain_scope is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Cannot set scope on existing thread. Use PATCH /v1/threads/{id} to change scope."
            ),
        )

    # 既存スレッドの存在確認と parent の検証
    scope_to_resolve = domain_scope
    if request.thread_id is not None:
        thread = await thread_repo.get_thread_by_external_id(
            ThreadId(value=request.thread_id), user_sub=SINGLE_USER
        )
        if thread is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Thread not found: {request.thread_id}",
            )
        scope_to_resolve = thread.scope

        # StreamingResponse 返却後は HTTP 404 に変えられないため、親を事前検証する。
        if isinstance(domain_parent, SequenceParent):
            ancestors = await thread_repo.get_ancestor_path(
                thread.id, domain_parent.sequence_id, SINGLE_USER
            )
            if ancestors is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Sequence not found: {domain_parent.sequence_id.value}",
                )

    # スコープ解決（ストリーミング開始前）
    try:
        resolved_scope = await use_case.resolve_scope(scope_to_resolve)
    except ScopeResolutionError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e

    focus_view = None
    if request.focus is not None:
        if focus_reader is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Passage help is disabled.",
            )
        focus = request.focus.root
        if isinstance(focus, ContractRegion):
            try:
                box = PageBox(**focus.box.model_dump())
            except ValueError as exc:
                raise HTTPException(status_code=422, detail="Region outside page.") from exc
            selection: MessageFocus = MaterialRegion(focus.material_id, focus.page_number, box)
        elif isinstance(focus, ContractPage):
            selection = MaterialPage(focus.material_id, focus.page_number)
        elif isinstance(focus, ContractPassage):
            selection = MaterialPassage(focus.material_id, focus.page_number, focus.text)
        else:
            assert_never(focus)
        try:
            focus_view = await focus_reader.read(selection)
        except FocusNotFoundError as exc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Page not found."
            ) from exc

    elif focus_reader is not None and (page := _open_page(request)):
        try:
            view = await focus_reader.read(page)
        except FocusNotFoundError:
            pass
        else:
            if isinstance(view, PageView):
                focus_view = OpenPage(view)

    input_data = ChatInput(
        user_sub=SINGLE_USER,
        thread_id=ThreadId(value=request.thread_id) if request.thread_id else None,
        message=request.message,
        resolved_scope=resolved_scope,
        references=domain_references,
        focus_view=focus_view,
        parent=domain_parent,
    )

    # assistant メッセージ UUID を事前採番（SSE と DB を貫通）
    assistant_message_id = MessageId(value=uuid4())
    message_id = str(assistant_message_id.value)
    text_part_id = str(uuid4())

    events: AsyncIterator[ChatEvent] = use_case.execute(
        input_data, assistant_message_id=assistant_message_id
    )
    return StreamingResponse(
        serialize_chat_stream(
            events,
            message_id=message_id,
            text_part_id=text_part_id,
            request_token=str(request.request_token),
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache"},
    )
