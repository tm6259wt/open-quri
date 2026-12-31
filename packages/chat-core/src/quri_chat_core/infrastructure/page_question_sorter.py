"""表示中のページについての質問かをモデルに聞く。"""

from pydantic_ai import Agent
from pydantic_ai.models import Model
from pydantic_ai.settings import ModelSettings

from quri_chat_core.application.page_question_sorter import PageSortResult
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.value_objects.focus_view import PageView

SORT_RULES = """You sort messages. A student reads a slide next to a chat and typed a message into the chat. Decide whether the message is about the slide that is open.
PAGE: the message points at something in front of the student (such as このページ, このスライド, この画面, この図, この表, この式, ここ, これ, 上の, 右の, 2 つ目), or it names no topic of its own (such as 要約して, 難しい, なんで？) and there is no earlier talk that it could continue.
OTHER: the message names its own topic and makes sense without the slide, even when the slide is about the same topic. It asks about the whole lecture (この講義, 今回, 第 3 回), another part of the course, programming or daily life, or it only thanks or greets.
When [Earlier talk] is given, それ, その, もう少し and 例 point to that talk: OTHER, unless that talk was about this slide.
Reply with one word, PAGE or OTHER."""


def _earlier_message(message: Message) -> str:
    page = f" (about p.{message.focus.page_number})" if message.focus else ""
    return f"{message.role.value}{page}: {message.content[:200]}"


class PydanticAIPageQuestionSorter:
    def __init__(self, model: Model):
        self._agent: Agent[None, str] = Agent(
            model,
            instructions=SORT_RULES,
            retries=0,
            model_settings=ModelSettings(thinking=False, max_tokens=400, max_retries=0),
        )

    async def sort(
        self, view: PageView, message: str, history: tuple[Message, ...]
    ) -> PageSortResult:
        text = " ".join(view.pages[0].text.split())[:500]
        last = "\n".join(_earlier_message(m) for m in history[-2:])
        prompt = (
            f"[Open slide]\n{view.material_title} p.{view.page.page_number}\n{text}\n\n"
            + (f"[Earlier talk]\n{last}\n\n" if last else "")
            + f"[Message]\n{message}"
        )
        result = await self._agent.run(prompt)
        return PageSortResult(
            "page" if result.output.strip().upper() in {"PAGE", "PAGE."} else "other",
            result.usage.input_tokens,
            result.usage.output_tokens,
        )
