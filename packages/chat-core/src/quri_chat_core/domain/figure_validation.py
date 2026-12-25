"""図の形式（quri-figure）を、learning-app が描く前と同じ条件で確かめる。

この図は描けるかという図の契約の規則なので、モデルを呼ぶ仕組みに依存しない domain に置く。
図の見直し（infrastructure の figure_review）が、モデルが直した図を回答に出す前に確かめるために使う。
スキーマの正は packages/contracts/figure にある。chat-core だけで動くように、
同じスキーマを figure_schema.json に同梱し、テストで contracts と同じであることを守る。
スキーマでは書けない「描けるか」の条件は、learning-app と同じ例（packages/contracts/figure-cases）で
テストし、判定がずれないことを守る。
同梱し直すときは、chat-core のディレクトリで次を実行する。

    jq -s . ../contracts/figure/quri-figure.json ../contracts/figure/schemas/*.json \
      > src/quri_chat_core/domain/figure_schema.json
"""

import json
from functools import cache
from itertools import pairwise
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

FIGURE_SCHEMA_PATH = Path(__file__).with_name("figure_schema.json")

# learning-app の parse-quri-figure.ts と同じ上限。超えるとスマホの幅で描けない
_MAX_LINES = 4
_MAX_TREE_DEPTH = 4
_MAX_TREE_LEAVES = 8
# 局所接続の幅を省略したとき。learning-app の neural-network-layout.ts と同じ
_DEFAULT_KERNEL = 3


@cache
def _validators() -> dict[str, Draft202012Validator]:
    """図の種類（kind）ごとの検証器。種類ごとに検証すると、違反の場所を具体的に返せる。"""
    schemas = json.loads(FIGURE_SCHEMA_PATH.read_text(encoding="utf-8"))
    registry: Registry = Registry().with_resources(
        (schema["$id"], Resource.from_contents(schema)) for schema in schemas
    )
    root = next(schema for schema in schemas if schema["$id"] == "quri-figure")
    validators = {}
    for ref in root["oneOf"]:
        schema = registry.contents(ref["$ref"])
        validators[schema["properties"]["kind"]["const"]] = Draft202012Validator(
            schema, registry=registry
        )
    return validators


def figure_problems(figure: Any) -> list[str]:
    """図の形式の問題を返す。空なら、learning-app が描ける。

    式が描けるか（関数の式を読めるか、範囲に点があるか）は learning-app だけが確かめる。
    式の読み取りを Python に写すと、同じ規則を 2 か所で保守することになるため。
    """
    if not isinstance(figure, dict):
        return ["The figure must be a JSON object."]
    validators = _validators()
    kind = figure.get("kind")
    if not isinstance(kind, str) or kind not in validators:
        return [f"`kind` must be one of: {', '.join(sorted(validators))}."]
    errors = sorted(validators[kind].iter_errors(figure), key=lambda error: list(error.path))
    if errors:
        return [f"{_location(error.absolute_path)}: {error.message}" for error in errors]
    return _drawing_problems(figure)


def _location(path: Any) -> str:
    return "/".join(str(part) for part in path) or "(root)"


def _drawing_problems(figure: dict[str, Any]) -> list[str]:
    """JSON Schema では書けない条件。同じ図の中の番号の参照、行や列や層の数、軸の範囲、点の数、木の大きさ。"""
    match figure["kind"]:
        case "function_plot":
            return _function_plot_problems(figure)
        case "steps":
            return _repeat_problems(figure.get("repeat"), len(figure["items"]), "items")
        case "stack":
            count = len(figure["blocks"])
            problems = _repeat_problems(figure.get("repeat"), count, "blocks")
            problems += [
                f"skips/{i}: `from` and `to` must be block indexes below {count}."
                for i, skip in enumerate(figure.get("skips", []))
                if skip["from"] >= count or skip["to"] >= count
            ]
            return problems
        case "sequence":
            count = len(figure["actors"])
            return [
                f"messages/{i}: `from` and `to` must be actor indexes below {count}."
                for i, message in enumerate(figure["messages"])
                if message["from"] >= count or message["to"] >= count
            ]
        case "grid":
            return [
                problem
                for p, panel in enumerate(figure["panels"])
                for problem in _grid_panel_problems(panel, f"panels/{p}")
            ]
        case "neural_network":
            return [
                problem
                for p, panel in enumerate(figure["panels"])
                for problem in _neural_network_panel_problems(panel, f"panels/{p}")
            ]
        case "tree":
            depth, leaves = _tree_shape(figure["root"])
            if depth > _MAX_TREE_DEPTH or leaves > _MAX_TREE_LEAVES:
                return [
                    f"root: the tree has {depth} levels and {leaves} leaves; "
                    f"use at most {_MAX_TREE_DEPTH} levels and {_MAX_TREE_LEAVES} leaves."
                ]
            return []
        case _:
            return []


def _grid_panel_problems(panel: dict[str, Any], at: str) -> list[str]:
    rows = len(panel["cells"])
    columns = len(panel["cells"][0])
    # 行ごとにマスの数が違うと、見出しと列がずれた表になる
    if any(len(row) != columns for row in panel["cells"]):
        return [f"{at}/cells: every row must have the same number of cells."]
    problems = [
        f"{at}/{key}: write at most {count} labels, one for each {name}."
        for key, count, name in (("col_labels", columns, "column"), ("row_labels", rows, "row"))
        if len(panel.get(key, [])) > count
    ]
    problems += [
        f"{at}/highlight: [{row}, {col}] is outside the cells."
        for row, col in _indexes(panel.get("highlight", []))
        if row >= rows or col >= columns
    ]
    return problems


def _neural_network_panel_problems(panel: dict[str, Any], at: str) -> list[str]:
    layers = len(panel["neurons"])
    problems = (
        [f"{at}/layer_labels: write at most {layers} labels, one for each layer."]
        if len(panel.get("layer_labels", [])) > layers
        else []
    )
    problems += [
        f"{at}/dropped: [{layer}, {neuron}] is not a neuron of the panel."
        for layer, neuron in _indexes(panel.get("dropped", []))
        if layer >= layers or neuron >= panel["neurons"][layer]
    ]
    # learning-app は共有する重みの位置が決まらないと、共有を色で示せないので図を出さない
    if panel.get("shared") and not _weights_placeable(panel):
        problems.append(
            f"{at}/shared: with shared weights, each next layer must have the same number of "
            "neurons as the layer before it, or that number - kernel + 1."
        )
    return problems


def _weights_placeable(panel: dict[str, Any]) -> bool:
    """learning-app の neural-network-layout.ts の sharesWeights と同じ。隣の層の数が畳み込みとして合うか。"""
    kernel = panel.get("kernel", _DEFAULT_KERNEL)
    neurons = panel["neurons"]
    return all(after in (before, before - kernel + 1) for before, after in pairwise(neurons))


def _indexes(pairs: list[list[float]]) -> list[tuple[int, int]]:
    # JSON Schema の integer は 1.0 も受け入れるので、リストの番号に使う前に整数にする
    return [(int(first), int(second)) for first, second in pairs]


def _repeat_problems(repeat: dict[str, Any] | None, count: int, items: str) -> list[str]:
    if repeat is None or repeat["from"] <= repeat["to"] < count:
        return []
    return [f"repeat: `from` <= `to` must be {items} indexes below {count}."]


def _function_plot_problems(figure: dict[str, Any]) -> list[str]:
    series = figure.get("series", [])
    data = figure.get("data", [])
    if not 0 < len(series) + len(data) <= _MAX_LINES:
        return [f"Draw 1 to {_MAX_LINES} lines in total with `series` and `data`."]
    problems = [
        f"{name}: `min` must be less than `max`."
        for name in ("x", "y")
        if "min" in (axis := figure.get(name, {})) and "max" in axis and axis["min"] >= axis["max"]
    ]
    # 対数の軸では 0 以下の点を描けない。learning-app は点を落とさず、図ごと出さない
    log_x = figure.get("x", {}).get("log", False)
    log_y = figure.get("y", {}).get("log", False)
    problems += [
        f"data/{i}: a log axis cannot show points at 0 or below."
        for i, line in enumerate(data)
        if any((log_x and x <= 0) or (log_y and y <= 0) for x, y in line["points"])
    ]
    problems += [
        f"marks/{i}: a log axis cannot show a line at 0 or below."
        for i, mark in enumerate(figure.get("marks", []))
        if log_x and mark["x"] <= 0
    ]
    return problems


def _tree_shape(node: dict[str, Any]) -> tuple[int, int]:
    children = node.get("children", [])
    if not children:
        return 1, 1
    shapes = [_tree_shape(child) for child in children]
    return 1 + max(depth for depth, _ in shapes), sum(leaves for _, leaves in shapes)
