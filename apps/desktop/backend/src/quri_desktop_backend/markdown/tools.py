"""チャットの AI がテキスト教材を読み書きするツール（コードを直す Read・Edit・Write にならう）と、その使い方の指示"""

import re
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from pydantic_ai import RunContext

from quri_desktop_backend.artifact_tools import ArtifactEditor, Refused, source_lines
from quri_desktop_backend.artifacts import MARKDOWN, ArtifactRepository

# ツールの動きを画面に出すもの（learning-app が結果から教材を開く）。読むだけのツールは出さない
VISIBLE_MARKDOWN_TOOLS = (
    "write_markdown_artifact",
    "rewrite_markdown_artifact",
    "edit_markdown_artifact",
    "restore_markdown_artifact_checkpoint",
)

MARKDOWN_INSTRUCTIONS = """\
# 読む教材（テキスト）を作るとき

学ぶ人に、あとで読み返す読み物（説明、ノート、まとめ、解いてみせる例）を頼まれたら、Markdown のテキスト教材を作り、学ぶ人と話しながら直していける。スライドを頼まれたらスライドを、操作して確かめるものを頼まれたら HTML の教材を作る。その場の質問への答えは、これまでどおり回答に書く。

1. まだ分からなければ、作る前に 2 問まで聞く: 前提知識と、読んだ後にできるようになりたいこと。分かっていることは聞かない。
2. 身につけることと見出しの構成を 2〜3 行で示す。
3. 続けて read_markdown_artifact_guide で書き方を読み、原稿全体を書いて write_markdown_artifact で作る。
4. 直すときは、read_markdown_artifact で今の原稿を読んでから直す。
   - 一部を直す: edit_markdown_artifact（原稿の中の文字列を置き換える。old_string は 1 か所に決まるだけ書き、行番号は含めない）
   - 構成から変える: rewrite_markdown_artifact で全体を書き直す
   直すツールには、読んだときの content_hash（read_markdown_artifact の先頭にある）を base_hash に渡す。ツールの結果の content_hash が、次に直すときの base_hash になる。直すツールを同時に呼ばず、1 つずつ結果を見てから次を呼ぶ。
5. ツールの結果は次の会話に残らないので、artifact_id が分からなければ list_markdown_artifacts で探す（学ぶ人に ID を聞かない）。前の状態に戻して（元に戻して）と言われたら restore_markdown_artifact_checkpoint を呼ぶ。
6. 結果の status が "refused" なら何も変えておらず、理由は message にある。結果に problems があれば直す。2 回直しても残るときは、直しきれなかったことを学ぶ人に伝える。

教材の中身は教材の欄に出るので、回答に原稿を貼らない。
"""

# AI が読み直す量を抑える（HTML の教材と同じ上限。書き方にも書いてある）
_MAX_MARKDOWN_LENGTH = 300_000

_GUIDE = Path(__file__).parent / "guide.md"

_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
_BACKTICKS = re.compile(r"`+")
# 代わりの文字の中に次の ![ があればそこで止め、![ が続く行でも長さに比例する時間で読み終える
_IMAGE = re.compile(r"!\[[^\]!]*(?:!(?!\[)[^\]!]*)*\]\(\s*<?([^\s)>]*)")
_HTML_TAG = re.compile(r"</?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?/?>|<!--")


def _outside_inline_code(line: str) -> str:
    """同じ数のバッククォートで囲んだインラインのコードを除く。閉じないバッククォートは文字として残す"""
    runs = list(_BACKTICKS.finditer(line))
    # 後ろから読んで、それぞれの並びの次に来る同じ長さの並びを覚え、前から 1 度だけ読んで除く
    closing: list[int | None] = [None] * len(runs)
    later: dict[int, int] = {}
    for index in range(len(runs) - 1, -1, -1):
        length = len(runs[index].group())
        closing[index] = later.get(length)
        later[length] = index
    kept: list[str] = []
    start = 0
    index = 0
    while index < len(runs):
        end = closing[index]
        if end is None:
            index += 1
            continue
        kept.append(line[start : runs[index].start()])
        start = runs[end].end()
        index = end + 1
    kept.append(line[start:])
    return "".join(kept)


def _problems(markdown: str) -> list[str]:
    """描くときに消える画像と生の HTML を、コードの外から行ごとに拾う（目安。描く側が本当の守り）"""
    problems: list[str] = []
    fence: str | None = None
    for number, line in enumerate(source_lines(markdown), start=1):
        if match := _FENCE.match(line):
            marker = match.group(1)
            if fence is None:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence):
                fence = None
            continue
        if fence is not None:
            continue
        text = _outside_inline_code(line)
        problems += [
            f"行 {number}: 画像 {url} は読み込まれず、代わりの文字が出る（外の画像は使えない）"
            for url in _IMAGE.findall(text)
            if not url.lower().startswith("data:image/")
        ]
        problems += [
            f"行 {number}: 生の HTML（{tag}）は描かれない（Markdown で書く）"
            for tag in _HTML_TAG.findall(text)
        ]
    return problems


class MarkdownTools:
    def __init__(self, *, repo: ArtifactRepository) -> None:
        self._editor = ArtifactEditor(
            repo=repo,
            kind=MARKDOWN.name,
            inspect=self._inspect,
            noun="そのテキスト教材",
            list_tool="list_markdown_artifacts",
            read_tool="read_markdown_artifact",
        )

    async def _inspect(self, markdown: str) -> dict[str, Any]:
        """結果に足す行数と問題を返す。長すぎるときは変更せずに断る"""
        if len(markdown) > _MAX_MARKDOWN_LENGTH:
            raise Refused(
                "too_large",
                f"変更していません: 原稿が長すぎます（{len(markdown)} 文字。上限は {_MAX_MARKDOWN_LENGTH} 文字）。"
                "話題を絞るか、いくつかの教材に分けてください。",
            )
        return {"lines": len(source_lines(markdown)), "problems": _problems(markdown)}

    def read_markdown_artifact_guide(self) -> str:
        """テキスト教材の書き方（組み立て、使える書き方と使えないもの、図の書き方の読み込み方）を読む。原稿を書く前に読む。"""
        # 図の種類ごとの書き方は、使う種類だけを load_capability で読み込ませる（figure_capabilities）
        return _GUIDE.read_text(encoding="utf-8")

    def list_markdown_artifacts(self) -> str:
        """これまでに作ったテキスト教材を、新しく作った・直した順に返す（ID・題・最新のチェックポイント・行数）。"""
        return self._editor.list_summaries()

    def read_markdown_artifact(
        self, artifact_id: str, start_line: int = 1, end_line: int | None = None
    ) -> str:
        """テキスト教材の最新のチェックポイントの原稿を、行番号を付けて読む。先頭に、直すときに渡す content_hash がある。

        Args:
            artifact_id: テキスト教材の ID
            start_line: 読み始める行の番号（1 から）
            end_line: 読み終える行の番号（含む。省くと最後まで）
        """
        return self._editor.read_numbered(artifact_id, start_line, end_line)

    async def write_markdown_artifact(self, ctx: RunContext[Any], title: str, markdown: str) -> str:
        """新しいテキスト教材を作る。最初のチェックポイントとして保存する。

        Args:
            title: 教材の題
            markdown: Markdown の原稿全体
        """
        return await self._editor.create(ctx, title, markdown)

    async def rewrite_markdown_artifact(
        self, ctx: RunContext[Any], artifact_id: str, base_hash: str, markdown: str
    ) -> str:
        """テキスト教材を丸ごと書き直す（構成から変えるとき）。

        Args:
            artifact_id: テキスト教材の ID
            base_hash: 読んだときの content_hash
            markdown: 書き直した Markdown の原稿全体
        """
        return await self._editor.change(ctx, artifact_id, base_hash, lambda _: markdown)

    async def edit_markdown_artifact(
        self,
        ctx: RunContext[Any],
        artifact_id: str,
        base_hash: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> str:
        """原稿の中の文字列をそのまま置き換える。old_string が見つからないか、2 か所以上にあって replace_all でないときは変更しない。

        Args:
            artifact_id: テキスト教材の ID
            base_hash: 読んだときの content_hash
            old_string: 置き換える文字列（原稿のとおりに。read_markdown_artifact の行番号とその後のタブは含めない）
            new_string: 置き換えた後の文字列
            replace_all: すべての箇所を置き換えるか
        """
        return await self._editor.replace(
            ctx, artifact_id, base_hash, old_string, new_string, replace_all
        )

    async def restore_markdown_artifact_checkpoint(
        self, ctx: RunContext[Any], artifact_id: str, checkpoint: int
    ) -> str:
        """前のチェックポイントの原稿を、新しいチェックポイントとして保存し直す（チェックポイントの履歴は消さない）。

        Args:
            artifact_id: テキスト教材の ID
            checkpoint: 戻したいチェックポイントの番号
        """
        return await self._editor.restore(ctx, artifact_id, checkpoint)


def markdown_tools(*, repo: ArtifactRepository) -> list[Callable[..., Awaitable[str] | str]]:
    tools = MarkdownTools(repo=repo)
    return [
        tools.read_markdown_artifact_guide,
        tools.list_markdown_artifacts,
        tools.read_markdown_artifact,
        tools.write_markdown_artifact,
        tools.rewrite_markdown_artifact,
        tools.edit_markdown_artifact,
        tools.restore_markdown_artifact_checkpoint,
    ]
