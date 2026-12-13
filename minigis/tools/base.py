"""工具的骨架：一个工具 = 一份入参数据类 + 校验 + 一次执行。

为什么要有这一层

  面板上每个控件都得能回答"这个值行不行"。判断写在入参类里（不在前端、也不在
  端点里），前端点开面板、改一个值就 POST 一次 check，把 issues 按字段挂回对应
  控件下面：红字是"不满足就跑不了"，黄字是"能跑，但你大概会后悔"。
  errors 非空时执行按钮是灰的，所以 run 那边不用再考虑"参数缺一半"。

  执行不能挂在 HTTP 上：转 COG 是几十秒的 GDAL 子进程，镶嵌要逐块读元数据。
  提交后立刻回一个 job id，前端拿它轮询——阶段与真实百分比（GDAL 的进度流）
  都挂在 job 上，长任务不会变成"点完不知道在干嘛"。

三个约定

  · Issue.field 是**入参字段名**（source / paths / formula…），不是中文标题：
    前端按 slug 把字贴到控件下，文案本地化留在前端。
  · run 只接受"校验过"的 params，但仍会自己再校一遍（文件在两次请求之间
    可能被删掉）；两次都过才真干活。
  · run 的返回是 dict（已经 to_dict 的 DTO），端点原样塞进 job。
"""
from __future__ import annotations

import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import MISSING, dataclass, field, fields
from typing import Any, Callable, ClassVar, get_origin, get_type_hints

ERROR = "error"
WARNING = "warning"


@dataclass(frozen=True)
class Issue:
    """一条校验结果：落在哪个字段上、什么级别、说什么。"""
    field: str
    message: str
    level: str = ERROR

    def to_dict(self) -> dict[str, str]:
        return {"field": self.field, "message": self.message, "level": self.level}


@dataclass
class Check:
    """一次校验的全部产出：阻断项、提醒项、以及给面板补信息用的 detail。"""
    errors: list[Issue] = field(default_factory=list)
    warnings: list[Issue] = field(default_factory=list)
    detail: dict[str, Any] = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return not self.errors

    def fail(self, field_name: str, message: str) -> Check:
        self.errors.append(Issue(field_name, message, ERROR))
        return self

    def warn(self, field_name: str, message: str) -> Check:
        self.warnings.append(Issue(field_name, message, WARNING))
        return self

    def note(self, field_name: str, message: str) -> Check:
        """黄字但不算警告：例如"目录不存在，会自动建"这类纯提示。"""
        self.warnings.append(Issue(field_name, message, WARNING))
        return self

    def to_dict(self) -> dict[str, Any]:
        return {"ok": self.ok,
                "errors": [item.to_dict() for item in self.errors],
                "warnings": [item.to_dict() for item in self.warnings],
                "detail": self.detail}


def _text(form: dict[str, Any], key: str, default: str = "") -> str:
    value = form.get(key, default)
    return value.strip() if isinstance(value, str) else default


def _picks(form: dict[str, Any], key: str) -> list[str]:
    value = form.get(key)
    if not isinstance(value, (list, tuple)):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


def _number(form: dict[str, Any], key: str, default: int = 0) -> int:
    value = form.get(key, default)
    if isinstance(value, bool) or value in (None, ""):
        return default
    try:
        return int(float(str(value)))
    except (TypeError, ValueError):
        return default


def _flag(form: dict[str, Any], key: str, default: bool = False) -> bool:
    value = form.get(key, default)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return bool(value)


_KINDS: dict[Any, str] = {str: "text", int: "number", float: "number", bool: "flag"}


def signature(params: "type[Params]") -> list[dict[str, Any]]:
    """入参字段签名：面板、CLI、agent 都从这一处知道"能填哪几个键"。

    只描述形状（名字/类型/必填/默认），不描述规则——范围、枚举、路径存不存在
    仍然只在 validate 里判断，否则就出现"签名说行、校验说不行"的第二份真相。
    """
    hints = get_type_hints(params)
    out: list[dict[str, Any]] = []
    for item in fields(params):
        hint = hints.get(item.name, str)
        if get_origin(hint) is list:
            kind = "list"
        else:
            kind = _KINDS.get(hint, "text")
        required = item.default is MISSING and item.default_factory is MISSING
        out.append({
            "name": item.name,
            "kind": kind,
            "required": required,
            "default": None if required or item.default is MISSING else item.default,
        })
    return out


@dataclass
class Params:
    """入参数据类：字段就是面板上的控件，validate 只回答"哪些不满足"。"""

    @classmethod
    def from_form(cls, form: dict[str, Any] | None) -> "Params":
        """表单 dict -> 参数对象。缺的字段用默认值，多的字段忽略（不 500）。"""
        form = form if isinstance(form, dict) else {}
        known = {item.name for item in fields(cls)}
        return cls(**{key: value for key, value in form.items() if key in known})

    def validate(self) -> Check:                      # pragma: no cover - 子类实现
        raise NotImplementedError


class Tool:
    """一个工具：id 决定路由，params 决定表单，check 决定按钮灰不灰。"""

    id: ClassVar[str] = ""
    title: ClassVar[str] = ""
    brief: ClassVar[str] = ""
    params: ClassVar[type[Params]] = Params

    def check(self, form: dict[str, Any] | None) -> Check:
        return self.params.from_form(form).validate()

    def run(self, params: Params, report: Callable[[str, int], None]) -> dict[str, Any]:
        raise NotImplementedError

    def describe(self) -> dict[str, Any]:
        return {"id": self.id, "title": self.title, "brief": self.brief,
                "fields": signature(self.params)}


@dataclass
class Job:
    """一次执行：前端按 id 轮询；state 是唯一真相，别从 result 反推。"""
    id: str
    tool: str
    state: str = "queued"              # queued / running / done / error
    step: str = "排队中"
    percent: int = 0
    result: dict[str, Any] | None = None
    error: str = ""
    created: float = field(default_factory=time.time)
    updated: float = field(default_factory=time.time)

    def touch(self, step: str | None = None, percent: int | None = None) -> None:
        if step is not None:
            self.step = step
        if percent is not None:
            self.percent = max(0, min(100, int(percent)))
        self.updated = time.time()

    def to_dict(self) -> dict[str, Any]:
        return {"id": self.id, "tool": self.tool, "state": self.state,
                "step": self.step, "percent": self.percent,
                "result": self.result, "error": self.error,
                "elapsed": round(self.updated - self.created, 1)}


class Jobs:
    """内存作业表 + 两个工人。

    为什么只有两个工人：这些工具全是 GDAL 子进程，同一时间开四个只是在抢磁盘，
    排队反而更好看（前一个的进度条还在动，后一个显示"排队中"）。
    """

    def __init__(self, workers: int = 2, keep: int = 64) -> None:
        self._items: dict[str, Job] = {}
        self._lock = threading.Lock()
        self._keep = keep
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="mgis-tool")

    def submit(self, tool: Tool, params: Params) -> dict[str, Any]:
        job = Job(id=uuid.uuid4().hex[:12], tool=tool.id)
        with self._lock:
            self._items[job.id] = job
            self._prune()
        self._pool.submit(self._work, job, tool, params)
        return job.to_dict()

    def _work(self, job: Job, tool: Tool, params: Params) -> None:
        job.state, job.step = "running", "开始"
        job.touch()

        def report(step: str, percent: int) -> None:
            job.touch(step, percent)

        try:
            job.result = tool.run(params, report)
            job.state, job.step, job.percent = "done", "完成", 100
        except Exception as exc:                      # noqa: BLE001 - 作业要留住原文
            job.state, job.error, job.step = "error", str(exc), "失败"
        finally:
            job.touch()

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            return self._items.get(job_id)

    def _prune(self) -> None:
        """超过上限时先丢最老的已结束作业；还在跑的一个都不动。"""
        if len(self._items) <= self._keep:
            return
        finished = [(item.created, key) for key, item in self._items.items()
                    if item.state in ("done", "error")]
        for _, key in sorted(finished)[: len(self._items) - self._keep]:
            self._items.pop(key, None)


__all__ = ['Check', 'ERROR', 'Issue', 'Job', 'Jobs', 'Params', 'Tool', 'WARNING',
           '_flag', '_number', '_picks', '_text', 'signature']
