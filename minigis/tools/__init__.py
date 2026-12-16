"""tools：面朝"人要在面板上点一下"的一组算子。

三个工具共用同一套骨架（见 base.py）：

  Params   入参数据类，validate() 一次把该说的都说完（errors 阻断 / warnings 提醒）
  Tool     一个 id + 一份 Params + run(params, report)
  Jobs     提交即回 id，前端轮询；进度来自 GDAL 的百分比流，不是匀速假条

当前这三个都是"栅格进、栅格描述出"：

  cog         任意栅格 -> 一份新的 COG（产物另写，不动源）
  mosaic      多块 COG -> 一份 .mosjson 索引（虚拟栅格）
  expression  一条公式 -> 一份渲染参数（源不动，公式跟着渲染走）

发布服务不在工具里：run 只产出"能发布的东西"（产物路径 / 渲染参数），
发布与否交给前端那一下（COG 完成后面板会问一句）——工具层因此不认识服务层，
换一天把服务换成别的什么，这三个文件一行都不用改。
"""
from __future__ import annotations

from minigis.tools.base import Check, Issue, Job, Jobs, Params, Tool
from minigis.tools.cog import CogInplaceParams, CogInplaceTool, CogParams, CogTool
from minigis.tools.expression import ExpressionParams, ExpressionTool
from minigis.tools.mosaic import MosaicParams, MosaicTool

# 注册顺序 = 面板上的按钮顺序：先转 COG，再拼，最后算公式
_REGISTERED: tuple[Tool, ...] = (CogTool(), MosaicTool(), ExpressionTool())
TOOLS: dict[str, Tool] = {tool.id: tool for tool in _REGISTERED}

# 一个进程一张表：作业只活在内存里（重启即丢），结果落在文件/服务里，不需要恢复
JOBS = Jobs()
# 原地转 COG 只供开始页发布前置使用，不挂进工具目录（不进算子面板）
INPLACE_COG = CogInplaceTool()


def get(tool_id: str) -> Tool | None:
    return TOOLS.get(tool_id)


def catalog() -> list[dict[str, str]]:
    return [tool.describe() for tool in _REGISTERED]


__all__ = ['Check', 'Issue', 'JOBS', 'Job', 'Jobs', 'Params', 'TOOLS', 'Tool',
           'INPLACE_COG', 'CogParams', 'CogTool', 'CogInplaceParams', 'CogInplaceTool',
           'ExpressionParams', 'ExpressionTool', 'MosaicParams', 'MosaicTool',
           'catalog', 'get']
