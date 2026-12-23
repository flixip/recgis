"""前后端 DTO 字段契约守卫。

前端 `frontend/src/contract/types.ts` 的接口是手写的；后端 dataclass 的
`to_dict()`（以及 GEE 等返回普通 dict 的函数）才是真源。这个脚本直接从两边的
源码里抽字段名做对照：

  * 后端返回的每个键，TS 接口里必须有同名字段（可带 `?`）；
  * TS 接口里的必填字段（不带 `?`），后端必须返回出来。

这样后端改字段名、删字段，或者前端把可选字段写成必填，都会在测试里当场报错，
不用等运行时看到 undefined 才发现。只解析字面量键，不执行后端代码。

用法：python scripts/check_contract.py
"""
from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "minigis" / "catalog"
GEE_BACKEND = ROOT / "minigis"
TS_TYPES = ROOT / "frontend" / "src" / "contract" / "types.ts"

# (后端文件, 后端类名, 前端接口名)
PAIRS: list[tuple[str, str, str]] = [
    ("model.py", "Sidecar", "SidecarDto"),
    ("model.py", "Resource", "ResourceDto"),
    ("model.py", "Skipped", "SkippedDto"),
    ("model.py", "View", "ViewDto"),
    ("model.py", "VectorLayer", "VectorLayerDto"),
    ("model.py", "VectorState", "VectorStateDto"),
    ("model.py", "CogState", "CogStateDto"),
    ("model.py", "Deletion", "DeletionDto"),
    ("model.py", "Conversion", "ConversionDto"),
    ("model.py", "Mosaic", "MosaicDto"),
    ("model.py", "BandStat", "BandStatDto"),
    ("model.py", "ClassBucket", "ClassBucketDto"),
    ("model.py", "RasterInfo", "RasterInfoDto"),
    ("model.py", "FieldSpec", "FieldSpecDto"),
    ("model.py", "GeometryCount", "GeometryCountDto"),
    ("model.py", "VectorInfo", "VectorInfoDto"),
    ("model.py", "AttributePage", "TableDto"),
    ("model.py", "ColumnSpec", "ColumnSpecDto"),
    ("model.py", "TableState", "TableStateDto"),
    ("model.py", "TablePage", "TablePageDto"),
    ("model.py", "ChartSpec", "ChartSpecDto"),
    ("model.py", "ChartSeries", "ChartSeriesDto"),
    ("model.py", "ChartData", "ChartDataDto"),
    ("model.py", "ChartSuggestion", "ChartSuggestionDto"),
    ("maps.py", "MapLayer", "MapLayerDto"),
    ("maps.py", "MapView", "MapViewDto"),
    ("maps.py", "Layout", "MapLayoutDto"),
    ("maps.py", "Chart", "ChartDto"),
    ("maps.py", "MapDoc", "MapDto"),
    ("publish.py", "Service", "ServiceDto"),
]

# 普通返回 dict 的函数：(minigis 包内相对路径, 函数名, TS 接口名)
FUNC_PAIRS: list[tuple[str, str, str]] = [
    ("gee/credentials.py", "check_connectivity", "GeeConnectivityDto"),
    ("gee/credentials.py", "_empty_credentials", "GeeCredentialDto"),
    ("gee/credentials.py", "_summarize_credentials", "GeeCredentialDto"),
    ("gee/credentials.py", "_idle_snapshot", "GeeAuthJobDto"),
    ("gee/session.py", "_snapshot_locked", "GeeSessionDto"),
    ("gee/dataset_index.py", "_normalize_record", "GeeDatasetDto"),
    ("gee/dataset_index.py", "snapshot", "GeeDatasetIndexDto"),
    ("gee/dataset_index.py", "search", "GeeDatasetSearchDto"),
    ("gee/assets.py", "_asset_item", "GeeAssetDto"),
    ("gee/assets.py", "list_project_assets", "GeeAssetsDto"),
    ("gee/service_runtime.py", "run_preview", "GeeRunResultDto"),
    ("gee/service_runtime.py", "layer_bands", "GeeLayerBandsDto"),
    ("gee/operators.py", "validate_service_config", "GeeServiceConfigDto"),
    ("services/api/gee_api.py", "api_gee_service_info", "GeeServiceInfoDto"),
]

# 类方法的返回 dict：(minigis 包内相对路径, 类名, 方法名, TS 接口名)
METHOD_PAIRS: list[tuple[str, str, str, str]] = [
    ("gee/credentials.py", "_AuthSession", "snapshot", "GeeAuthJobDto"),
    ("gee/download.py", "_Job", "to_dict", "GeeDownloadJobDto"),
]

# 返回 dict 里嵌套的字面量 dict：(minigis 包内相对路径, 类名, 方法名, 外层键, TS 接口名)
NESTED_PAIRS: list[tuple[str, str, str, str, str]] = [
    ("catalog/publish.py", "Service", "to_dict", "gee_run", "GeeRunSummaryDto"),
]


def _dict_keys(node: ast.Dict) -> set[str]:
    out: set[str] = set()
    for key in node.keys:
        if isinstance(key, ast.Constant) and isinstance(key.value, str):
            out.add(key.value)
    return out


def _to_dict_keys(path: Path, class_name: str) -> set[str]:
    """从类里 `to_dict` 的返回字典抽键：直接返回字面量，或先赋给局部变量再补键。"""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    cls = next((n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == class_name), None)
    if cls is None:
        raise LookupError(f"{path.name} 里找不到类 {class_name}")
    fn = next((n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == "to_dict"), None)
    if fn is None:
        raise LookupError(f"{class_name} 没有 to_dict")

    keys: set[str] = set()
    # 收集局部变量/返回上的字面量字典与下标赋值（如 out = {...}; out["k"] = v）
    for node in ast.walk(fn):
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            value = node.value
            if isinstance(value, ast.Dict):
                keys |= _dict_keys(value)
        if isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Store):
            if isinstance(node.slice, ast.Constant) and isinstance(node.slice.value, str):
                keys.add(node.slice.value)
    for node in ast.walk(fn):
        if isinstance(node, ast.Return) and isinstance(node.value, ast.Dict):
            keys |= _dict_keys(node.value)
    if not keys:
        raise LookupError(f"{class_name}.to_dict 没有找到字面量键")
    return keys


def _return_dict_keys(fn: ast.FunctionDef, label: str) -> set[str]:
    """从一个函数的返回语句抽顶层字面量键；也支持先赋给局部变量再补键的写法。"""
    keys: set[str] = set()
    returned_names: set[str] = set()
    for node in ast.walk(fn):
        if isinstance(node, ast.Return) and node.value is not None:
            if isinstance(node.value, ast.Dict):
                keys |= _dict_keys(node.value)
            elif isinstance(node.value, ast.Name):
                returned_names.add(node.value.id)
    for node in ast.walk(fn):
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            if isinstance(node.value, ast.Dict) and any(
                    isinstance(target, ast.Name) and target.id in returned_names
                    for target in targets):
                keys |= _dict_keys(node.value)
        if (isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Store)
                and isinstance(node.value, ast.Name) and node.value.id in returned_names
                and isinstance(node.slice, ast.Constant) and isinstance(node.slice.value, str)):
            keys.add(node.slice.value)
    if not keys:
        raise LookupError(f"{label} 没有找到字面量返回键")
    return keys


def _function_keys(rel_path: str, func_name: str) -> set[str]:
    path = GEE_BACKEND / rel_path
    tree = ast.parse(path.read_text(encoding="utf-8"))
    fn = next((n for n in tree.body
               if isinstance(n, ast.FunctionDef) and n.name == func_name), None)
    if fn is None:
        raise LookupError(f"{rel_path} 里找不到函数 {func_name}")
    return _return_dict_keys(fn, f"{rel_path}:{func_name}")


def _method_keys(rel_path: str, class_name: str, method_name: str) -> set[str]:
    path = GEE_BACKEND / rel_path
    tree = ast.parse(path.read_text(encoding="utf-8"))
    cls = next((n for n in tree.body
                if isinstance(n, ast.ClassDef) and n.name == class_name), None)
    if cls is None:
        raise LookupError(f"{rel_path} 里找不到类 {class_name}")
    fn = next((n for n in cls.body
               if isinstance(n, ast.FunctionDef) and n.name == method_name), None)
    if fn is None:
        raise LookupError(f"{class_name} 没有 {method_name}")
    return _return_dict_keys(fn, f"{rel_path}:{class_name}.{method_name}")


def _nested_method_keys(rel_path: str, class_name: str, method_name: str,
                        outer_key: str) -> set[str]:
    path = GEE_BACKEND / rel_path
    tree = ast.parse(path.read_text(encoding="utf-8"))
    cls = next((n for n in tree.body
                if isinstance(n, ast.ClassDef) and n.name == class_name), None)
    if cls is None:
        raise LookupError(f"{rel_path} 里找不到类 {class_name}")
    fn = next((n for n in cls.body
               if isinstance(n, ast.FunctionDef) and n.name == method_name), None)
    if fn is None:
        raise LookupError(f"{class_name} 没有 {method_name}")
    for node in ast.walk(fn):
        if not (isinstance(node, ast.Return) and isinstance(node.value, ast.Dict)):
            continue
        for key, value in zip(node.value.keys, node.value.values):
            if not (isinstance(key, ast.Constant) and key.value == outer_key):
                continue
            if isinstance(value, ast.IfExp):
                value = value.body
            if isinstance(value, ast.Dict):
                return _dict_keys(value)
    raise LookupError(f"{class_name}.{method_name} 返回里没有字面量键 {outer_key}")


def _check_one(interfaces: dict[str, dict[str, bool]], got: set[str],
               iface_name: str, label: str) -> list[str]:
    if iface_name not in interfaces:
        return [f"types.ts 缺少接口 {iface_name}（对应 {label}）"]
    props = interfaces[iface_name]
    problems: list[str] = []
    missing_in_ts = sorted(got - props.keys())
    if missing_in_ts:
        problems.append(f"{label} -> {iface_name}：后端有但 TS 没声明 {missing_in_ts}")
    missing_in_py = sorted(k for k, optional in props.items() if not optional and k not in got)
    if missing_in_py:
        problems.append(f"{label} -> {iface_name}：TS 必填但后端没返回 {missing_in_py}")
    return problems


def _ts_interfaces(text: str) -> dict[str, dict[str, bool]]:
    """解析 TS interface 的顶层属性 -> 是否可选（`?`）。去注释，按花括号深度判断。"""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    text = re.sub(r"//[^\n]*", "", text)
    out: dict[str, dict[str, bool]] = {}
    for match in re.finditer(r"export\s+interface\s+(\w+)\s*(?:extends[^{]+)?\{", text):
        name = match.group(1)
        start = match.end()
        depth = 1
        i = start
        while i < len(text) and depth:
            if text[i] == "{":
                depth += 1
            elif text[i] == "}":
                depth -= 1
            i += 1
        body = text[start:i - 1]
        props: dict[str, bool] = {}
        # 只取顶层（花括号深度 0）的 `name?: type` 属性
        depth = 0
        top_lines: list[str] = []
        seg: list[str] = []
        for ch in body:
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            seg.append(ch)
            if ch == "\n" and depth == 0:
                top_lines.append("".join(seg))
                seg = []
        top_lines.append("".join(seg))
        for line in top_lines:
            m = re.match(r"\s*(\w+)(\?)?\s*:", line)
            if m:
                props[m.group(1)] = bool(m.group(2))
        out[name] = props
    return out


def check() -> list[str]:
    interfaces = _ts_interfaces(TS_TYPES.read_text(encoding="utf-8"))
    problems: list[str] = []
    for filename, cls_name, iface_name in PAIRS:
        got = _to_dict_keys(BACKEND / filename, cls_name)
        problems += _check_one(interfaces, got, iface_name, cls_name)
    for rel_path, func_name, iface_name in FUNC_PAIRS:
        got = _function_keys(rel_path, func_name)
        problems += _check_one(interfaces, got, iface_name, f"{rel_path}:{func_name}")
    for rel_path, class_name, method_name, iface_name in METHOD_PAIRS:
        got = _method_keys(rel_path, class_name, method_name)
        problems += _check_one(interfaces, got, iface_name, f"{class_name}.{method_name}")
    for rel_path, class_name, method_name, outer_key, iface_name in NESTED_PAIRS:
        got = _nested_method_keys(rel_path, class_name, method_name, outer_key)
        problems += _check_one(
            interfaces, got, iface_name, f"{class_name}.{method_name}.{outer_key}")
    return problems


def main() -> int:
    problems = check()
    if problems:
        print("契约不一致：")
        for item in problems:
            print("  -", item)
        return 1
    total = len(PAIRS) + len(FUNC_PAIRS) + len(METHOD_PAIRS) + len(NESTED_PAIRS)
    print(f"契约一致：{total} 组 DTO 字段对齐"
          f"（类 {len(PAIRS)} / 函数 {len(FUNC_PAIRS)} / 方法 {len(METHOD_PAIRS)}"
          f" / 嵌套 {len(NESTED_PAIRS)}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())