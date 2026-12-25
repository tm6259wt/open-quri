"""図の形式の JSON Schema（同梱した公開の契約）から、図の種類ごとの数と文字数の上限と、決まりを書く対象の項目を取り出す。

上限を超えた図や契約にない項目を持つ図は描かれずに消えるので、手で書き写さずに契約から作り、契約と食い違わないようにする。
"""

import json
from functools import cache
from typing import Any

from referencing import Registry, Resource

from quri_chat_core.domain.figure_validation import FIGURE_SCHEMA_PATH


@cache
def _registry() -> Registry:
    schemas = json.loads(FIGURE_SCHEMA_PATH.read_text(encoding="utf-8"))
    return Registry().with_resources(
        (schema["$id"], Resource.from_contents(schema)) for schema in schemas
    )


def figure_limits(kind: str) -> str:
    """図の種類（kind）の上限を「`path`: 上限」の行にしたもの"""
    schema, resolver = _kind_schema(kind)
    lines = _limits(schema, "", resolver, frozenset())
    return "\n".join(f"- `{path}`: {limit}" for path, limit in lines)


def figure_paths(kind: str, definition: str) -> list[str]:
    """図の種類（kind）の項目のうち、共通の定義（index や emphasis）を使うものの場所。

    番号の配列（`dropped` の [層, 番号] など）は、配列の名前までを返す。
    """
    schema, resolver = _kind_schema(kind)
    paths = _paths(schema, "", resolver, frozenset(), f"$defs/{definition}")
    return list(dict.fromkeys(path.rstrip("[]") for path in paths))


def _kind_schema(kind: str) -> tuple[dict[str, Any], Any]:
    registry = _registry()
    root = registry.contents("quri-figure")
    for ref in root["oneOf"]:
        schema_id = ref["$ref"]
        schema = registry.contents(schema_id)
        if schema["properties"]["kind"]["const"] == kind:
            return schema, registry.resolver(base_uri=schema_id)
    raise KeyError(kind)


def _paths(
    node: dict[str, Any], path: str, resolver: Any, seen: frozenset[str], definition: str
) -> list[str]:
    if "$ref" in node:
        if node["$ref"].endswith(definition):
            return [path]
        if node["$ref"] in seen:
            return []
        resolved = resolver.lookup(node["$ref"])
        return _paths(resolved.contents, path, resolved.resolver, seen | {node["$ref"]}, definition)

    paths: list[str] = []
    for name, child in node.get("properties", {}).items():
        paths += _paths(child, f"{path}.{name}" if path else name, resolver, seen, definition)
    if isinstance(node.get("items"), dict):
        paths += _paths(node["items"], f"{path}[]", resolver, seen, definition)
    return paths


def _limits(
    node: dict[str, Any], path: str, resolver: Any, seen: frozenset[str]
) -> list[tuple[str, str]]:
    if "$ref" in node:
        if node["$ref"] in seen:
            # 木の節のように自分を指す定義は、1 段分だけ書けば上限が分かる
            return []
        resolved = resolver.lookup(node["$ref"])
        return _limits(resolved.contents, path, resolved.resolver, seen | {node["$ref"]})

    lines: list[tuple[str, str]] = []
    if (limit := _limit(node)) is not None:
        lines.append((path, limit))
    for name, child in node.get("properties", {}).items():
        lines += _limits(child, f"{path}.{name}" if path else name, resolver, seen)
    if isinstance(node.get("items"), dict):
        lines += _limits(node["items"], f"{path}[]", resolver, seen)
    return lines


def _limit(node: dict[str, Any]) -> str | None:
    match node.get("type"):
        case "array" if node.get("minItems") != node.get("maxItems"):
            # 要素の数が決まった配列（座標の [x, y] など）は、例の形で分かるので書かない
            return _range(node.get("minItems", 0), node.get("maxItems"), "items")
        case "string" if "maxLength" in node:
            return f"at most {node['maxLength']} characters"
        case "integer" if "maximum" in node:
            return f"{node.get('minimum', 0)} to {node['maximum']}"
    return None


def _range(minimum: int, maximum: int | None, unit: str) -> str | None:
    if maximum is None:
        return f"at least {minimum} {unit}" if minimum > 1 else None
    if minimum > 1:
        return f"{minimum} to {maximum} {unit}"
    return f"at most {maximum} {unit}"
