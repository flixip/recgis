"""桌面版后端入口：一个进程里同时跑 gisserver 与 ttserver。

Tauri 外壳负责找两个空闲端口，通过环境变量传进来：
  MINIGIS_PORT       gisserver（页面 + API），默认 8001
  MINIGIS_TILES_PORT ttserver（动态切片），默认 8000
数据目录由外壳传 MINIGIS_HOME，日志由外壳重定向到文件。
"""
from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path


def _prepare_runtime() -> Path:
    """把 PyInstaller 解出来的目录挂进 PATH，GDAL 命令行工具才能被 which 找到。"""
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    parts = [str(base / "bin"), str(base)]
    os.environ["PATH"] = os.pathsep.join(parts + [os.environ.get("PATH", "")])

    # conda 版 GDAL/PROJ 数据随包放在 _internal 下；命令行工具也读同一份
    for env_name, dirname in (("GDAL_DATA", "gdal_data"), ("PROJ_DATA", "proj_data"),
                              ("PROJ_LIB", "proj_data")):
        candidate = base / dirname
        if candidate.is_dir():
            os.environ.setdefault(env_name, str(candidate))
    return base


def _port(name: str, default: int) -> int:
    try:
        value = int(os.environ.get(name, default))
    except ValueError:
        return default
    return value if 0 < value < 65536 else default


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(line_buffering=True)
            sys.stderr.reconfigure(line_buffering=True)
        except (AttributeError, ValueError):
            pass

    _prepare_runtime()
    gis_port = _port("MINIGIS_PORT", 8001)
    tiles_port = _port("MINIGIS_TILES_PORT", 8000)
    os.environ.setdefault("TITILER_URL", f"http://127.0.0.1:{tiles_port}")

    import uvicorn
    from minigis.services.ttserver import app as tiles_app

    # gisserver 在 import 时读 TITILER_URL，必须放在设置环境变量之后
    from minigis.services.gisserver import app as gis_app

    tiles_server = uvicorn.Server(uvicorn.Config(
        tiles_app, host="127.0.0.1", port=tiles_port, log_level="info", access_log=False))
    gis_server = uvicorn.Server(uvicorn.Config(
        gis_app, host="127.0.0.1", port=gis_port, log_level="info", access_log=False))

    worker = threading.Thread(target=tiles_server.run, name="ttserver", daemon=True)
    worker.start()
    print(f"[minigis-desktop] tiles :{tiles_port}, gis :{gis_port}", flush=True)

    try:
        gis_server.run()
    finally:
        tiles_server.should_exit = True
        worker.join(timeout=3)
    return 0


if __name__ == "__main__":
    # 退出码 0 正常；导入或启动失败原样冒出来，外壳会把日志展示出来
    time.sleep(0)
    sys.exit(main())