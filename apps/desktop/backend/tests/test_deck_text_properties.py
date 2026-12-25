"""Marp の原稿をスライドに分けてつなぎ直す処理の性質（Hypothesis）"""

from hypothesis import given
from hypothesis import strategies as st

from quri_desktop_backend.slides.deck_text import as_slide, join_slides, split_slides

FRONT = "---\nmarp: true\ntheme: meridian\n---\n"

# 普通の本文として始め、閉じない数式・コメント・フェンスを別スライドへ持ち越さない。
plain_line = st.text(
    alphabet=st.characters(blacklist_categories=("Cs",), blacklist_characters="\r\n"), max_size=20
).map(lambda line: "本文 " + line)


# 中に区切りと同じ「---」の行や、外側より短いフェンスを含みうるコードブロック（外側は 3〜5 文字の ` か ~）
@st.composite
def code_block(draw: st.DrawFn) -> str:
    char = draw(st.sampled_from("`~"))
    length = draw(st.integers(3, 5))
    shorter = st.integers(3, length - 1).map(lambda n: char * n) if length > 3 else st.nothing()
    inner = draw(st.lists(st.one_of(plain_line, st.just("---"), shorter), max_size=4))
    return "\n".join([char * length, *inner, char * length])


slide_body = (
    st.lists(st.one_of(plain_line, code_block()), min_size=1, max_size=5)
    .map(lambda parts: "\n".join(parts).strip("\n"))
    .filter(lambda body: body.strip() != "")
)


@given(st.text())
def test_どんな原稿も_分けてつなぎ直すと元の文字のまま(markdown: str) -> None:
    assert join_slides(*split_slides(markdown)) == markdown


@given(st.lists(slide_body, min_size=1, max_size=6))
def test_区切りで並べたスライドは_コードブロックの中の区切りでは分かれない(
    bodies: list[str],
) -> None:
    markdown = join_slides(FRONT, [as_slide(body) for body in bodies])

    front, slides = split_slides(markdown)

    assert front == FRONT
    assert [slide.strip("\n") for slide in slides] == bodies


@given(st.lists(slide_body, min_size=2, max_size=6), st.data())
def test_スライドを足しても消しても_触っていないスライドの文字は変わらない(
    bodies: list[str], data: st.DataObject
) -> None:
    front, slides = split_slides(join_slides(FRONT, [as_slide(body) for body in bodies]))
    position = data.draw(st.integers(min_value=0, max_value=len(slides)))
    added = data.draw(slide_body)

    inserted = slides[:position] + [as_slide(added)] + slides[position:]
    removed = inserted[:position] + inserted[position + 1 :]

    _, after_insert = split_slides(join_slides(front, inserted))
    _, after_remove = split_slides(join_slides(front, removed))
    assert after_insert[:position] + after_insert[position + 1 :] == slides
    assert after_remove == slides
