"""テストに使う、講義と PDF の名前だけが入った索引"""

import sqlite3
from contextlib import closing
from pathlib import Path

from src.infrastructure.index_db import EmbeddingModel, create_index_schema


def write_index(path: Path, *materials: tuple[str, str]) -> None:
    """materials は、講義の slug と PDF の名前"""
    with closing(sqlite3.connect(path)) as index, index:
        create_index_schema(index, embedding_model=EmbeddingModel("m", 1))
        index.executemany(
            "INSERT INTO materials (id, course_slug, lecture_slug, title, file_name)"
            " VALUES (?, 'computing', ?, 'LRU', ?)",
            [(file, lecture, file) for lecture, file in materials],
        )
