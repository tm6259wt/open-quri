"""学ぶ人が選んだ手元のフォルダと、その中のファイルを AI が読むツールのテスト"""

import asyncio
import json
import os
import re
import subprocess
import sys
import tracemalloc
from collections.abc import Iterator
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.util import Inches

from quri_desktop_backend import server
from quri_desktop_backend.local_files import tools
from quri_desktop_backend.local_files.folders import LocalFolders
from quri_desktop_backend.local_files.tools import local_file_tools


def _pdf(pages: list[str]) -> bytes:
    """ページごとに 1 行を書いた、最小の PDF

    日本語の PDF の多くと同じく、文字は Identity-H の CID で書き、ToUnicode の対応表で Unicode に戻させる
    （フォントの本体は埋め込まない。テキストを取り出すのに要るのは対応表だけ）。
    """
    chars = sorted({c for text in pages for c in text})
    cid = {c: i + 1 for i, c in enumerate(chars)}
    to_unicode = "\n".join(
        [
            "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
            "/CMapName /Adobe-Identity-UCS def /CMapType 2 def",
            "1 begincodespacerange <0000> <FFFF> endcodespacerange",
            f"{len(chars)} beginbfchar",
            *(f"<{cid[c]:04X}> <{ord(c):04X}>" for c in chars),
            "endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
        ]
    )
    count = len(pages)
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids ["
        + " ".join(f"{6 + 2 * i} 0 R" for i in range(count))
        + f"] /Count {count} >>",
        (
            "<< /Type /Font /Subtype /Type0 /BaseFont /Gothic /Encoding /Identity-H "
            "/DescendantFonts [4 0 R] /ToUnicode 5 0 R >>"
        ),
        (
            "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Gothic "
            "/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>"
        ),
        f"<< /Length {len(to_unicode)} >>\nstream\n{to_unicode}\nendstream",
    ]
    for i, text in enumerate(pages):
        codes = "".join(f"{cid[c]:04X}" for c in text)
        stream = f"BT /F1 12 Tf 72 720 Td <{codes}> Tj ET"
        objects.append(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {7 + 2 * i} 0 R >>"
        )
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
    out = b"%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{offset:010d} 00000 n \n" for offset in offsets).encode()
    out += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    )
    return out


# PNG の先頭（シグネチャと IHDR）。バイナリのファイルには NUL が入る
PNG = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01"


def _pptx(path: Path, slides: list[tuple[str, str, str]]) -> None:
    """(題, 本文, ノート) ごとに 1 枚のスライドを作る"""
    deck = Presentation()
    for title, body, notes in slides:
        slide = deck.slides.add_slide(deck.slide_layouts[5])
        slide.shapes.title.text = title
        slide.shapes.add_textbox(Inches(1), Inches(2), Inches(6), Inches(1)).text_frame.text = body
        if notes:
            slide.notes_slide.notes_text_frame.text = notes
    deck.save(str(path))


@pytest.fixture
def lectures(tmp_path: Path) -> Path:
    folder = tmp_path / "講義"
    (folder / "第4回").mkdir(parents=True)
    _pptx(
        folder / "第4回" / "評価.pptx",
        [("モデルの評価", "評価セットを作る", "ここで質問を受ける"), ("まとめ", "採点の基準", "")],
    )
    (folder / "配布資料.pdf").write_bytes(_pdf(["事前学習とは", "事後学習 Fine-tuning"]))
    (folder / "メモ.md").write_text("# 自分のメモ\n", encoding="utf-8")
    (folder / "scripts").mkdir()
    (folder / "scripts" / "train.py").write_text("print('学習')\n", encoding="utf-8")
    # 拡張子のないテキストも、中身で見分ける
    (folder / "Makefile").write_text("train:\n\tpython scripts/train.py\n", encoding="utf-8")
    (folder / "画像.png").write_bytes(PNG)
    (folder / ".DS_Store").write_bytes(b"")
    (folder / ".git").mkdir()
    (folder / ".git" / "config").write_text("[core]\n", encoding="utf-8")
    return folder


def _readable(lectures: Path) -> list[Path]:
    """lectures のうち、一覧に出るファイル（隠しファイルと、テキストでないファイルは出ない）"""
    root = lectures.resolve()
    return [
        root / "Makefile",
        root / "scripts" / "train.py",
        root / "メモ.md",
        root / "第4回" / "評価.pptx",
        root / "配布資料.pdf",
    ]


@pytest.fixture
def folders(tmp_path: Path) -> LocalFolders:
    return LocalFolders(tmp_path / "data" / "local-folders.json")


def _tools(folders: LocalFolders) -> dict:
    return {t.__name__: t for t in local_file_tools(folders=folders)}


def _list(folders: LocalFolders) -> list[Path]:
    return [Path(f["path"]) for f in json.loads(_tools(folders)["list_local_files"]())]


def _read(folders: LocalFolders, path: Path | str, **kwargs: int | None) -> str:
    return asyncio.run(_tools(folders)["read_local_file"](path=str(path), **kwargs))


def test_選んだフォルダは保存して_作り直しても読める(
    folders: LocalFolders, lectures: Path, tmp_path: Path
) -> None:
    folders.add(lectures)
    folders.add(lectures)

    assert LocalFolders(tmp_path / "data" / "local-folders.json").roots() == [lectures.resolve()]


def test_外したフォルダの中は_もう読めない(folders: LocalFolders, lectures: Path) -> None:
    folders.add(lectures)
    folders.remove(folders.roots()[0])

    assert folders.roots() == []
    assert _read(folders, lectures / "配布資料.pdf").startswith("読めません: ")


def test_外すのは_登録したパスのフォルダだけで_いまのリンク先のフォルダは残す(
    folders: LocalFolders, tmp_path: Path
) -> None:
    moved, kept = tmp_path / "A", tmp_path / "B"
    moved.mkdir()
    kept.mkdir()
    folders.add(moved)
    folders.add(kept)
    registered_moved, registered_kept = folders.roots()
    moved.rename(tmp_path / "移動先")
    moved.symlink_to(kept, target_is_directory=True)

    folders.remove(registered_moved)

    assert folders.roots() == [registered_kept]


def test_フォルダでないものは選べない(folders: LocalFolders, lectures: Path) -> None:
    with pytest.raises(ValueError):
        folders.add(lectures / "配布資料.pdf")


def test_一覧には_PDFとPowerPointとテキストを_選んだフォルダからの絶対パスで返す(
    folders: LocalFolders, lectures: Path
) -> None:
    folders.add(lectures)

    assert _list(folders) == _readable(lectures)


def test_一覧には_フォルダの外を指すシンボリックリンクを出さない(
    folders: LocalFolders, lectures: Path, tmp_path: Path
) -> None:
    outside = tmp_path / "外"
    outside.mkdir()
    (outside / "秘密.pdf").write_bytes(_pdf(["秘密"]))
    (lectures / "秘密へのリンク.pdf").symlink_to(outside / "秘密.pdf")
    (lectures / "外へのリンク").symlink_to(outside, target_is_directory=True)
    folders.add(lectures)

    assert _list(folders) == _readable(lectures)


def test_一覧は_隠しフォルダとアプリのデータのフォルダの中を調べない(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    folders = LocalFolders(home / "app-data" / "local-folders.json")
    for name in [".git/objects", "app-data/local-api", "講義"]:
        (home / name).mkdir(parents=True)
    folders.add(home)
    scanned: list[str] = []
    scandir = os.scandir

    def record(path: str) -> Iterator[os.DirEntry[str]]:
        scanned.append(Path(path).name)
        return scandir(path)

    monkeypatch.setattr(os, "scandir", record)

    assert _list(folders) == []
    assert scanned == ["home", "講義"]


def _many_files(folder: Path, count: int) -> None:
    folder.mkdir()
    for n in range(count):
        (folder / f"{n:04}.txt").write_text("メモ", encoding="utf-8")


def test_一覧は_上限ちょうどなら全部を返す(folders: LocalFolders, tmp_path: Path) -> None:
    _many_files(tmp_path / "多い", 500)
    folders.add(tmp_path / "多い")

    assert len(_list(folders)) == 500


def test_一覧は_上限を超える1件を見つけたら探すのを止め_フォルダの絞り方を伝える(
    folders: LocalFolders, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _many_files(tmp_path / "多い", 510)
    folders.add(tmp_path / "多い")
    opened: list[Path] = []
    is_readable = tools.is_readable

    def record(path: Path) -> bool:
        opened.append(path)
        return is_readable(path)

    monkeypatch.setattr(tools, "is_readable", record)

    result = json.loads(_tools(folders)["list_local_files"]())

    assert len(result["files"]) == 500
    assert "ほかにもファイルがあります" in result["message"]
    assert "準備画面の「手元のフォルダ」" in result["message"]
    assert len(opened) == 501


def test_フォルダを選んでいなければ_一覧は選び方を伝える(folders: LocalFolders) -> None:
    assert "準備画面" in _tools(folders)["list_local_files"]()


def test_スライドは_番号ごとに本文とノートを返す(folders: LocalFolders, lectures: Path) -> None:
    folders.add(lectures)

    text = _read(folders, lectures / "第4回" / "評価.pptx")

    assert text == (
        "「評価.pptx」 全 2 スライド（スライド 1〜2）\n\n"
        "--- スライド 1 ---\nモデルの評価\n評価セットを作る\n[ノート] ここで質問を受ける\n\n"
        "--- スライド 2 ---\nまとめ\n採点の基準"
    )


def test_スライドの表は_行ごとにセルを区切って返す(folders: LocalFolders, lectures: Path) -> None:
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    table = slide.shapes.add_table(2, 2, Inches(1), Inches(1), Inches(4), Inches(1)).table
    for (row, col), text in {
        (0, 0): "手法",
        (0, 1): "精度",
        (1, 0): "LoRA",
        (1, 1): "高い",
    }.items():
        table.cell(row, col).text = text
    deck.save(str(lectures / "表.pptx"))
    folders.add(lectures)

    text = _read(folders, lectures / "表.pptx")

    assert text.endswith("--- スライド 1 ---\n手法 | 精度\nLoRA | 高い")


def test_日本語のPDFは_指定したページだけを返す(folders: LocalFolders, lectures: Path) -> None:
    folders.add(lectures)

    text = _read(folders, lectures / "配布資料.pdf", start=2)

    assert (
        text
        == "「配布資料.pdf」 全 2 ページ（ページ 2〜2）\n\n--- ページ 2 ---\n事後学習 Fine-tuning"
    )


def test_長いファイルは_上限の手前のページで止め_続きの読み方を伝える(
    folders: LocalFolders, lectures: Path
) -> None:
    folders.add(lectures)
    long_deck = lectures / "長い.pptx"
    _pptx(long_deck, [(f"題{n}", "あ" * 15_000, "") for n in range(1, 5)])

    text = _read(folders, long_deck)

    assert "--- スライド 2 ---" in text
    assert "--- スライド 3 ---" not in text
    assert text.endswith("続きは start=3 で読んでください。")


_RESUME_GUIDE = re.compile(r"続きは start=(\d+)(?:, offset=(\d+))? で読んでください。$")


def _follow(folders: LocalFolders, path: Path) -> list[str]:
    """結果の最後の「続きは …」に従って、最後まで読んだ結果を順に返す"""
    results = [_read(folders, path)]
    while match := _RESUME_GUIDE.search(results[-1]):
        assert len(results) < 10
        start, offset = int(match[1]), int(match[2] or 0)
        results.append(_read(folders, path, start=start, offset=offset))
    return results


def _body(result: str) -> str:
    """結果から、先頭のファイル名の行と、あれば最後の続きの案内を除いた本文"""
    body = result.split("\n\n", 1)[1]
    return body.rsplit("\n\n", 1)[0] if _RESUME_GUIDE.search(body) else body


def test_空行の多いテキストも_行番号と改行を含めて上限に収め_続きを読める(
    folders: LocalFolders, lectures: Path
) -> None:
    (lectures / "空行.txt").write_text("\n" * 8_000, encoding="utf-8")
    folders.add(lectures)

    results = _follow(folders, lectures / "空行.txt")

    assert len(results) == 2
    bodies = [_body(result) for result in results]
    assert all(len(body) <= 40_000 for body in bodies)
    assert "\n".join(bodies) == "\n".join(f"{n}\t" for n in range(1, 8_001))


def test_上限より長い1枚のスライドは_同じスライドの途中から続きを読める(
    folders: LocalFolders, lectures: Path
) -> None:
    folders.add(lectures)
    long_deck = lectures / "長い1枚.pptx"
    _pptx(long_deck, [("題", "あ" * 60_000 + "おわり", ""), ("次", "い", "")])

    results = _follow(folders, long_deck)

    assert all(len(_body(result)) <= 40_000 for result in results)
    first = 40_000 - len("--- スライド 1 ---\n")
    assert results[0].endswith(f"続きは start=1, offset={first} で読んでください。")
    assert "おわり" in results[1]
    assert _body(results[-1]).endswith("--- スライド 2 ---\n次\nい")


def test_上限より長い1行は_同じ行の途中から末尾まで読める(
    folders: LocalFolders, lectures: Path
) -> None:
    line = json.dumps({"items": ["x" * 10] * 4_000, "end": "末尾"}, ensure_ascii=False)
    (lectures / "data.json").write_text(line + "\n", encoding="utf-8")
    folders.add(lectures)

    results = _follow(folders, lectures / "data.json")

    assert len(results) == 2
    bodies = [r.split("\n\n")[1].split("\t", 1)[1].split("\n")[0] for r in results]
    assert "".join(bodies).endswith('"end": "末尾"}')
    assert "".join(bodies) == line


def test_大きいテキストの最初の行だけを読むとき_ファイル全体をメモリに読み込まない(
    folders: LocalFolders, lectures: Path
) -> None:
    (lectures / "大きい.log").write_text("ログの行です\n" * 2_000_000, encoding="utf-8")
    folders.add(lectures)

    tracemalloc.start()
    try:
        text = _read(folders, lectures / "大きい.log", end=1)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert text == "「大きい.log」 全 2000000 行（行 1〜1）\n\n1\tログの行です"
    assert peak < 4 * 1024 * 1024


def test_ノートの本文欄がないスライドも_本文を返す(folders: LocalFolders, lectures: Path) -> None:
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[5])
    slide.shapes.title.text = "ノート欄なし"
    placeholder = slide.notes_slide.notes_placeholder
    placeholder._element.getparent().remove(placeholder._element)
    deck.save(str(lectures / "ノート欄なし.pptx"))
    folders.add(lectures)

    text = _read(folders, lectures / "ノート欄なし.pptx")

    assert text.endswith("--- スライド 1 ---\nノート欄なし")


def test_最後より後のページを指すと_ページの数を伝える(
    folders: LocalFolders, lectures: Path
) -> None:
    folders.add(lectures)

    text = _read(folders, lectures / "配布資料.pdf", start=5)

    assert text.startswith("読めません: ")
    assert "全 2 ページ" in text


def test_選んだフォルダの外は_シンボリックリンクや_dotdot_をたどっても読めない(
    folders: LocalFolders, lectures: Path, tmp_path: Path
) -> None:
    secret = tmp_path / "secret.pdf"
    secret.write_bytes(_pdf(["秘密"]))
    (lectures / "link.pdf").symlink_to(secret)
    folders.add(lectures)

    for path in [secret, lectures / "link.pdf", lectures / ".." / "secret.pdf"]:
        assert _read(folders, path).startswith("読めません: ")


def test_テキストは_行の番号を付けて返す(folders: LocalFolders, lectures: Path) -> None:
    folders.add(lectures)

    text = _read(folders, lectures / "Makefile")

    assert text == "「Makefile」 全 2 行（行 1〜2）\n\n1\ttrain:\n2\t\tpython scripts/train.py"


@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16", "cp932", "euc_jp"])
def test_日本語のテキストは_文字コードを見分けて読む(
    folders: LocalFolders, lectures: Path, encoding: str
) -> None:
    (lectures / "講義メモ.txt").write_bytes("第4回の宿題\r\nLoRA を試す\r\n".encode(encoding))
    folders.add(lectures)

    assert lectures.resolve() / "講義メモ.txt" in _list(folders)
    assert _read(folders, lectures / "講義メモ.txt").endswith("1\t第4回の宿題\n2\tLoRA を試す")


def test_長いテキストは_上限の手前の行で止め_続きの読み方を伝える(
    folders: LocalFolders, lectures: Path
) -> None:
    (lectures / "長い.txt").write_text(("あ" * 999 + "\n") * 100, encoding="utf-8")
    folders.add(lectures)

    text = _read(folders, lectures / "長い.txt", start=11)

    assert "\n11\t" in text
    assert text.endswith("続きは start=50 で読んでください。")


def test_テキストでないファイルは_一覧に出さず_読めないと返す(
    folders: LocalFolders, lectures: Path
) -> None:
    (lectures / "データ.bin").write_bytes(bytes(range(256)))
    folders.add(lectures)

    assert _list(folders) == _readable(lectures)
    for name in ["画像.png", "データ.bin"]:
        assert _read(folders, lectures / name).startswith("読めません: ")


@pytest.mark.parametrize(
    "data",
    [
        b"a" * 8_192 + b"\x00",
        b"a" * 200_000 + b"\x00",
        "あ\x00い".encode("utf-8-sig"),
        ("あ" * 100_000 + "\x00").encode("utf-16"),
    ],
    ids=["先頭の直後", "2つ目以降のかたまり", "UTF-8のBOMあり", "UTF-16"],
)
def test_NULを含むファイルは_どこにあっても一覧に出さず_読めないと返す(
    folders: LocalFolders, lectures: Path, data: bytes
) -> None:
    (lectures / "NUL.txt").write_bytes(data)
    folders.add(lectures)

    assert _list(folders) == _readable(lectures)
    assert _read(folders, lectures / "NUL.txt").startswith("読めません: ")


def test_壊れたファイルは_読めないと返す(folders: LocalFolders, lectures: Path) -> None:
    (lectures / "壊れた.pdf").write_bytes(b"not a pdf")
    folders.add(lectures)

    assert _read(folders, lectures / "壊れた.pdf").startswith("読めません: ")


def test_メインプロセスから_フォルダを足して外すと_そのときの一覧を返す(
    lectures: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("QURI_DESKTOP_DATA_DIR", str(tmp_path / "data"))
    backend = server.Backend()
    handlers = backend.handlers()

    def call(method: str, params: dict) -> list[dict]:
        emitted: list[dict] = []
        asyncio.run(handlers[method](emitted.append, params))
        return emitted

    assert call("add_folder", {"path": str(lectures)}) == [
        {"event": "folders", "folders": [str(lectures.resolve())]}
    ]
    assert call("folders", {}) == [{"event": "folders", "folders": [str(lectures.resolve())]}]
    assert call("remove_folder", {"path": str(lectures.resolve())}) == [
        {"event": "folders", "folders": []}
    ]


def test_空のファイルは_中身がないと返す(folders: LocalFolders, lectures: Path) -> None:
    (lectures / "空.txt").write_bytes(b"")
    folders.add(lectures)

    assert _read(folders, lectures / "空.txt") == "「空.txt」 全 0 行（中身がありません）"


def test_ホームフォルダを選んでも_アプリ自身のデータは一覧に出ず読めない(tmp_path: Path) -> None:
    home = tmp_path / "home"
    data_dir = home / "Library" / "Application Support" / "Quri Desktop"
    data_dir.mkdir(parents=True)
    credentials = data_dir / "chatgpt-credentials.json"
    credentials.write_text('{"refresh_token": "dummy"}', encoding="utf-8")
    folders = LocalFolders(data_dir / "local-folders.json")
    folders.add(home)

    assert _list(folders) == []
    assert _read(folders, credentials).startswith("読めません: ")


@pytest.mark.skipif(sys.platform == "linux", reason="Linux には、名前とは別の隠し属性がない")
def test_OSの隠し属性が付いたフォルダの中は_一覧に出ず読めない(
    folders: LocalFolders, tmp_path: Path
) -> None:
    hidden = tmp_path / "home" / "AppData"
    hidden.mkdir(parents=True)
    secret = hidden / "token.txt"
    secret.write_text("dummy", encoding="utf-8")
    hide = ["attrib", "+h"] if sys.platform == "win32" else ["chflags", "hidden"]
    subprocess.run([*hide, str(hidden)], check=True)
    folders.add(tmp_path / "home")

    assert _list(folders) == []
    assert _read(folders, secret).startswith("読めません: ")


def test_隠しファイルは_パスを指しても読めない(folders: LocalFolders, lectures: Path) -> None:
    (lectures / ".env").write_text("OPENAI_API_KEY=sk-test\n", encoding="utf-8")
    (lectures / "設定へのリンク.txt").symlink_to(lectures / ".env")
    folders.add(lectures)

    for path in [lectures / ".env", lectures / ".git" / "config", lectures / "設定へのリンク.txt"]:
        assert _read(folders, path).startswith("読めません: ")
