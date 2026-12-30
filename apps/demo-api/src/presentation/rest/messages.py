"""メッセージへのフィードバックと教材の問い。"""

import asyncio
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response, status
from py_models import MessageFeedbackRequest, PassageQuestion
from py_models import MessageFeedbackType as ContractFeedbackType
from quri_chat_core.domain.errors import InvalidFeedbackTargetError, MessageNotFoundError
from quri_chat_core.domain.value_objects.message_feedback_type import (
    MessageFeedbackType as DomainFeedbackType,
)
from quri_chat_core.domain.value_objects.message_id import MessageId

from src.application.passage_questions import NotPassageExplanationError, QuestionGenerationError
from src.application.passages import PassageNotFoundError
from src.presentation.rest.dependencies import SINGLE_USER, PassageQuestionsDep, ThreadRepoDep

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


async def _disconnected(request: Request) -> None:
    while (await request.receive())["type"] != "http.disconnect":
        pass


@router.post("/{message_id}/passage-question", response_model=PassageQuestion)
async def create_passage_question(
    message_id: UUID, request: Request, questions: PassageQuestionsDep
) -> PassageQuestion | Response:
    """選んだ文の説明に、教材の例で考える問いを付ける。"""
    if questions is None:
        raise HTTPException(404)
    result = asyncio.create_task(questions.get_or_write(MessageId(message_id)))
    disconnect = asyncio.create_task(_disconnected(request))
    try:
        await asyncio.wait((result, disconnect), return_when=asyncio.FIRST_COMPLETED)
        if not result.done():
            return Response(status_code=499)
        text = result.result()
    except (MessageNotFoundError, PassageNotFoundError) as exc:
        raise HTTPException(404) from exc
    except NotPassageExplanationError as exc:
        raise HTTPException(409) from exc
    except QuestionGenerationError as exc:
        raise HTTPException(502) from exc
    finally:
        result.cancel()
        disconnect.cancel()
        await asyncio.gather(result, disconnect, return_exceptions=True)
    return PassageQuestion(text=text) if text is not None else Response(status_code=204)
