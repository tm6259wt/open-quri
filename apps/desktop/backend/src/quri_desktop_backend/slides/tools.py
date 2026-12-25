"""チャットの AI がスライドを読み書きするツール（コードを直す Read・Edit・Write にならう）と、その使い方の指示"""

import json
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from pydantic_ai import RunContext

from quri_desktop_backend.artifact_tools import ArtifactEditor, Refused, content_hash
from quri_desktop_backend.artifacts import SLIDES, ArtifactRepository
from quri_desktop_backend.slides.deck_text import insert_bodies, join_slides, split_slides

# 原稿をメインプロセスに描いて測ってもらう（server.SLIDE_CHECK の CheckBridge.check）
Check = Callable[[str], Awaitable[dict[str, Any]]]

# ツールの動きを画面に出すもの（learning-app が結果からスライドを開く）。読むだけのツールは出さない
VISIBLE_SLIDE_TOOLS = (
    "write_slide_artifact",
    "rewrite_slide_artifact",
    "edit_slide_artifact",
    "insert_slides",
    "delete_slides",
    "restore_slide_artifact_checkpoint",
)

SLIDES_INSTRUCTIONS = """\
# スライドを作るとき

学ぶ人に頼まれたら、学ぶ人のためのスライドを作り、学ぶ人と話しながら直していける。

1. まだ分からなければ、作る前に 2〜3 問だけ聞く: 前提知識（どこまで説明を省いてよいか）と、学んだことを何に使いたいか（例えの題材にする）。分かっていることは聞かない。
2. 身につけることと章立て（3〜4 章）を短く示し、この構成でよいかを確かめる。学ぶ人が構成を任せると言ったら、確かめずに作る。
3. 確かめられたら read_slide_artifact_guide で書き方を読み、原稿全体を書いて write_slide_artifact で作る。
4. 直すときは、read_slide_artifact で今の原稿を読んでから直す。スライドの番号は 1 から数える（表紙が 1 枚目）。
   - 一部を直す: edit_slide_artifact（原稿の中の文字列を置き換える。old_string は 1 か所に決まるだけ書く）
   - スライドを足す・消す: insert_slides・delete_slides
   - 構成から変える: rewrite_slide_artifact で全体を書き直す
   直すツールには、読んだときの content_hash（read_slide_artifact の先頭にある）を base_hash に渡す。ツールの結果の content_hash が、次に直すときの base_hash になる。直すツールを同時に呼ばず、1 つずつ結果を見てから次を呼ぶ。
5. ツールの結果は次の会話に残らないので、artifact_id が分からなければ list_slide_artifacts で探す（学ぶ人に ID を聞かない）。前の状態に戻して（元に戻して）と言われたら restore_slide_artifact_checkpoint を呼ぶ。
6. 結果の status が "refused" なら何も変えておらず、理由は message にある。結果に problems があれば、そのスライドを直す。2 回直しても残るときは、直しきれなかったことを学ぶ人に伝える。

スライドの中身はスライドの欄に出るので、回答に原稿を貼らない。
"""

_GUIDE = Path(__file__).parent / "guide.md"


def _problems(report: dict[str, Any], counted: int) -> list[str]:
    problems = [f"スライド {n}: 枠からはみ出している" for n in report.get("overflowing", [])]
    # 番号で足す・消すツールの数え方（split_slides）が描画とずれたら、別のスライドを変えないよう知らせる
    if report.get("slides", counted) != counted:
        problems.append(
            f"スライドの区切りが描画と合わない（描画は {report['slides']} 枚、番号では {counted} 枚）。"
            "「---」の前後に空行を置き、引用やリストの中の数式を見直す"
        )
    problems += [
        f"スライド {n}: 図が形式に合わず、描かれなかった" for n in report.get("invalidFigures", [])
    ]
    problems += [
        f"スライド {item['slide']}: 図の作りが不自然（{item['issue']}）"
        for item in report.get("figureIssues", [])
    ]
    return problems


def _lf(text: str) -> str:
    """AI から受け取った文字の改行を LF にそろえる（区切りやフェンスを、保存した原稿と同じ規則で読めるように）"""
    return text.replace("\r\n", "\n")


class SlideTools:
    def __init__(self, *, repo: ArtifactRepository, check: Check) -> None:
        self._repo = repo
        self._check = check
        self._editor = ArtifactEditor(
            repo=repo,
            kind=SLIDES.name,
            inspect=self._inspect,
            noun="そのスライド",
            list_tool="list_slide_artifacts",
            read_tool="read_slide_artifact",
        )

    async def _inspect(self, markdown: str) -> dict[str, Any]:
        """メインプロセスで描いて測り、結果に足す枚数と問題を返す。測れなかったときは変更せずに断る"""
        try:
            report = await self._check(markdown)
        # メインプロセスが測れなかった・時間切れ（CheckBridge）
        except (RuntimeError, TimeoutError) as error:
            raise Refused(
                "check_failed",
                f"変更していません: スライドを描いて測れませんでした（{error}）。少し待ってから、もう一度呼んでください。",
            ) from error
        counted = len(split_slides(markdown)[1])
        return {"slide_count": counted, "problems": _problems(report, counted)}

    def read_slide_artifact_guide(self) -> str:
        """スライドの原稿（Marp の Markdown）の書き方を読む。原稿を書く前に読む。"""
        # 図の種類ごとの書き方は、使う種類だけを load_capability で読み込ませる（figure_capabilities）
        return _GUIDE.read_text(encoding="utf-8")

    def list_slide_artifacts(self) -> str:
        """これまでに作ったスライドを、新しく作った・直した順に返す（ID・題・最新のチェックポイント・枚数）。"""
        return json.dumps(
            [
                {
                    "artifact_id": d.id,
                    "title": d.title,
                    "checkpoint": d.current_checkpoint,
                    "slide_count": len(split_slides(d.source)[1]),
                }
                for d in self._repo.recent()
            ],
            ensure_ascii=False,
        )

    def read_slide_artifact(self, artifact_id: str, start: int = 1, end: int | None = None) -> str:
        """スライドの最新のチェックポイントの原稿を、[スライド n] の番号を付けて読む。先頭に、直すときに渡す content_hash がある。

        Args:
            artifact_id: スライドの ID
            start: 読み始めるスライドの番号（1 から）
            end: 読み終えるスライドの番号（含む。省くと最後まで）
        """
        artifact = self._repo.get(artifact_id)
        if artifact is None:
            return self._editor.not_found
        front, slides = split_slides(artifact.source)
        last = len(slides) if end is None else min(end, len(slides))
        parts = [
            f"「{artifact.title}」 チェックポイント {artifact.current_checkpoint}（全 {len(slides)} 枚、content_hash {content_hash(artifact.source)}）"
        ]
        if start <= 1:
            parts.append(f"[front matter]\n{front.strip()}")
        parts += [
            f"[スライド {n}]\n{slides[n - 1].strip(chr(10))}"
            for n in range(max(start, 1), last + 1)
        ]
        return "\n\n".join(parts)

    async def write_slide_artifact(self, ctx: RunContext[Any], title: str, markdown: str) -> str:
        """新しいスライドを作る。描いて測ってから、最初のチェックポイントとして保存する。

        Args:
            title: スライドの題
            markdown: 原稿全体（front matter から最後のスライドまで）
        """
        return await self._editor.create(ctx, title, _lf(markdown))

    async def rewrite_slide_artifact(
        self, ctx: RunContext[Any], artifact_id: str, base_hash: str, markdown: str
    ) -> str:
        """スライドを丸ごと書き直す（構成から変えるとき）。

        Args:
            artifact_id: スライドの ID
            base_hash: 読んだときの content_hash
            markdown: 書き直した原稿全体（front matter から最後のスライドまで）
        """
        return await self._editor.change(ctx, artifact_id, base_hash, lambda _: _lf(markdown))

    async def edit_slide_artifact(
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
            artifact_id: スライドの ID
            base_hash: 読んだときの content_hash
            old_string: 置き換える文字列（原稿のとおりに。[スライド n] の印は含めない）
            new_string: 置き換えた後の文字列
            replace_all: すべての箇所を置き換えるか
        """
        return await self._editor.replace(
            ctx, artifact_id, base_hash, _lf(old_string), _lf(new_string), replace_all
        )

    async def insert_slides(
        self, ctx: RunContext[Any], artifact_id: str, base_hash: str, after: int, markdown: str
    ) -> str:
        """スライドを挿入する。

        Args:
            artifact_id: スライドの ID
            base_hash: 読んだときの content_hash
            after: この番号のスライドの後ろに入れる（0 なら先頭）
            markdown: 入れるスライドの本文。2 枚以上なら --- の行で区切る
        """

        def insert(current: str) -> str:
            front, slides = split_slides(current)
            if not 0 <= after <= len(slides):
                raise Refused(
                    "invalid_range",
                    f"変更していません: after は 0〜{len(slides)} で指定してください。",
                )
            return join_slides(front, insert_bodies(slides, after, split_slides(_lf(markdown))[1]))

        return await self._editor.change(ctx, artifact_id, base_hash, insert)

    async def delete_slides(
        self,
        ctx: RunContext[Any],
        artifact_id: str,
        base_hash: str,
        start: int,
        end: int | None = None,
    ) -> str:
        """スライドを削除する。

        Args:
            artifact_id: スライドの ID
            base_hash: 読んだときの content_hash
            start: 消す最初のスライドの番号（1 から）
            end: 消す最後のスライドの番号（含む。省くと start の 1 枚だけ）
        """

        def delete(current: str) -> str:
            front, slides = split_slides(current)
            last = start if end is None else end
            if not 1 <= start <= last <= len(slides):
                raise Refused(
                    "invalid_range",
                    f"変更していません: start と end は 1〜{len(slides)} の範囲で指定してください。",
                )
            if last - start + 1 == len(slides):
                raise Refused(
                    "would_delete_all",
                    "変更していません: すべてのスライドは消せません。少なくとも 1 枚は残してください。",
                )
            del slides[start - 1 : last]
            return join_slides(front, slides)

        return await self._editor.change(ctx, artifact_id, base_hash, delete)

    async def restore_slide_artifact_checkpoint(
        self, ctx: RunContext[Any], artifact_id: str, checkpoint: int
    ) -> str:
        """前のチェックポイントの原稿を、新しいチェックポイントとして保存し直す（チェックポイントの履歴は消さない）。

        Args:
            artifact_id: スライドの ID
            checkpoint: 戻したいチェックポイントの番号
        """
        return await self._editor.restore(ctx, artifact_id, checkpoint)


def slide_tools(
    *, repo: ArtifactRepository, check: Check
) -> list[Callable[..., Awaitable[str] | str]]:
    tools = SlideTools(repo=repo, check=check)
    return [
        tools.read_slide_artifact_guide,
        tools.list_slide_artifacts,
        tools.read_slide_artifact,
        tools.write_slide_artifact,
        tools.rewrite_slide_artifact,
        tools.edit_slide_artifact,
        tools.insert_slides,
        tools.delete_slides,
        tools.restore_slide_artifact_checkpoint,
    ]
