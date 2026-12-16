"""e2e 用到的外部资源：服务端 API 的薄封装、测试数据路径、截图目录。

和 conftest 分开是为了能被剧本直接 import——conftest 是 pytest 专用的，
`from conftest import X` 在收集阶段会撞上同名模块。
"""
from __future__ import annotations

import json
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

BASE = "http://127.0.0.1:8001"
DATA = Path(r"E:\github\minigis\test_data")
COG = DATA / "2019_autumn.cog.tif"
TIF = DATA / "2019_autumn.tif"
VECTOR = DATA / "河南省.geojson"
SHOTS = Path(__file__).resolve().parents[2] / "run" / "shots" / "e2e"


class Api:
    """对 gisserver 的最小封装：剧本用它布置起点，不经过界面。"""

    def __init__(self, base: str = BASE) -> None:
        self.base = base

    def call(self, path: str, method: str = "GET", payload: dict | None = None) -> dict:
        body = json.dumps(payload).encode() if payload is not None else None
        headers = {"content-type": "application/json"} if body else {}
        request = Request(self.base + path, data=body, headers=headers, method=method)
        with urlopen(request, timeout=60) as response:
            raw = response.read()
        return json.loads(raw) if raw else {}

    def services(self) -> list[dict]:
        return self.call("/api/services").get("services", [])

    def maps(self) -> list[dict]:
        return self.call("/api/maps").get("maps", [])

    def clear_maps(self) -> None:
        """地图也要清：同名会挂 v1，不清的话第二条剧本量到的是上一轮留下的那张。"""
        for doc in self.maps():
            self.call(f"/api/maps/{doc['id']}", "DELETE")

    def clear(self) -> None:
        for service in self.services():
            self.call(f"/api/services/{service['id']}", "DELETE")

    def mount(self, path: Path = DATA) -> dict:
        return self.call("/api/catalog/mount", "POST", {"path": str(path)})

    def publish(self, path: Path, **extra) -> dict:
        return self.call("/api/services", "POST", {"path": str(path), **extra})

    def patch(self, service_id: str, payload: dict) -> dict:
        return self.call(f"/api/services/{service_id}", "PATCH", payload)

    def delete(self, service_id: str) -> dict:
        return self.call(f"/api/services/{service_id}", "DELETE")

    def spec(self, service_id: str) -> dict:
        return self.call(f"/api/services/{service_id}/spec")

    def tile_status(self, service_id: str, z: int = 10, x: int = 836, y: int = 404) -> tuple:
        """真去要一张瓦片：算法名写错 titiler 会 400/500，出得来图就说明它真被认了。"""
        url = f"{self.base}/api/services/{service_id}/tiles/{z}/{x}/{y}.png"
        try:
            with urlopen(url, timeout=60) as response:
                return response.status, response.headers.get_content_type()
        except HTTPError as error:
            return error.code, error.read()[:120].decode("utf-8", "replace")

    def service_named(self, name: str) -> dict | None:
        return next((item for item in self.services() if item.get("name") == name), None)
