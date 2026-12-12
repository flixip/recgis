"""渲染形态的截图夹具：四种形态各截一张，用来肉眼比对表单与出图是否一致。

不是门禁（门禁是 test/ui 下那几条 e2e 剧本），这是"改完样式看一眼"的辅助脚本：
它只保证有一份可发布的服务，然后依次切四个形态截图。

跑法：
    E:\\miniconda3\\python.exe run\\render-shots.py
前置：run/ctl.ps1 start（8000 + 8001 都在跑）。
"""
from __future__ import annotations

import json
import pathlib
import urllib.request

from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8001"
DATA = pathlib.Path(r"E:\github\minigis\test_data")
COG = DATA / "2019_autumn.cog.tif"
SHOTS = pathlib.Path(__file__).resolve().parent / "shots"
MODES = [("rgb", "RGB"), ("continuous", "连续"), ("unique", "唯一值"), ("classes", "分级")]


def post(path: str, payload: dict) -> dict:
    request = urllib.request.Request(
        BASE + path, data=json.dumps(payload).encode(),
        headers={"content-type": "application/json"}, method="POST")
    return json.loads(urllib.request.urlopen(request, timeout=60).read())


def ensure_service() -> str:
    """有就复用，没有就发布一份（发布门槛与界面一致：栅格要有概览）。"""
    post("/api/catalog/mount", {"path": str(DATA)})
    services = json.loads(urllib.request.urlopen(BASE + "/api/services", timeout=15).read())
    for row in services["services"]:
        if row["path"] and pathlib.Path(row["path"]) == COG:
            return row["id"]
    return post("/api/services", {"path": str(COG)})["id"]


def main() -> None:
    SHOTS.mkdir(exist_ok=True)
    ensure_service()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page.goto(BASE + "/", wait_until="networkidle")
        page.get_by_role("tab", name="服务").click()
        page.locator(".mgis-list .mgis-item", has_text=COG.stem).first \
            .locator("[title='属性与渲染参数']").click()
        page.get_by_role("tab", name="可视化").click()
        page.wait_for_selector(".mgis-render")
        for key, label in MODES:
            radio = page.get_by_role("radio", name=label)
            if radio.is_disabled():
                print(f"  {key} -> 跳过（这份数据做不了这一档）")
                continue
            radio.click()
            page.wait_for_timeout(250)
            page.mouse.move(4, 4)
            page.screenshot(path=str(SHOTS / f"render-mode-{key}.png"))
            print(f"  {key} -> run/shots/render-mode-{key}.png")
        browser.close()


if __name__ == "__main__":
    main()
