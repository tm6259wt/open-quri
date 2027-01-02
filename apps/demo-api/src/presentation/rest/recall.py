"""思い出したい所と、そこから作った問いの操作。"""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import JSONResponse
from py_models import (
    KeepPassageRequest,
    KeepRecallItemRequest,
    RecallDayTaken,
    RecallItem,
    RecallOverview,
    RewriteRecallItemRequest,
)
from quri_chat_core.domain.errors import MessageNotFoundError
from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.message_id import MessageId

from src.application.focus_questions import NotFocusExplanationError
from src.application.focus_reader import FocusNotFoundError
from src.application.recall import (
    Add,
    DayTakenError,
    RecallConflictError,
    RecallItemNotFoundError,
    Scheduled,
    Unwritten,
)
from src.application.recall import RecallItem as DomainItem
from src.focus_contract import focus_to_contract
from src.presentation.rest.dependencies import RecallDep

router = APIRouter(prefix="/v1", tags=["recall"])


def _contract(item: DomainItem) -> RecallItem:
    common = {
        "id": item.id,
        "title": item.title,
        "focus": focus_to_contract(item.focus),
        "counted_on": item.counted_on,
    }
    if isinstance(item.state, Scheduled):
        return RecallItem.model_validate({**common, "status": "scheduled", **asdict(item.state)})
    if isinstance(item.state, Unwritten):
        return RecallItem.model_validate({**common, "status": "unwritten", **asdict(item.state)})
    return RecallItem.model_validate({**common, "status": "writing"})


@contextmanager
def _item_errors() -> Iterator[None]:
    try:
        yield
    except RecallItemNotFoundError as exc:
        raise HTTPException(404) from exc
    except RecallConflictError as exc:
        raise HTTPException(409) from exc


@router.get("/users/me/recall", response_model_exclude_none=True)
async def overview(recall: RecallDep) -> RecallOverview:
    return RecallOverview(items=[_contract(item) for item in await recall.active()])


@router.post("/recall-items", response_model=RecallItem, response_model_exclude_none=True)
async def keep(
    request: KeepRecallItemRequest, response: Response, recall: RecallDep
) -> RecallItem | JSONResponse:
    body = request.root
    if isinstance(body, KeepPassageRequest):
        passage = body.passage
        source: MaterialPassage | MessageId = MaterialPassage(
            passage.material_id, passage.page_number, passage.text
        )
    else:
        source = MessageId(body.message_id)
    try:
        result = await recall.keep(source, body.utc_offset_minutes, body.replaces)
    except (MessageNotFoundError, NotFocusExplanationError, FocusNotFoundError) as exc:
        raise HTTPException(404) from exc
    except DayTakenError as exc:
        conflict = RecallDayTaken(
            detail="今日はすでに一つ残しています。", current=_contract(exc.current)
        )
        return JSONResponse(
            status_code=409, content=conflict.model_dump(mode="json", exclude_none=True)
        )
    if isinstance(result, Add):
        response.status_code = 201
        return _contract(result.item)
    return _contract(result)


@router.delete("/recall-items/{recall_item_id}", status_code=204)
async def remove(recall_item_id: UUID, recall: RecallDep) -> None:
    with _item_errors():
        await recall.remove(recall_item_id)


@router.post("/recall-items/{recall_item_id}/rewrite", response_model_exclude_none=True)
async def rewrite(
    recall_item_id: UUID, request: RewriteRecallItemRequest, recall: RecallDep
) -> RecallItem:
    with _item_errors():
        return _contract(await recall.rewrite(recall_item_id, request.utc_offset_minutes))


@router.post("/recall-items/{recall_item_id}/restore", response_model_exclude_none=True)
async def restore(recall_item_id: UUID, recall: RecallDep) -> RecallItem:
    with _item_errors():
        return _contract(await recall.restore(recall_item_id))


@router.put("/recall-items/{recall_item_id}/seen", status_code=204)
async def seen(recall_item_id: UUID, recall: RecallDep) -> None:
    with _item_errors():
        await recall.seen(recall_item_id)
