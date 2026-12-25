"""回答への評価（フィードバック）の API"""

from uuid import UUID

from fastapi import APIRouter, HTTPException, status
from py_models import MessageFeedbackRequest
from py_models import MessageFeedbackType as ContractFeedbackType
from quri_chat_core.domain.errors import InvalidFeedbackTargetError, MessageNotFoundError
from quri_chat_core.domain.value_objects.message_feedback_type import (
    MessageFeedbackType as DomainFeedbackType,
)
from quri_chat_core.domain.value_objects.message_id import MessageId

from quri_desktop_backend.chat.dependencies import SINGLE_USER, ThreadRepoDep

router = APIRouter(prefix="/v1/messages", tags=["chat"])


def _contract_feedback_to_domain(feedback: ContractFeedbackType) -> DomainFeedbackType:
    return DomainFeedbackType(feedback.value)


@router.put("/{message_id}/feedback", status_code=status.HTTP_204_NO_CONTENT)
async def set_message_feedback(
    message_id: UUID,
    request: MessageFeedbackRequest,
    repo: ThreadRepoDep,
) -> None:
    """アシスタントメッセージに Good / Bad フィードバックを付与・上書きする"""
    msg = await repo.get_message_owned_by(MessageId(value=message_id), SINGLE_USER)
    if msg is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Message not found: {message_id}",
        )
    try:
        updated = msg.with_feedback(_contract_feedback_to_domain(request.type))
    except InvalidFeedbackTargetError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    try:
        await repo.save_message(updated, SINGLE_USER)
    except MessageNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e


@router.delete("/{message_id}/feedback", status_code=status.HTTP_204_NO_CONTENT)
async def clear_message_feedback(
    message_id: UUID,
    repo: ThreadRepoDep,
) -> None:
    """アシスタントメッセージのフィードバックを解除する（未登録でも 204）"""
    msg = await repo.get_message_owned_by(MessageId(value=message_id), SINGLE_USER)
    if msg is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Message not found: {message_id}",
        )
    try:
        updated = msg.clear_feedback()
    except InvalidFeedbackTargetError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    try:
        await repo.save_message(updated, SINGLE_USER)
    except MessageNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
