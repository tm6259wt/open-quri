"""手元の教材を種類によらず読む API（/v1/artifacts）のテスト"""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from quri_desktop_backend.artifacts import HTML, MARKDOWN, SLIDES, ArtifactKind, ArtifactRepository
from quri_desktop_backend.local_api import create_local_api
from quri_desktop_backend.local_files.folders import LocalFolders

SOURCES = {
    SLIDES: "---\nmarp: true\n---\n\n## 表紙\n",
    HTML: "<button>押す</button>",
    MARKDOWN: "# 二分探索\n\n探す範囲を毎回半分にする。\n",
}
KINDS = list(SOURCES)
# 原稿の欄の名前は、形式に合わせて種類ごとに変わる
FIELDS = {SLIDES: "markdown", HTML: "html", MARKDOWN: "markdown"}


async def _cloud_get(_path: str) -> None:
    return None


async def _check(_source: str) -> dict:
    return {}


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    return TestClient(
        create_local_api(
            data_dir=tmp_path,
            cloud_get=_cloud_get,
            slide_check=_check,
            html_check=_check,
            local_folders=LocalFolders(tmp_path / "local-folders.json"),
        )
    )


@pytest.fixture
def repos(tmp_path: Path) -> dict[ArtifactKind, ArtifactRepository]:
    """手元の API と同じ置き場所に、種類ごとに書く"""
    return {kind: ArtifactRepository(tmp_path / "artifacts", kind=kind) for kind in KINDS}


@pytest.mark.parametrize("kind", KINDS, ids=lambda kind: kind.name)
def test_教材の種類と_種類ごとの名前の欄に入れた最新の原稿と_チェックポイントの一覧を返す(
    kind: ArtifactKind, repos: dict[ArtifactKind, ArtifactRepository], client: TestClient
) -> None:
    artifact_id = repos[kind].create(title="題", source="最初")
    repos[kind].add_checkpoint(artifact_id, source=SOURCES[kind])

    response = client.get(f"/v1/artifacts/{artifact_id}")

    body = response.json()
    assert response.status_code == 200
    assert set(body) == {"id", "kind", "title", "current_checkpoint", FIELDS[kind], "checkpoints"}
    assert {k: body[k] for k in ("id", "kind", "title", "current_checkpoint", FIELDS[kind])} == {
        "id": artifact_id,
        "kind": kind.name,
        "title": "題",
        "current_checkpoint": 2,
        FIELDS[kind]: SOURCES[kind],
    }
    assert [v["checkpoint"] for v in body["checkpoints"]] == [1, 2]
    assert all("created_at" in v for v in body["checkpoints"])


@pytest.mark.parametrize("kind", KINDS, ids=lambda kind: kind.name)
def test_前のチェックポイントの原稿を_種類と種類ごとの名前の欄で返す(
    kind: ArtifactKind, repos: dict[ArtifactKind, ArtifactRepository], client: TestClient
) -> None:
    artifact_id = repos[kind].create(title="題", source=SOURCES[kind])
    repos[kind].add_checkpoint(artifact_id, source="直した")

    response = client.get(f"/v1/artifacts/{artifact_id}/checkpoints/1")

    assert (response.status_code, response.json()) == (
        200,
        {"kind": kind.name, "checkpoint": 1, FIELDS[kind]: SOURCES[kind]},
    )


def test_一覧は種類によらず_新しく作った_直した順に原稿を含めずに返す(
    repos: dict[ArtifactKind, ArtifactRepository], client: TestClient
) -> None:
    slides = repos[SLIDES].create(title="スライド", source=SOURCES[SLIDES])
    html = repos[HTML].create(title="操作する", source=SOURCES[HTML])
    markdown = repos[MARKDOWN].create(title="ノート", source=SOURCES[MARKDOWN])
    repos[SLIDES].add_checkpoint(slides, source="## 直した")

    response = client.get("/v1/artifacts")

    items = response.json()["items"]
    assert response.status_code == 200
    assert [(item["id"], item["kind"], item["title"]) for item in items] == [
        (slides, "slides", "スライド"),
        (markdown, "markdown", "ノート"),
        (html, "html", "操作する"),
    ]
    assert all(set(item) == {"id", "kind", "title", "updated_at"} for item in items)
    assert (
        items[0]["updated_at"]
        == client.get(f"/v1/artifacts/{slides}").json()["checkpoints"][-1]["created_at"]
    )


def test_教材が1つもなければ_空の一覧を返す(client: TestClient) -> None:
    response = client.get("/v1/artifacts")

    assert (response.status_code, response.json()) == (200, {"items": []})


def test_ない教材やないチェックポイントは404を返す(
    repos: dict[ArtifactKind, ArtifactRepository], client: TestClient
) -> None:
    artifact_id = repos[HTML].create(title="題", source=SOURCES[HTML])
    missing_id = "00000000-0000-0000-0000-000000000000"

    missing = client.get(f"/v1/artifacts/{missing_id}")
    missing_checkpoint = client.get(f"/v1/artifacts/{artifact_id}/checkpoints/9")
    checkpoint_of_missing = client.get(f"/v1/artifacts/{missing_id}/checkpoints/1")

    assert (missing.status_code, missing.json()) == (404, {"detail": "教材が見つかりません"})
    assert (missing_checkpoint.status_code, missing_checkpoint.json()) == (
        404,
        {"detail": "教材のチェックポイントが見つかりません"},
    )
    assert checkpoint_of_missing.status_code == 404


@pytest.mark.parametrize(
    "path",
    [
        "/v1/artifacts/not-a-uuid",
        "/v1/artifacts/not-a-uuid/checkpoints/1",
        "/v1/artifacts/00000000-0000-0000-0000-000000000000/checkpoints/0",
        "/v1/artifacts/00000000-0000-0000-0000-000000000000/checkpoints/latest",
    ],
)
def test_IDがUUIDでないときやチェックポイントの番号が1以上の整数でないときは422を返す(
    path: str, client: TestClient
) -> None:
    response = client.get(path)

    assert response.status_code == 422
    assert set(response.json()) == {"detail"}


@pytest.mark.parametrize("old", ["slide-artifacts", "html-artifacts", "markdown-artifacts"])
def test_種類ごとに分かれていた前のパスは_もうない(
    old: str, repos: dict[ArtifactKind, ArtifactRepository], client: TestClient
) -> None:
    artifact_id = repos[HTML].create(title="題", source=SOURCES[HTML])

    assert client.get(f"/v1/{old}/{artifact_id}").status_code == 404


def test_知らない種類の教材のフォルダが混ざっていても_一覧は返り_その教材は404になる(
    tmp_path: Path, repos: dict[ArtifactKind, ArtifactRepository], client: TestClient
) -> None:
    page_id = repos[HTML].create(title="押す", source=SOURCES[HTML])
    unknown_id = "00000000-0000-4000-8000-000000000001"
    unknown = tmp_path / "artifacts" / unknown_id
    (unknown / ".local" / "checkpoints").mkdir(parents=True)
    (unknown / "manifest.json").write_text(
        '{"format_version": 1, "kind": "video", "title": "知らない種類"}', encoding="utf-8"
    )

    listed = client.get("/v1/artifacts")

    assert (listed.status_code, [item["id"] for item in listed.json()["items"]]) == (200, [page_id])
    assert client.get(f"/v1/artifacts/{unknown_id}").status_code == 404
    assert client.get(f"/v1/artifacts/{unknown_id}/checkpoints/1").status_code == 404
