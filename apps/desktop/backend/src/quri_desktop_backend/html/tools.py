"""チャットの AI が HTML の教材を読み書きするツール（コードを直す Read・Edit・Write にならう）と、その使い方の指示"""

from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from pydantic_ai import RunContext

from quri_desktop_backend.artifact_tools import ArtifactEditor, Refused, source_lines
from quri_desktop_backend.artifacts import HTML, ArtifactRepository

# HTML をメインプロセスに囲って描き、確かめてもらう（server.HTML_CHECK の CheckBridge.check）
Check = Callable[[str], Awaitable[dict[str, Any]]]

# ツールの動きを画面に出すもの（learning-app が結果から教材を開く）。読むだけのツールは出さない
VISIBLE_HTML_TOOLS = (
    "write_html_artifact",
    "rewrite_html_artifact",
    "edit_html_artifact",
    "restore_html_artifact_checkpoint",
)

HTML_INSTRUCTIONS = """\
# 操作できる教材（HTML）を作るとき

学ぶ人に、操作して確かめられるもの（操作できる教材、シミュレーション、ゲーム、診断、クイズ）を頼まれたら、1 つの HTML ファイルの教材を作り、学ぶ人と話しながら直していける。スライドを頼まれたときは、これまでどおりスライドを作る。

1. まだ分からなければ、作る前に 2 問まで聞く: 前提知識と、できるようになりたいこと。分かっていることは聞かない。
2. 身につけることと、学ぶ人が何を操作して何を確かめるかを 2〜3 行で示す。
3. 続けて read_html_artifact_guide で作り方を読み、HTML 全体を書いて write_html_artifact で作る。
4. 直すときは、read_html_artifact で今の原稿を読んでから直す。
   - 一部を直す: edit_html_artifact（原稿の中の文字列を置き換える。old_string は 1 か所に決まるだけ書き、行番号は含めない）
   - 作りから変える: rewrite_html_artifact で全体を書き直す
   直すツールには、読んだときの content_hash（read_html_artifact の先頭にある）を base_hash に渡す。ツールの結果の content_hash が、次に直すときの base_hash になる。直すツールを同時に呼ばず、1 つずつ結果を見てから次を呼ぶ。
5. ツールの結果は次の会話に残らないので、artifact_id が分からなければ list_html_artifacts で探す（学ぶ人に ID を聞かない）。前の状態に戻して（元に戻して）と言われたら restore_html_artifact_checkpoint を呼ぶ。
6. 結果の status が "refused" なら何も変えておらず、理由は message にある。結果に problems があれば直す。2 回直しても残るときは、直しきれなかったことを学ぶ人に伝える。

教材の中身は教材の欄に出るので、回答に HTML を貼らない。
"""

# 描いて確かめる時間と、AI が読み直す量を抑える（作り方にも書いてある上限）
_MAX_HTML_LENGTH = 300_000

_GUIDE = Path(__file__).parent / "guide.md"


def _problems(report: dict[str, Any]) -> list[str]:
    problems = [f"スクリプトのエラー: {error}" for error in report.get("errors", [])]
    problems += [
        f"外から読み込もうとして止められた: {load}（外部の読み込みは使えない）"
        for load in report.get("blocked", [])
    ]
    if report.get("textLength") == 0:
        problems.append("何も表示されていない")
    if report.get("overflowsWidth"):
        problems.append("幅 360px で横にはみ出している（教材の欄は狭くなることがある）")
    if report.get("interactive") == 0:
        problems.append("操作できる部品（ボタンや入力欄）がない")
    return problems


class HtmlTools:
    def __init__(self, *, repo: ArtifactRepository, check: Check) -> None:
        self._check = check
        self._editor = ArtifactEditor(
            repo=repo,
            kind=HTML.name,
            inspect=self._inspect,
            noun="その HTML の教材",
            list_tool="list_html_artifacts",
            read_tool="read_html_artifact",
        )

    async def _inspect(self, html: str) -> dict[str, Any]:
        """メインプロセスで囲って描いて確かめ、結果に足す行数と問題を返す。確かめられないときは変更せずに断る"""
        if len(html) > _MAX_HTML_LENGTH:
            raise Refused(
                "too_large",
                f"変更していません: HTML が長すぎます（{len(html)} 文字。上限は {_MAX_HTML_LENGTH} 文字）。"
                "説明や部品を絞るか、繰り返す部分を JavaScript で作るなどして短くしてください。",
            )
        try:
            report = await self._check(html)
        # メインプロセスが確かめられなかった・時間切れ（CheckBridge）
        except (RuntimeError, TimeoutError) as error:
            raise Refused(
                "check_failed",
                f"変更していません: HTML の教材を描いて確かめられませんでした（{error}）。少し待ってから、もう一度呼んでください。",
            ) from error
        return {
            "lines": len(source_lines(html)),
            # ボタンを 1 回ずつ押すだけでは活動を終えられない教材もあるので、問題にはせず検証で数えるために返す
            "reported": bool(report.get("reported")),
            "problems": _problems(report),
        }

    def read_html_artifact_guide(self) -> str:
        """HTML の教材の作り方（使えないもの、見た目、学びの組み立て、結果の知らせ方）を読む。HTML を書く前に読む。"""
        return _GUIDE.read_text(encoding="utf-8")

    def list_html_artifacts(self) -> str:
        """これまでに作った HTML の教材を、新しく作った・直した順に返す（ID・題・最新のチェックポイント・行数）。"""
        return self._editor.list_summaries()

    def read_html_artifact(
        self, artifact_id: str, start_line: int = 1, end_line: int | None = None
    ) -> str:
        """HTML の教材の最新のチェックポイントの原稿を、行番号を付けて読む。先頭に、直すときに渡す content_hash がある。

        Args:
            artifact_id: HTML の教材の ID
            start_line: 読み始める行の番号（1 から）
            end_line: 読み終える行の番号（含む。省くと最後まで）
        """
        return self._editor.read_numbered(artifact_id, start_line, end_line)

    async def write_html_artifact(self, ctx: RunContext[Any], title: str, html: str) -> str:
        """新しい HTML の教材を作る。描いて確かめてから、最初のチェックポイントとして保存する。

        Args:
            title: 教材の題
            html: HTML 文書全体（<!doctype html> から </html> まで）
        """
        return await self._editor.create(ctx, title, html)

    async def rewrite_html_artifact(
        self, ctx: RunContext[Any], artifact_id: str, base_hash: str, html: str
    ) -> str:
        """HTML の教材を丸ごと書き直す（作りから変えるとき）。

        Args:
            artifact_id: HTML の教材の ID
            base_hash: 読んだときの content_hash
            html: 書き直した HTML 文書全体
        """
        return await self._editor.change(ctx, artifact_id, base_hash, lambda _: html)

    async def edit_html_artifact(
        self,
        ctx: RunContext[Any],
        artifact_id: str,
        base_hash: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> str:
        """原稿の中の文字列をそのまま置き換える。old_string が見つからないか、2 か所以上にあって
        replace_all でないときは変更しない。

        Args:
            artifact_id: HTML の教材の ID
            base_hash: 読んだときの content_hash
            old_string: 置き換える文字列（原稿のとおりに。read_html_artifact の行番号とその後のタブは含めない）
            new_string: 置き換えた後の文字列
            replace_all: すべての箇所を置き換えるか
        """
        return await self._editor.replace(
            ctx, artifact_id, base_hash, old_string, new_string, replace_all
        )

    async def restore_html_artifact_checkpoint(
        self, ctx: RunContext[Any], artifact_id: str, checkpoint: int
    ) -> str:
        """前のチェックポイントの原稿を、新しいチェックポイントとして保存し直す（チェックポイントの履歴は消さない）。

        Args:
            artifact_id: HTML の教材の ID
            checkpoint: 戻したいチェックポイントの番号
        """
        return await self._editor.restore(ctx, artifact_id, checkpoint)


def html_tools(
    *, repo: ArtifactRepository, check: Check
) -> list[Callable[..., Awaitable[str] | str]]:
    tools = HtmlTools(repo=repo, check=check)
    return [
        tools.read_html_artifact_guide,
        tools.list_html_artifacts,
        tools.read_html_artifact,
        tools.write_html_artifact,
        tools.rewrite_html_artifact,
        tools.edit_html_artifact,
        tools.restore_html_artifact_checkpoint,
    ]
