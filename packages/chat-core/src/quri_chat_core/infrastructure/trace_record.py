"""1 回の質問ぶんの、回答までの流れの記録（トレース）

受講生がツールの呼び出し・根拠の申告・回答に使った版を読み、失敗を分類したり変更の前後を
比べたりするためのもの。画面に出す思考・検索の過程（domain の Trace）とは別に、モデルが
申告した根拠とアプリが引用から外した ID、システムプロンプトの版まで含める。

ここでは記録を組み立てるだけで、ファイルや標準出力には書かない。書き出しは、エンジンに
trace_sink を渡したアプリ（demo-api など）が受け持つ。
"""

import hashlib
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic_ai.messages import ModelMessage, ModelResponse, ToolCallPart

from quri_chat_core.application.page_question_sorter import PageSortTrace
from quri_chat_core.domain.retrieval import RetrievedBlock
from quri_chat_core.domain.value_objects.focus_view import FocusView
from quri_chat_core.infrastructure.agent_run_state import (
    AgentRunState,
    AnswerType,
    RejectedBlockId,
)

# 全文は block_id からインデックスを引けば読めるので、抜粋は先頭だけにする
_EXCERPT_CHARS = 120
_SYSTEM_PROMPT_HASH_CHARS = 12


@dataclass(frozen=True)
class TraceToolResult:
    """ツール呼び出しで返ったチャンク 1 つ"""

    block_id: UUID
    title: str
    retrieval_source: Literal["keyword", "vector"]
    score: float
    visible: bool
    excerpt: str


@dataclass(frozen=True)
class TraceToolCall:
    """ツール呼び出し 1 回。results は返った順"""

    name: str
    args: Mapping[str, Any]
    results: tuple[TraceToolResult, ...]


@dataclass(frozen=True)
class DeclaredAnswerBasis:
    """モデルが record_answer_basis で申告した根拠と、アプリが引用に採った ID・外した ID"""

    answer_type: AnswerType
    declared_ids: tuple[str, ...]
    accepted_ids: tuple[UUID, ...]
    rejected: tuple[RejectedBlockId, ...]


@dataclass(frozen=True)
class TraceCitation:
    """回答の引用として画面に出したチャンク"""

    block_id: UUID
    title: str


@dataclass(frozen=True)
class TraceRecord:
    """1 回の質問ぶんの記録

    answer_basis が None なら、モデルは record_answer_basis を呼ばずに答えた。
    """

    question: str
    model: str
    system_prompt: str
    started_at: datetime
    elapsed_s: float
    tool_calls: tuple[TraceToolCall, ...]
    answer_basis: DeclaredAnswerBasis | None
    citations: tuple[TraceCitation, ...]
    answer: str
    input_tokens: int
    output_tokens: int
    focus_view: FocusView | None = None
    page_sort: PageSortTrace | None = None

    @property
    def system_prompt_sha256(self) -> str:
        """システムプロンプト全体の SHA-256 の先頭 12 文字。プロンプトの版を見分けるのに使う"""
        digest = hashlib.sha256(self.system_prompt.encode("utf-8")).hexdigest()
        return digest[:_SYSTEM_PROMPT_HASH_CHARS]


TraceSink = Callable[[TraceRecord], None]


def build_trace_record(
    *,
    question: str,
    focus_view: FocusView | None = None,
    model: str,
    system_prompt: str,
    started_at: datetime,
    elapsed_s: float,
    messages: Sequence[ModelMessage],
    state: AgentRunState,
    cited_blocks: Sequence[RetrievedBlock],
    answer: str,
    input_tokens: int,
    output_tokens: int,
    answer_basis_tool_name: str,
) -> TraceRecord:
    """エージェントの 1 回の実行から記録を組み立てる

    Args:
        messages: この実行で増えたメッセージ（履歴は含めない）
        state: 実行を終えた状態。根拠の申告と、ツール呼び出しごとに返ったチャンクを読む
        cited_blocks: 引用として画面に出したチャンク
        answer_basis_tool_name: 根拠を申告するツールの名前。ツール呼び出しの一覧からは除き、
            申告として記録する
    """
    tool_calls = tuple(
        TraceToolCall(
            name=part.tool_name,
            args=part.args_as_dict(),
            results=tuple(
                _tool_result(block) for block in state.returned_blocks.get(part.tool_call_id, [])
            ),
        )
        for message in messages
        if isinstance(message, ModelResponse)
        for part in message.parts
        if isinstance(part, ToolCallPart) and part.tool_name != answer_basis_tool_name
    )
    answer_basis = (
        DeclaredAnswerBasis(
            answer_type=state.answer_type,
            declared_ids=tuple(state.declared_block_ids),
            accepted_ids=tuple(block.block_id for block in cited_blocks),
            rejected=tuple(state.rejected_block_ids),
        )
        if state.answer_type is not None
        else None
    )
    return TraceRecord(
        question=question,
        focus_view=focus_view,
        model=model,
        system_prompt=system_prompt,
        started_at=started_at,
        elapsed_s=elapsed_s,
        tool_calls=tool_calls,
        answer_basis=answer_basis,
        citations=tuple(
            TraceCitation(block_id=block.block_id, title=block.title) for block in cited_blocks
        ),
        answer=answer,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
    )


def _tool_result(block: RetrievedBlock) -> TraceToolResult:
    return TraceToolResult(
        block_id=block.block_id,
        title=block.title,
        retrieval_source=block.retrieval_source,
        score=block.score,
        visible=block.visible,
        excerpt=block.content[:_EXCERPT_CHARS],
    )
