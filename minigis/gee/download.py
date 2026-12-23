"""GEE 影像下载作业：后台串行跑 geedim，按瓦片回报进度。

为什么自己薄封装 geedim 2.0：
- geemap.download_ee_image 只是旧版 geedim.BaseImage 的包装，还会拉一堆重依赖；
  geemap.ee_export_image 走单请求 getDownloadURL，大图会撞 50MB 上限且没有进度回调。
- geedim 2.0 的 ImageAccessor (image.gd.prepareForExport / toGeoTIFF) 会按分辨率
  与 CRS 自动分块，内部用 tqdm 逐瓦片迭代，正好能拿来推进度。
- geedim 自己的 aiohttp ClientSession 不读系统代理（当前 Windows 系统代理不在
  urllib.getproxies() 里），这里把它的 AsyncRunner 换成显式走项目代理的版本。

同一时刻只跑一个下载作业；进度靠前端轮询 GET /api/gee/downloads/current。
"""
from __future__ import annotations

import contextlib
import copy
import os
import queue
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from minigis.gee import credentials
from minigis.gee import service_runtime as gee_runtime
from minigis.gee import session as gee_session

# 阶段占用区间：准备 0–8%，瓦片 8–95%，收尾 95–100%
_TILES_START = 8
_TILES_END = 95
_DEFAULT_SCALE = 100.0
_MIN_SCALE = 0.1
_MAX_SCALE = 100000.0
_DEFAULT_CRS = "EPSG:4326"
_BAD_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


class DownloadError(Exception):
    """下载参数 / 状态错误（API 层转 4xx）。"""


class DownloadBusyError(DownloadError):
    """已有下载作业在跑。"""


def _now() -> float:
    return round(time.time(), 3)


def clean_error(exc: BaseException) -> str:
    text = str(exc).strip() or exc.__class__.__name__
    text = " ".join(text.split())
    return text[:600]


def normalize_filename(raw: Any, default_stem: str) -> str:
    """只允许纯文件名（不认路径），统一 .tif 后缀；非法字符替换成下划线。"""
    name = str(raw).strip() if raw is not None else ""
    if not name:
        name = default_stem
    name = name.replace("/", "_").replace("\\", "_")
    name = Path(name).name
    if _BAD_FILENAME.search(name):
        name = _BAD_FILENAME.sub("_", name)
    name = name.strip(" .")
    if not name:
        name = "gee_image"
    suffix = Path(name).suffix
    if suffix.lower() in (".tif", ".tiff"):
        stem = name[: -len(suffix)] or "gee_image"
        suffix = ".tif"
    else:
        stem = name
        suffix = ".tif"
    stem = stem.strip(" .") or "gee_image"
    return f"{stem[:80]}{suffix}"


def normalize_scale(raw: Any) -> float:
    if raw is None or raw == "":
        return _DEFAULT_SCALE
    try:
        value = float(raw)
    except (TypeError, ValueError) as exc:
        raise DownloadError("分辨率请输入数字（单位：米）") from exc
    if not (value == value) or value <= 0:  # NaN / 负数
        raise DownloadError("分辨率必须大于 0 米")
    if value < _MIN_SCALE:
        raise DownloadError(f"分辨率不能小于 {_MIN_SCALE} 米")
    if value > _MAX_SCALE:
        raise DownloadError(f"分辨率不能大于 {_MAX_SCALE:g} 米")
    return value


def normalize_crs(raw: Any) -> str:
    crs = str(raw).strip() if raw is not None else ""
    if not crs:
        return _DEFAULT_CRS
    if len(crs) > 160 or "\n" in crs or "\r" in crs:
        raise DownloadError("坐标系不合法（示例：EPSG:4326 或 EPSG:32649）")
    if not re.fullmatch(r"[A-Za-z0-9_:.+ -]+", crs):
        raise DownloadError("坐标系不合法（示例：EPSG:4326 或 EPSG:32649）")
    return crs


def normalize_bands(raw: Any) -> list[str]:
    """下载波段列表；空表示「全部波段」。

    接受字符串（逗号 / 空格分隔）或字符串列表；去掉空白与重复项但保留顺序。
    这里只做形状校验，波段名是否存在于影像里由后台作业结合 ee.Image 校验。
    """
    if raw is None:
        return []
    if isinstance(raw, str):
        parts = re.split(r"[,\s]+", raw.strip()) if raw.strip() else []
    elif isinstance(raw, (list, tuple)):
        parts = [str(item).strip() for item in raw]
    else:
        raise DownloadError("下载波段格式不正确（需要波段名列表）")
    out: list[str] = []
    for part in parts:
        if not part:
            continue
        if len(part) > 120:
            raise DownloadError(f"波段名过长：{part[:20]}…")
        if part not in out:
            out.append(part)
    if len(out) > 512:
        raise DownloadError("一次最多选择 512 个波段")
    return out


def region_from_bounds(bounds: Any) -> list[float]:
    """服务里存的图层范围 [[south, west], [north, east]] -> [west, south, east, north]。"""
    try:
        (south, west), (north, east) = bounds
        west, south, east, north = float(west), float(south), float(east), float(north)
    except Exception as exc:  # noqa: BLE001
        raise DownloadError("这个图层没有有效的范围（bounds），请先重新发布该 GEE 服务") from exc
    if not (west < east and south < north):
        raise DownloadError("图层范围无效（bounds 需要满足 south<north 且 west<east）")
    return [west, south, east, north]


# ------------------------------------------------------------ geedim 代理与进度钩子

_PROXY_RUNNER_URL: str | None = None
_PROXY_LOCK = threading.Lock()


def _proxy_url() -> str | None:
    try:
        value = credentials.resolve_proxy()[0]
        return str(value).strip() or None
    except Exception:  # noqa: BLE001
        return None


def _ensure_geedim_proxy() -> None:
    """给 geedim 的 AsyncRunner 单例注入走系统代理的 aiohttp session。

    geedim.utils.AsyncRunner 是 @singleton 装饰过的 getter（返回唯一实例），
    所以拿到这个实例设置 `_session` 后，tile.py 里 `utils.AsyncRunner()` 拿到的
    也是同一份带 proxy 的 session。默认它创建的 ClientSession 不读系统代理。
    """
    global _PROXY_RUNNER_URL
    import aiohttp
    import geedim.utils as gu

    proxy = _proxy_url()
    with _PROXY_LOCK:
        runner = gu.AsyncRunner()
        if runner._session is not None and _PROXY_RUNNER_URL == proxy:
            return
        if runner._session is not None:
            old = runner._session
            runner._session = None

            async def close_old() -> None:
                await old.close()

            with contextlib.suppress(Exception):
                runner.run(close_old())

        async def create_session():
            timeout = aiohttp.ClientTimeout(
                total=600, sock_connect=30, ceil_threshold=5)
            return aiohttp.ClientSession(
                raise_for_status=True, timeout=timeout,
                proxy=proxy or None,
            )

        runner._session = runner.run(create_session())
        _PROXY_RUNNER_URL = proxy


class _TileProgress:
    """替代 geedim 内部 tqdm 的最小迭代器，只上报 (done, total)。"""

    def __init__(self, iterable: Any, total: int | None,
                 on_event: Callable[[int, int | None], None]) -> None:
        self._iterable = iterable
        self._total = total
        self._on_event = on_event
        self._done = 0

    def __enter__(self) -> "_TileProgress":
        self._on_event(0, self._total)
        return self

    def __exit__(self, *exc: Any) -> bool:
        return False

    def __iter__(self):
        for item in self._iterable:
            yield item
            self._done += 1
            self._on_event(self._done, self._total)

    # geedim/tqdm 可能会顺手调这些，给个空实现兜底
    def set_description(self, *_args: Any, **_kwargs: Any) -> None:
        pass

    def set_postfix(self, *_args: Any, **_kwargs: Any) -> None:
        pass

    def update(self, *_args: Any, **_kwargs: Any) -> None:
        pass

    def close(self) -> None:
        pass


@contextlib.contextmanager
def _capture_tile_progress(on_event: Callable[[int, int | None], None]):
    import geedim.utils as gu

    original = gu.auto_leave_tqdm

    def hooked(iterable: Any, total: int | None = None, **kwargs: Any):
        return _TileProgress(iterable, total, on_event)

    gu.auto_leave_tqdm = hooked  # type: ignore[assignment]
    try:
        yield
    finally:
        gu.auto_leave_tqdm = original  # type: ignore[assignment]


@dataclass
class _Job:
    id: str
    service_id: str
    service_name: str
    layer_id: str
    layer_name: str
    filename: str
    path: Path
    temp_path: Path
    root: Path
    scale: float
    crs: str
    config: dict[str, Any] = field(repr=False)
    bands: list[str] = field(default_factory=list, repr=False)
    # 发布时冻结的源影像全部波段；用于校验所选波段，避免下载时再向 GEE 要 bandNames
    available_bands: list[str] = field(default_factory=list, repr=False)
    status: str = "queued"
    progress: int = 0
    tiles_done: int = 0
    tiles_total: int = 0
    bytes: int = 0
    error: str | None = None
    created_at: float = field(default_factory=_now)
    updated_at: float = field(default_factory=_now)
    finished_at: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "service_id": self.service_id,
            "service_name": self.service_name,
            "layer_id": self.layer_id,
            "layer_name": self.layer_name,
            "filename": self.filename,
            "path": str(self.path),
            "scale": self.scale,
            "crs": self.crs,
            "bands": list(self.bands),
            "status": self.status,
            "progress": self.progress,
            "tiles_done": self.tiles_done,
            "tiles_total": self.tiles_total,
            "bytes": self.bytes,
            "error": self.error,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "finished_at": self.finished_at,
        }


ProgressFn = Callable[[int, int | None], None]
RunnerFn = Callable[[_Job, ProgressFn], None]


def run_geedim_job(job: _Job, on_event: ProgressFn) -> None:
    """在工作线程里把服务链编译成 ee.Image，再用 geedim 分块下载到 job.temp_path。"""
    ee = gee_session.require_ee()
    # 先导入/初始化 ee 再 import geedim，避开独立 import ee 的 metadata 慢路径
    import geedim  # noqa: F401

    _, outputs = gee_runtime.compile_chain(ee, job.config)
    output = next(
        (item for item in outputs if str(item["layer"].get("id")) == job.layer_id), None)
    if output is None:
        raise DownloadError(f"服务里找不到输出图层「{job.layer_name}」")
    image = output["image"]
    if job.bands:
        available = list(job.available_bands)
        if not available:
            # 兜底：老服务没有冻结波段记录时才向 GEE 要一次
            available_raw = image.bandNames().getInfo() or []
            available = ([str(name) for name in available_raw]
                         if isinstance(available_raw, list) else [])
        missing = [name for name in job.bands if name not in available]
        if missing:
            shown = "、".join(missing[:8]) + ("…" if len(missing) > 8 else "")
            avail_shown = "、".join(available[:20]) + ("…" if len(available) > 20 else "")
            raise DownloadError(
                f"所选波段不存在：{shown}；可用波段：{avail_shown or '（无）'}")
        image = image.select(list(job.bands))
    bounds = output["layer"].get("bounds") or job.config.get("bounds")
    west, south, east, north = region_from_bounds(bounds)
    region = ee.Geometry.Rectangle(
        [west, south, east, north], proj="EPSG:4326", geodesic=False)

    _ensure_geedim_proxy()
    with _capture_tile_progress(on_event):
        prep = image.gd.prepareForExport(region=region, scale=job.scale, crs=job.crs)
        prep.gd.toGeoTIFF(str(job.temp_path), overwrite=True)


class DownloadManager:
    """单活动作业的下载管理器；只在内存里记最新作业，产物写到目标目录。"""

    def __init__(self, runner: RunnerFn | None = None) -> None:
        self._runner: RunnerFn = runner or run_geedim_job
        self._lock = threading.RLock()
        self._active: _Job | None = None
        self._latest: _Job | None = None
        self._thread: threading.Thread | None = None
        self._queue: queue.Queue[_Job] = queue.Queue()

    # -------- 只读查询

    def current(self) -> dict[str, Any] | None:
        with self._lock:
            return self._latest.to_dict() if self._latest is not None else None

    def active(self) -> dict[str, Any] | None:
        with self._lock:
            return self._active.to_dict() if self._active is not None else None

    def wait_idle(self, timeout: float = 10.0) -> None:
        """测试用：等当前后台作业结束。"""
        deadline = time.time() + timeout
        while time.time() < deadline:
            with self._lock:
                if self._active is None:
                    return
            time.sleep(0.01)

    # -------- 启动作业

    def start(
        self,
        *,
        service_id: str,
        service_name: str,
        layer_id: str,
        layer_name: str,
        config: dict[str, Any],
        root: Path,
        scale: Any = None,
        crs: Any = None,
        filename: Any = None,
        bands: Any = None,
        available_bands: Any = None,
    ) -> dict[str, Any]:
        scale_value = normalize_scale(scale)
        crs_value = normalize_crs(crs)
        bands_value = normalize_bands(bands)
        available_value = ([str(name).strip() for name in available_bands
                            if str(name).strip()]
                           if isinstance(available_bands, (list, tuple)) else [])
        default_stem = f"{service_name}_{layer_name}"
        filename_value = normalize_filename(filename, default_stem)

        with self._lock:
            if self._active is not None:
                raise DownloadBusyError("已有影像下载任务在运行，等它结束再开始下一个")
            root_path = Path(root)
            if not str(root_path).strip():
                raise DownloadError("还没有可用目录，先把一个文件夹接入目录再下载")
            try:
                root_path.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise DownloadError(f"下载目录不可写：{exc}") from exc

            filename_value = self._unique_name_locked(root_path, filename_value)
            job_id = uuid.uuid4().hex[:10]
            target = root_path / filename_value
            job = _Job(
                id=job_id,
                service_id=service_id,
                service_name=service_name,
                layer_id=layer_id,
                layer_name=layer_name,
                filename=filename_value,
                path=target,
                temp_path=root_path / f".gee-download-{job_id}.tif",
                root=root_path,
                scale=scale_value,
                crs=crs_value,
                config=copy.deepcopy(config),
                bands=bands_value,
                available_bands=available_value,
            )
            self._active = job
            self._latest = job
            self._queue.put(job)
            # 单个常驻工作线程：geedim 的 AsyncRunner 单例把事件循环 / session
            # 绑在第一次跑它的线程上，所有下载固定在这条线程里跑，不跨线程复用。
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(
                    target=self._loop, name="gee-download-worker", daemon=True)
                self._thread.start()
            return job.to_dict()

    @staticmethod
    def _unique_name_locked(root: Path, filename: str) -> str:
        target = root / filename
        if not target.exists():
            return filename
        stem = target.stem
        suffix = target.suffix or ".tif"
        index = 2
        while True:
            candidate = f"{stem}_{index}{suffix}"
            if not (root / candidate).exists():
                return candidate
            index += 1

    # -------- 工作线程

    def _loop(self) -> None:
        while True:
            job = self._queue.get()
            self._worker(job)

    def _update(self, job: _Job, **changes: Any) -> None:
        with self._lock:
            for key, value in changes.items():
                setattr(job, key, value)
            job.updated_at = _now()

    def _on_tile(self, job: _Job, done: int, total: int | None) -> None:
        with self._lock:
            job.tiles_done = max(0, int(done))
            if total is not None and total > 0:
                job.tiles_total = int(total)
            span = _TILES_END - _TILES_START
            if job.tiles_total > 0:
                ratio = min(1.0, max(0.0, job.tiles_done / job.tiles_total))
                job.progress = max(job.progress, _TILES_START + int(span * ratio))
            else:
                job.progress = max(job.progress, _TILES_START)
            job.status = "downloading"
            job.updated_at = _now()

    def _worker(self, job: _Job) -> None:
        try:
            self._update(job, status="preparing", progress=2)
            self._runner(job, lambda done, total=None: self._on_tile(job, done, total))
            self._update(job, status="finalizing", progress=97)
            if not job.temp_path.exists() or job.temp_path.stat().st_size <= 0:
                raise DownloadError("geedim 没有生成有效的 GeoTIFF 文件")
            os.replace(job.temp_path, job.path)
            size = job.path.stat().st_size
            with self._lock:
                job.bytes = size
                job.status = "done"
                job.progress = 100
                job.error = None
                job.finished_at = _now()
                job.updated_at = job.finished_at
                self._active = None
        except Exception as exc:  # noqa: BLE001
            with contextlib.suppress(OSError):
                if job.temp_path.exists():
                    job.temp_path.unlink()
            message = clean_error(exc)
            if not isinstance(exc, (DownloadError, gee_session.GeeSessionError)):
                message = f"下载失败：{message}"
            with self._lock:
                job.status = "error"
                job.error = message
                job.finished_at = _now()
                job.updated_at = job.finished_at
                self._active = None


MANAGER = DownloadManager()