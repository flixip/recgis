"""工具层：注册算子的入参校验、作业提交与轮询（cog/mosaic/expression/terrain）。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException

from minigis import tools

router = APIRouter()


@router.get("/api/tools")
def api_tools() -> dict[str, Any]:
    return {"tools": tools.catalog()}


@router.post("/api/tools/{tool_id}/check")
def api_tool_check(tool_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    tool = tools.get(tool_id)
    if tool is None:
        raise HTTPException(404, f"没有这个工具：{tool_id}")
    return tool.check(body).to_dict()


@router.post("/api/tools/{tool_id}/run")
def api_tool_run(tool_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    tool = tools.get(tool_id)
    if tool is None:
        raise HTTPException(404, f"没有这个工具：{tool_id}")
    check = tool.check(body)
    if not check.ok:
        # 前端按钮本来就该是灰的；真发过来只说明两边对不上，把第一条原因说清楚
        raise HTTPException(422, check.errors[0].message)
    return {"job": tools.JOBS.submit(tool, tool.params.from_form(body))}


@router.get("/api/tools/jobs/{job_id}")
def api_tool_job(job_id: str) -> dict[str, Any]:
    job = tools.JOBS.get(job_id)
    if job is None:
        raise HTTPException(404, "作业不存在（作业只活在内存里，服务重启就没了）")
    return {"job": job.to_dict()}
