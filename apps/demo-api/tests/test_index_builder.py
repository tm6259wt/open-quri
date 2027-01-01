"""index_builder のテスト"""

import json
import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from reportlab.pdfgen.canvas import Canvas

from src.infrastructure.index_builder import (
    ManifestError,
    build_index,
    load_manifest,
    material_uuid,
    split_text_into_blocks,
)
from src.infrastructure.index_db import get_index_meta
from src.infrastructure.pdf_file import PdfReadError
from tests.conftest import FAKE_EMBEDDING_DIMENSIONS, FakeEmbedder, write_fixture_materials


class TestLoadManifest:
    def test_manifest_がない場合は明確なエラーになる(self, tmp_path: Path) -> None:
        with pytest.raises(ManifestError, match="manifest.json が見つかりません"):
            load_manifest(tmp_path)

    def test_教材ファイルがない場合は明確なエラーになる(self, tmp_path: Path) -> None:
        write_fixture_materials(tmp_path)
        (tmp_path / "nn.txt").unlink()

        with pytest.raises(ManifestError, match="教材ファイルが見つかりません"):
            load_manifest(tmp_path)

    def test_非対応の拡張子は明確なエラーになる(self, tmp_path: Path) -> None:
        write_fixture_materials(tmp_path)
        _add_material(tmp_path, "slide.pptx").write_bytes(b"")

        with pytest.raises(ManifestError, match="対応していない教材形式"):
            load_manifest(tmp_path)

    def test_必須キー欠落は明確なエラーになる(self, tmp_path: Path) -> None:
        tmp_path.joinpath("manifest.json").write_text(
            json.dumps({"courses": [{"slug": "a"}]}), encoding="utf-8"
        )

        with pytest.raises(ManifestError, match="必須キー"):
            load_manifest(tmp_path)


class TestSplitTextIntoBlocks:
    def test_句点で分割しトークン数でグルーピングする(self) -> None:
        text = "短い文である。" * 200  # 512 トークンを大きく超える

        blocks = split_text_into_blocks(text)

        assert len(blocks) >= 2
        assert all(block.endswith("。") for block in blocks)

    def test_空テキストは空リストになる(self) -> None:
        assert split_text_into_blocks("") == []


class TestBuildIndex:
    async def test_教材から索引が生成され埋め込みモデルがメタ情報に記録される(
        self, materials_dir: Path, tmp_path: Path
    ) -> None:
        output = tmp_path / "index.sqlite"

        summary = await build_index(materials_dir, output, FakeEmbedder())

        assert summary["materials"] == 4
        assert summary["blocks"] >= 4
        assert summary["chunks"] >= summary["blocks"]

        conn = sqlite3.connect(output)
        conn.row_factory = sqlite3.Row
        try:
            assert get_index_meta(conn, "schema_version") == "2"
            assert get_index_meta(conn, "embedding_model") == "fake-trigram"
            assert get_index_meta(conn, "embedding_dimensions") == str(FAKE_EMBEDDING_DIMENSIONS)
            assert conn.execute("SELECT COUNT(*) FROM courses").fetchone()[0] == 2
            assert conn.execute("SELECT COUNT(*) FROM lectures").fetchone()[0] == 3
            visible_row = conn.execute(
                "SELECT visible FROM materials WHERE file_name = 'draft.txt'"
            ).fetchone()
            assert visible_row["visible"] == 0
        finally:
            conn.close()

    async def test_再ビルドしても_ID_が変わらない(
        self, materials_dir: Path, tmp_path: Path
    ) -> None:
        first = tmp_path / "first.sqlite"
        second = tmp_path / "second.sqlite"

        await build_index(materials_dir, first, FakeEmbedder())
        await build_index(materials_dir, second, FakeEmbedder())

        def snapshot(path: Path) -> list[tuple]:
            conn = sqlite3.connect(path)
            try:
                return conn.execute(
                    "SELECT id, material_id, block_number FROM blocks ORDER BY id"
                ).fetchall()
            finally:
                conn.close()

        assert snapshot(first) == snapshot(second)
        assert material_uuid("ml-basics", "nn", "nn.txt") == material_uuid(
            "ml-basics", "nn", "nn.txt"
        )

    async def test_既存の索引ファイルは作り直される(
        self, materials_dir: Path, tmp_path: Path
    ) -> None:
        output = tmp_path / "index.sqlite"
        output.write_bytes(b"broken old index")

        await build_index(materials_dir, output, FakeEmbedder())

        conn = sqlite3.connect(output)
        try:
            assert conn.execute("SELECT COUNT(*) FROM materials").fetchone()[0] == 4
        finally:
            conn.close()


def _add_material(materials_dir: Path, filename: str) -> Path:
    path = materials_dir / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    manifest["courses"][0]["lectures"][0]["materials"].append({"title": filename, "file": filename})
    path.write_text(json.dumps(manifest), encoding="utf-8")
    return materials_dir / filename


async def test_置き場所のフォルダがなければ作る(materials_dir: Path, tmp_path: Path) -> None:
    output = tmp_path / "data" / "index.sqlite"

    await build_index(materials_dir, output, FakeEmbedder())

    assert output.is_file()


async def test_PDFの白紙を飛ばして元のページ番号を記録する(
    materials_dir: Path, tmp_path: Path
) -> None:
    pdf = Canvas(str(_add_material(materials_dir, "slide.pdf")))
    pdf.drawString(50, 100, "First")
    pdf.showPage()
    pdf.showPage()
    pdf.drawString(50, 100, "Last")
    pdf.save()
    output = tmp_path / "index.sqlite"

    await build_index(materials_dir, output, FakeEmbedder())

    with closing(sqlite3.connect(output)) as conn:
        rows = conn.execute(
            "SELECT content, page_number FROM blocks JOIN materials ON materials.id = material_id "
            "WHERE file_name = 'slide.pdf' ORDER BY block_number"
        ).fetchall()
        assert rows == [("First。", 1), ("Last。", 3)]


@pytest.mark.parametrize("filename", ["notes.md", "notes.txt"])
async def test_テキスト教材の本文にページ番号は付かない(
    materials_dir: Path, tmp_path: Path, filename: str
) -> None:
    _add_material(materials_dir, filename).write_text("講義のメモ。", encoding="utf-8")
    output = tmp_path / "index.sqlite"

    await build_index(materials_dir, output, FakeEmbedder())

    with closing(sqlite3.connect(output)) as conn:
        assert conn.execute(
            "SELECT content, page_number FROM blocks JOIN materials ON materials.id = material_id "
            "WHERE file_name = ?",
            (filename,),
        ).fetchall() == [("講義のメモ。", None)]


@pytest.mark.parametrize("encrypted", [False, True], ids=["破損", "パスワード付き"])
async def test_PDFが読めなくても以前の索引が残る(
    materials_dir: Path, tmp_path: Path, encrypted: bool
) -> None:
    output = tmp_path / "index.sqlite"
    await build_index(materials_dir, output, FakeEmbedder())
    previous = output.read_bytes()
    path = _add_material(materials_dir, "slide.pdf")
    if encrypted:
        pdf = Canvas(str(path), encrypt="test")
        pdf.showPage()
        pdf.save()
    else:
        path.write_bytes(b"%PDF-1.4")

    with pytest.raises(PdfReadError, match="slide.pdf"):
        await build_index(materials_dir, output, FakeEmbedder())

    assert output.read_bytes() == previous
