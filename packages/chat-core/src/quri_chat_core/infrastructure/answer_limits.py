"""1 回答ごとにツールの呼び出しとモデルへの要求を制限する。

回答根拠の申告は引用に必要なので、上限に数えない。
図の種類は別枠で 2 つまで読み込める。読み込みだけの往復はモデルへの要求に数えない。
ツールの上限を超えたら実行を断って回答を促し、モデルへの要求の上限で実行を止める。
"""

import dataclasses
import logging
from dataclasses import dataclass, field
from typing import Any

from pydantic_ai import RunContext
from pydantic_ai.capabilities import AbstractCapability
from pydantic_ai.capabilities.abstract import ValidatedToolArgs
from pydantic_ai.exceptions import SkipToolExecution, UsageLimitExceeded
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    ToolCallPart,
    ToolReturnPart,
)
from pydantic_ai.models import ModelRequestContext
from pydantic_ai.tools import ToolDefinition
from pydantic_ai.usage import UsageLimits

from quri_chat_core.infrastructure.capability_load_guard import LOAD_CAPABILITY, logged_id
from quri_chat_core.infrastructure.figure_instructions import FIGURE_CAPABILITY_PREFIX

logger = logging.getLogger(__name__)

_MAX_FIGURE_LOADS = 2
# 断った読み込みの後にも、文章で答えを続けるための要求が 1 回いる
_FIGURE_REQUEST_ALLOWANCE = _MAX_FIGURE_LOADS + 1


@dataclass
class AnswerLimits(AbstractCapability[Any]):
    """上限をまたぐ一連の呼び出しも、上限に収まる分は実行する"""

    limits: UsageLimits
    answer_basis_tool_name: str
    _count: int = field(default=0, init=False)
    _over_limit: set[str] = field(default_factory=set, init=False)

    async def for_run(self, _ctx: RunContext[Any]) -> "AnswerLimits":
        """同じエンジンで並行して答えても、回数は回答ごとに数える"""
        return dataclasses.replace(self)

    def run_limits(self) -> UsageLimits:
        """agent.run に渡す上限。ツールの回数はこの capability が数え、要求は図の読み込みの分を足す"""
        request_limit = self.limits.request_limit
        return dataclasses.replace(
            self.limits,
            request_limit=None
            if request_limit is None
            else request_limit + _FIGURE_REQUEST_ALLOWANCE,
            tool_calls_limit=None,
        )

    async def before_model_request(
        self, ctx: RunContext[Any], request_context: ModelRequestContext
    ) -> ModelRequestContext:
        self._over_limit.clear()
        limit = self.limits.request_limit
        added = min(_figure_load_responses(ctx.messages), _FIGURE_REQUEST_ALLOWANCE)
        if limit is not None and ctx.usage.requests >= limit + added:
            raise UsageLimitExceeded(f"The next request would exceed the request_limit of {limit}")
        return request_context

    async def after_tool_validate(
        self,
        ctx: RunContext[Any],  # noqa: ARG002 -- フックの呼び出しの形
        *,
        call: ToolCallPart,
        tool_def: ToolDefinition,  # noqa: ARG002 -- フックの呼び出しの形
        args: ValidatedToolArgs,
    ) -> ValidatedToolArgs:
        # 並行実行の前に、引数の検証を通った順に上限までの枠を割り当てる。
        limit = self.limits.tool_calls_limit
        if limit is None or call.tool_name == self.answer_basis_tool_name or is_figure_load(call):
            return args
        self._count += 1
        if self._count > limit:
            self._over_limit.add(call.tool_call_id)
        return args

    async def before_tool_execute(
        self,
        ctx: RunContext[Any],
        *,
        call: ToolCallPart,
        tool_def: ToolDefinition,  # noqa: ARG002 -- フックの呼び出しの形
        args: ValidatedToolArgs,
    ) -> ValidatedToolArgs:
        if is_figure_load(call):
            load_ids = [
                item.tool_call_id for item in _tool_calls(ctx.messages) if is_figure_load(item)
            ]
            refused = _refused(ctx.messages)
            loaded_before = [
                load_id
                for load_id in load_ids[: load_ids.index(call.tool_call_id)]
                if load_id not in refused
            ]
            if len(loaded_before) >= _MAX_FIGURE_LOADS:
                capability_id = str(call.args_as_dict().get("id", ""))
                # 図が書かれずに終わるので、図の見直しの結果と同じ形でログに残す
                logger.info(
                    "図の種類の読み込み: outcome=over_limit, capability_id=%r",
                    logged_id(capability_id),
                )
                raise SkipToolExecution(_refusal(capability_id))
            return args

        if call.tool_call_id in self._over_limit:
            logger.info("ツールの呼び出し: outcome=over_limit, tool_name=%s", call.tool_name)
            raise SkipToolExecution(
                "This call was not executed because the tool call limit for this answer was reached. "
                "This is not a search failure. Finish the answer now using the results you already "
                f"have. Do not call any more tools except {self.answer_basis_tool_name} if still needed."
            )
        return args


def _refusal(capability_id: str) -> str:
    return (
        f"Not loaded: at most {_MAX_FIGURE_LOADS} figure kinds can be loaded in one answer. "
        f"Do not write a figure for `{capability_id}`; finish the answer with text and "
        "the figure kinds already loaded."
    )


def _returns(messages: list[ModelMessage]) -> dict[str, ToolReturnPart]:
    """実行した呼び出しの結果。

    引数の誤りなどでやり直させた呼び出しも、結果（outcome="retried"）として残るので除く。
    """
    return {
        part.tool_call_id: part
        for message in messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if isinstance(part, ToolReturnPart) and part.outcome != "retried"
    }


def _refused(messages: list[ModelMessage]) -> set[str]:
    """読み込みを断った呼び出し（結果が書き方ではなく、断りの文）"""
    return {
        tool_call_id
        for tool_call_id, part in _returns(messages).items()
        if part.tool_name == LOAD_CAPABILITY and isinstance(part.content, str)
    }


def _tool_calls(messages: list[ModelMessage]) -> list[ToolCallPart]:
    """pydantic-ai と同じく、実行した呼び出しと、いま実行する応答の呼び出しをまとめて数える。引数の誤りなどで実行しなかった呼び出しは数えない"""
    returned = _returns(messages)
    current = messages[-1] if messages and isinstance(messages[-1], ModelResponse) else None
    return [
        part
        for message in messages
        if isinstance(message, ModelResponse)
        for part in message.parts
        if isinstance(part, ToolCallPart) and (message is current or part.tool_call_id in returned)
    ]


def _figure_load_responses(messages: list[ModelMessage]) -> int:
    """図の種類の読み込みだけをした応答の数。この応答の分だけ、モデルへの要求が増える

    同じ応答でほかのツールも呼んだときは、そのツールのためにも次の要求がいるので数えない。
    """
    counted = {call.tool_call_id for call in _tool_calls(messages)}
    responses = 0
    for message in messages:
        if not isinstance(message, ModelResponse):
            continue
        calls = [
            part
            for part in message.parts
            if isinstance(part, ToolCallPart) and part.tool_call_id in counted
        ]
        if calls and all(is_figure_load(call) for call in calls):
            responses += 1
    return responses


def is_figure_load(part: ToolCallPart) -> bool:
    if part.tool_name != LOAD_CAPABILITY:
        return False
    try:
        capability_id = part.args_as_dict().get("id")
    except ValueError:
        return False
    return str(capability_id).startswith(FIGURE_CAPABILITY_PREFIX)
