"""图层管理器的浏览器冒烟：真起 chromium 点一遍，顺带截图。

跑之前得有两个服务在跑：run/ctl.ps1 start（8000 titiler + 8001 gisserver），
并且 test_data 已在 catalog 里挂上——脚本自己会去 POST mount，重复挂也没事。

跑法：
    E:\\miniconda3\\python.exe run\\ui-smoke.py
截图落在 run/shots/ 下。
"""
from __future__ import annotations

import json
import pathlib
import sys
import urllib.request

from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8001"
ROOT = r"E:\github\minigis\test_data"
SHOTS = pathlib.Path(__file__).resolve().parent / "shots"

failures: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(("  ok   " if ok else "  FAIL ") + name + (f"  [{detail}]" if detail else ""))
    if not ok:
        failures.append(name)


def post(path: str, payload: dict) -> dict:
    request = urllib.request.Request(
        BASE + path,
        data=json.dumps(payload).encode(),
        headers={"content-type": "application/json"},
    )
    return json.loads(urllib.request.urlopen(request, timeout=15).read())


def panes(page) -> list[dict]:
    """图层 pane 现状：zIndex 就是叠放关系，子元素数量就是"画没画出来"。"""
    return page.evaluate(
        """() => Array.from(document.querySelectorAll('.leaflet-pane'))
            .filter((node) => node.className.includes('mgis-pane'))
            .map((node) => ({
              name: node.className,
              z: node.style.zIndex,
              kids: node.querySelectorAll('img,svg').length,
            }))"""
    )


def row_names(page) -> list[str]:
    return page.locator(".mgis-layer-item .mgis-layer-name").all_inner_texts()


def main() -> int:
    SHOTS.mkdir(exist_ok=True)
    post("/api/catalog/mount", {"path": ROOT})

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page_errors: list[str] = []
        page.on("pageerror", lambda error: page_errors.append(str(error)))
        page.goto(BASE + "/", wait_until="networkidle")

        # 0. 详情浮层：栅格只有 General 一页，矢量多一页属性表
        modal = page.locator(".mgis-modal")
        page.locator(".mgis-item", has_text="2019_autumn.tif").first.click()
        modal.wait_for(state="visible")
        page.wait_for_selector(".mgis-modal .mgis-stats tbody tr")

        check("点一行弹出详情浮层", modal.count() == 1)
        check("栅格只有一个页签（没有属性表）",
              page.get_by_role("tab").count() == 1)
        check("页签叫 General",
              page.get_by_role("tab").first.inner_text().strip() == "General")
        rows = modal.locator(".mgis-stats tbody tr").count()
        check("栅格统计一行一波段", rows == 1, str(rows))
        kv = modal.locator(".mgis-kv").inner_text()
        check("基本信息给尺寸与坐标系",
              "14792 × 10799" in kv and "EPSG:32650" in kv, kv[:60].replace("\n", " "))
        check("取值分布十类", modal.locator(".mgis-class").count() == 10)
        stats_head = modal.locator(".mgis-sec-head").filter(has_text="统计").inner_text()
        check("抽样口径写在界面上", "1/21" in stats_head, stats_head)
        check("侧栏不再被属性卡占住", page.locator(".mgis-panel .mgis-sec").count() == 0)
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "info-01-raster.png"))

        page.keyboard.press("Escape")
        modal.wait_for(state="detached")
        check("Esc 关掉浮层", page.locator(".mgis-modal").count() == 0)

        page.locator(".mgis-item", has_text="河南省.geojson").first.click()
        modal.wait_for(state="visible")
        page.get_by_role("tab", name="属性表").wait_for()
        check("矢量有两个页签", page.get_by_role("tab").count() == 2)
        page.get_by_role("tab", name="属性表").click()
        page.wait_for_selector(".mgis-modal .mgis-table tbody tr")
        check("属性表 18 行", modal.locator(".mgis-table tbody tr").count() == 18)
        first_row = modal.locator(".mgis-table tbody tr").first.inner_text()
        check("属性表首行是郑州", "郑州市" in first_row, first_row.replace("\n", " "))
        check("单页时下一页禁用",
              modal.get_by_role("button", name="下一页").is_disabled())
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "info-02-vector.png"))

        page.get_by_role("tab", name="General").click()
        badges = modal.locator(".mgis-badges").inner_text()
        check("矢量给要素数", "18 个要素" in badges, badges.replace("\n", " "))
        geom = modal.locator(".mgis-geom").inner_text()
        check("几何构成是 18 个面", "18" in geom and "面" in geom, geom.replace("\n", " "))
        check("字段列成小块", modal.locator(".mgis-field-chip").count() == 6)

        # 换一个文件，页签回到 General（不继承上一份的页签位置）
        page.get_by_role("tab", name="属性表").click()
        page.keyboard.press("Escape")
        page.locator(".mgis-modal").wait_for(state="detached")
        page.locator(".mgis-item", has_text="2019_autumn.tif").first.click()
        page.wait_for_selector(".mgis-modal .mgis-stats tbody tr")
        check("换文件后回到 General",
              page.get_by_role("tab", name="General").get_attribute("aria-selected") == "true")
        page.keyboard.press("Escape")
        page.locator(".mgis-modal").wait_for(state="detached")

        # 1. 先加矢量（河南省.geojson），再加栅格（2019_autumn.tif）
        page.locator(".mgis-item", has_text="河南省.geojson").first.click()
        page.get_by_role("button", name="加入地图").click()
        page.wait_for_timeout(800)
        check("加入地图后浮层自动关掉", page.locator(".mgis-modal").count() == 0)
        page.locator(".mgis-item", has_text="2019_autumn.tif").first.click()
        page.get_by_role("button", name="加入地图").click()
        page.wait_for_timeout(2500)

        names = row_names(page)
        check("两层都在列表里", len(names) == 2, str(names))
        check("后加的栅格在列表最上", names[:1] == ["2019_autumn.tif"], str(names[:1]))

        state = panes(page)
        check("每层一个 pane", len(state) == 2, json.dumps(state, ensure_ascii=False))
        zs = sorted(int(item["z"]) for item in state)
        check("zIndex 按叠放次序递增", zs == [300, 301], str(zs))
        check("两层都渲染出东西", all(item["kids"] > 0 for item in state),
              str([item["kids"] for item in state]))

        page.mouse.move(4, 4)  # 把鼠标挪开，免得原生 title 提示挡住截图
        page.screenshot(path=str(SHOTS / "layers-01-two.png"))

        # 2. 显隐：关掉最上面那层，pane 里应该清空
        top = page.locator(".mgis-layer-item").first
        top.locator(".mgis-eye").click()
        page.wait_for_timeout(400)
        hidden = [item for item in panes(page) if item["kids"] == 0]
        check("关掉后那层不画了", len(hidden) == 1, json.dumps(panes(page), ensure_ascii=False))
        check("眼睛变成空心", top.locator(".mgis-eye").inner_text().strip() == "○")
        top.locator(".mgis-eye").click()
        page.wait_for_timeout(600)
        check("再点开又画出来", all(item["kids"] > 0 for item in panes(page)))

        # 3. 选中 → 透明度滑块 → 瓦片容器（Leaflet 把透明度放在 .leaflet-layer 上）
        top.click()
        page.wait_for_timeout(200)
        slider = top.locator("input[type=range]")
        check("选中层展开透明度", slider.count() == 1)
        # 直接 el.value= 会被 React 的值跟踪器吞掉，得走原生 setter 再派发 input
        slider.evaluate(
            """el => {
                 const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
                 setter.call(el, '40')
                 el.dispatchEvent(new Event('input', { bubbles: true }))
               }"""
        )
        page.wait_for_timeout(600)
        check("滑块读数变了", page.locator(".mgis-layer-op em").inner_text().strip() == "40%")
        opacities = page.evaluate(
            """() => Array.from(document.querySelectorAll(
                   '.leaflet-pane[class*="mgis-pane"] > .leaflet-layer')).map((node) => node.style.opacity)"""
        )
        check("瓦片透明度落到 DOM", any(abs(float(value) - 0.4) < 0.02 for value in opacities),
              str(opacities))

        # 4. 叠放：把最上面那层往下挪一格
        page.locator(".mgis-layer-item").first.locator("[title='下移一层']").click()
        page.wait_for_timeout(300)
        names = row_names(page)
        check("下移后矢量到最上", names[:1] == ["河南省.geojson"], str(names))
        zs = {item["name"]: int(item["z"]) for item in panes(page)}
        vector_z = [value for key, value in zs.items() if "geojson" in key]
        raster_z = [value for key, value in zs.items() if "tif" in key]
        check("pane 的 zIndex 跟着换", bool(vector_z and raster_z and vector_z[0] > raster_z[0]),
              json.dumps(zs, ensure_ascii=False))

        # 5. 手填一个瓦片模板
        page.locator(".mgis-layer-foot input").fill("https://tile.openstreetmap.org/{z}/{x}/{y}.png")
        page.get_by_role("button", name="加 URL").click()
        page.wait_for_timeout(1200)
        names = row_names(page)
        check("URL 图层进列表", len(names) == 3 and names[0] == "tile.openstreetmap.org", str(names))
        check("URL 层带 URL 标记",
              page.locator(".mgis-layer-item").first.locator(".mgis-layer-tag").count() == 1)

        # 6. 模板不合法要拦住，不能静默加个画不出来的层
        page.locator(".mgis-layer-foot input").fill("这里没有占位符")
        page.get_by_role("button", name="加 URL").click()
        page.wait_for_timeout(200)
        check("坏模板报错且不加层",
              page.locator(".mgis-layer-error").count() == 1 and len(row_names(page)) == 3)

        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "layers-02-three.png"))

        # 7. 窄一点也放得下（右侧面板不压死地图）
        page.set_viewport_size({"width": 1100, "height": 760})
        page.wait_for_timeout(600)
        box = page.locator(".mgis-layer-panel").bounding_box()
        check("面板在视口内", bool(box and box["x"] + box["width"] <= 1100))
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "layers-03-narrow.png"))

        check("没有 JS 运行期错误", not page_errors, str(page_errors[:3]))
        browser.close()

    print("\n截图：" + ", ".join(path.name for path in sorted(SHOTS.glob("layers-*.png"))))
    if failures:
        print("失败：" + " / ".join(failures))
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())

