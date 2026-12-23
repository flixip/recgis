"""把后端 GEE 算子注册表同步成前端 TS 元数据。

真源是 ``minigis/gee/operators.py`` 的 ``OPERATOR_SPECS`` / ``LAYER_OPS`` /
``METADATA_OP_CHOICES``。前端发布弹窗只消费生成出来的
``frontend/src/contract/gee_operators.generated.ts``，不再手抄算子标签、输入输出
类型与说明；新增/修改算子后跑一次本脚本即可。

用法：
  python scripts/sync_gee_metadata.py           # 写入生成文件
  python scripts/sync_gee_metadata.py --check   # 只检查是否已同步（CI/测试用）
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "frontend" / "src" / "contract" / "gee_operators.generated.ts"

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from minigis.gee.operators import (  # noqa: E402
    IC_REQUIRED, LAYER_OPS, METADATA_OP_CHOICES, OPERATOR_SPECS,
)

# 这三个是影像集合数据源的必填筛选，前端折叠进「影像集合」数据源表单，不单独出现在算子清单里。
SOURCE_FOLDED = frozenset(IC_REQUIRED)


def _spec_list() -> list[dict[str, Any]]:
    specs: list[dict[str, Any]] = []
    for name, raw in OPERATOR_SPECS.items():
        if name in SOURCE_FOLDED:
            continue
        raw_input = raw.get("input")
        input_value: Any = (
            list(raw_input) if isinstance(raw_input, (tuple, list)) else raw_input
        )
        specs.append({
            "name": name,
            "label": raw["label"],
            "input": input_value,
            "output": raw["output"],
            "summary": raw["summary"],
            "layer": name in LAYER_OPS,
        })
    return specs


def render() -> str:
    specs = _spec_list()
    lines = [
        "// 此文件由 scripts/sync_gee_metadata.py 自动生成，不要手改。",
        "// 真源：minigis/gee/operators.py 的 OPERATOR_SPECS / LAYER_OPS / METADATA_OP_CHOICES。",
        "// 改完算子注册表后运行：python scripts/sync_gee_metadata.py",
        "",
        "export interface GeeOperatorSpec {",
        "  name: string",
        "  label: string",
        "  input: string | string[] | null",
        "  output: string",
        "  summary: string",
        "  layer: boolean",
        "}",
        "",
        f"export type GeeOperatorName = {' | '.join(json.dumps(s['name'], ensure_ascii=False) for s in specs)}",
        "",
        "export const GEE_OPERATOR_SPECS: readonly GeeOperatorSpec[] = [",
    ]
    for spec in specs:
        lines.extend([
            "  {",
            f"    name: {json.dumps(spec['name'], ensure_ascii=False)},",
            f"    label: {json.dumps(spec['label'], ensure_ascii=False)},",
            f"    input: {json.dumps(spec['input'], ensure_ascii=False)},",
            f"    output: {json.dumps(spec['output'], ensure_ascii=False)},",
            f"    summary: {json.dumps(spec['summary'], ensure_ascii=False)},",
            f"    layer: {'true' if spec['layer'] else 'false'},",
            "  },",
        ])
    lines.extend([
        "]",
        "",
        "export const GEE_METADATA_OPS: readonly string[] = [",
        *[f"  {json.dumps(item, ensure_ascii=False)}," for item in METADATA_OP_CHOICES],
        "]",
        "",
    ])
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    content = render()
    if "--check" in argv:
        current = TARGET.read_text(encoding="utf-8") if TARGET.exists() else ""
        if current != content:
            print(f"前端 GEE 算子元数据未同步，请运行：python scripts/sync_gee_metadata.py")
            return 1
        print("GEE 算子元数据已同步")
        return 0
    TARGET.write_text(content, encoding="utf-8", newline="\n")
    print(f"已写入 {TARGET.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))