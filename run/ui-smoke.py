"""前端冒烟：真起 chromium 点一遍「资源 → 发布 → 服务 → 图层」，顺带截图。

跑之前得有两个服务在跑：run/ctl.ps1 start（8000 titiler + 8001 gisserver），
并且 test_data 已在 catalog 里挂上——脚本自己会去 POST mount，重复挂也没事。
服务落盘在 .minigis/services.json，脚本开始前先清空，保证从零开始。

DOM 契约（顶上一整条导航栏，下面是地图；目录是地图上的一个控件，两种形态）：
    .mgis-nav          横贯全窗的导航栏：品牌 + 偏好 / 主题（不掺和目录的开合）
    .mgis-catalog-btn 角上那个目录把手，点开 / 收起目录；和缩放、图层、图例、工具条方块一起排队
    .mgis-side         目录本体（两种形态同一份内容）
    .mgis-cat--sidebar 侧栏形态：占一列、宽度 0↔316，.mgis-cat--left/--right 定从哪侧推入
    .mgis-cat--dock    停靠形态：浮在把手旁边，.mgis-cat--tl/--tr/--bl/--br 定角
    .mgis-side-grip    停靠形态标题条中间那条短横，按住能拖
    .mgis-side-head    目录自己的小标题条："目录" + 收起（侧栏）/ 关闭（停靠）
    .mgis-side-tab          页签（文件夹 / 服务），点当前那个收起
    .mgis-panel        一栏的内容（动作条 + 树）
    .mgis-row--file    文件行（点开属性浮层，⤴ 发布）—— 只在文件夹栏里
    .mgis-row--svc     服务行（点入图，≡ 属性，× 删服务）—— 只在服务栏里
    .mgis-row--base    底图（单选，在服务栏的「底图」组里）
    .mgis-side-actions 各栏自己的动作：「连接文件夹」「添加服务」
    .mgis-side-add     粘外部 XYZ 模板的内联表单
    .mgis-dock         底边的操作 dock；.mgis-dock-btn 算子、.mgis-dock-panel 签名面板

跑法：
    E:\\miniconda3\\python.exe run\\ui-smoke.py
截图落在 run/shots/ 下。
"""
from __future__ import annotations

import json
import pathlib
import sys
import urllib.error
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
        method="POST",
    )
    return json.loads(urllib.request.urlopen(request, timeout=15).read())


def get(path: str) -> dict:
    return json.loads(urllib.request.urlopen(BASE + path, timeout=15).read())


def delete(path: str) -> dict:
    request = urllib.request.Request(BASE + path, method="DELETE")
    return json.loads(urllib.request.urlopen(request, timeout=15).read())


def patch(path: str, payload: dict) -> dict:
    request = urllib.request.Request(
        BASE + path,
        data=json.dumps(payload).encode(),
        headers={"content-type": "application/json"},
        method="PATCH",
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


def svc_names(page) -> list[str]:
    return page.locator(".mgis-tree .mgis-row--svc .mgis-row-name").all_inner_texts()


def show_tab(page, label: str) -> None:
    """切到某一栏。已经是那栏就什么都不做——再点一次是收起，会把后面的选择器全饿死。"""
    tab = page.locator(".mgis-side-tab", has_text=label)
    if tab.get_attribute("aria-selected") != "true":
        tab.click()
        page.wait_for_timeout(200)


def layer_z(page) -> dict[str, int]:
    """图层 id -> 它的 pane 的 zIndex（pane 名里带服务 id）。"""
    return page.evaluate(
        """() => {
             const panes = Array.from(document.querySelectorAll('.leaflet-pane'))
               .filter((node) => node.className.includes('mgis-pane'))
             const out = {}
             for (const row of document.querySelectorAll('.mgis-layer-item')) {
               const id = row.dataset.layerId
               const pane = panes.find((node) => node.className.includes(id))
               out[row.querySelector('.mgis-layer-name').innerText.trim()] =
                 pane ? Number(pane.style.zIndex) : -1
             }
             return out
           }"""
    )


def main() -> int:
    SHOTS.mkdir(exist_ok=True)
    # 服务是落盘的，而且是内存单例：用 API 清干净，让"发布"这一步真的产生新服务
    for service in get("/api/services")["services"]:
        request = urllib.request.Request(BASE + f"/api/services/{service['id']}", method="DELETE")
        urllib.request.urlopen(request, timeout=15).read()
    post("/api/catalog/mount", {"path": ROOT})

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page_errors: list[str] = []
        page.on("pageerror", lambda error: page_errors.append(str(error)))
        page.goto(BASE + "/", wait_until="networkidle")
        page.wait_for_selector(".mgis-tree .mgis-row--file")

        # 顶层布局：顶上一条导航栏横贯全窗，品牌和开关都在它上面
        check("导航栏横贯全窗、品牌在左",
              page.locator(".mgis-nav .mgis-brand").count() == 1
              and page.locator(".mgis-app > .mgis-nav").count() == 1)
        check("目录标题条只留一个标题（副文案被停靠手柄压，已撤）",
              page.locator(".mgis-side-head .mgis-side-title").count() == 1
              and page.locator(".mgis-side-head .mgis-side-sub").count() == 0)
        check("标题条上不放收起按钮（开合统一归角上的目录把手）",
              page.locator(".mgis-side-head button").count() == 0)
        tabs = page.locator(".mgis-side-tab")
        check("标题条下是文件夹 / 服务两个页签",
              tabs.count() == 2 and "文件夹" in tabs.nth(0).inner_text()
              and "服务" in tabs.nth(1).inner_text())
        check("默认开文件夹栏、动作只有一个",
              page.locator(".mgis-side-actions button").count() == 1
              and "连接文件夹" in page.locator(".mgis-side-actions").inner_text())

        # 页签：一次只开一栏，再点当前那栏就收起
        tabs.nth(1).click()
        page.wait_for_timeout(200)
        check("切到服务栏，动作换成添加服务",
              "添加服务" in page.locator(".mgis-side-actions").inner_text()
              and page.locator(".mgis-row--file").count() == 0)
        tabs.nth(0).click()
        page.wait_for_timeout(200)
        check("切回文件夹栏，文件回来了", page.locator(".mgis-row--file").count() >= 1)
        tabs.nth(0).click()
        page.wait_for_timeout(200)
        check("再点当前页签就收起", page.locator(".mgis-tree").count() == 0)
        tabs.nth(0).click()
        page.wait_for_timeout(200)
        check("再点又展开", page.locator(".mgis-row--file").count() >= 1)

        check("地图底边有操作 dock", page.locator(".mgis-dock-bar .mgis-dock-btn").count() == 3)
        page.locator(".mgis-dock-btn").first.click()
        page.wait_for_timeout(200)
        check("点算子弹出签名面板",
              page.locator(".mgis-dock-panel .mgis-dock-field").count() >= 2)
        check("面板写清出参类型", ".mosjson" in page.locator(".mgis-dock-panel").inner_text())
        page.locator(".mgis-dock-panel .mgis-icon-btn").click()
        page.wait_for_timeout(200)
        check("面板能收起", page.locator(".mgis-dock-panel").count() == 0)

        # 界面偏好：工具条两排（展开 / 收起），图层管理器与缩放按钮换角
        page.locator(".mgis-nav button[title^='界面偏好']").click()
        page.wait_for_timeout(300)
        prefs_modal = page.locator(".mgis-modal")
        block = prefs_modal.locator(".mgis-pref-block").first
        catalog_block = prefs_modal.locator(".mgis-pref-block").nth(1)
        check("偏好面板：工具条一块 + 三行（图层/图例区/缩放）+ 目录一块",
              prefs_modal.locator(".mgis-pref-block").count() == 2
              and prefs_modal.locator(".mgis-pref-row").count() == 3
              and "目录" in catalog_block.inner_text()
              and catalog_block.get_by_role("button", name="侧栏", exact=True).count() == 1
              and catalog_block.get_by_role("button", name="停靠", exact=True).count() == 1
              and catalog_block.get_by_role("switch").count() == 1)
        open_line = block.locator(".mgis-pref-line").nth(0)
        corner_line = block.locator(".mgis-pref-line").nth(1)

        open_line.get_by_role("button", name="竖", exact=True).click()
        page.wait_for_timeout(300)
        check("选竖条就贴左边", page.locator(".mgis-dock--v-left").count() == 1)
        check("竖着时左右可点、上下变灰",
              not open_line.get_by_role("button", name="左", exact=True).is_disabled()
              and open_line.get_by_role("button", name="上", exact=True).is_disabled())
        check("收起角只剩左半边两个",
              corner_line.get_by_role("button", name="右上").is_disabled()
              and corner_line.get_by_role("button", name="右下").is_disabled()
              and not corner_line.get_by_role("button", name="左下").is_disabled())

        open_line.get_by_role("button", name="横", exact=True).click()
        page.wait_for_timeout(300)
        check("选横条就贴下边", page.locator(".mgis-dock--h-bottom").count() == 1)
        check("横着时上下可点、左右变灰",
              not open_line.get_by_role("button", name="下", exact=True).is_disabled()
              and open_line.get_by_role("button", name="左", exact=True).is_disabled())
        check("横条贴下边，收起角只剩下面两个",
              corner_line.get_by_role("button", name="左上").is_disabled()
              and corner_line.get_by_role("button", name="右上").is_disabled()
              and not corner_line.get_by_role("button", name="右下").is_disabled())

        block.locator(".mgis-seg").get_by_role("button", name="收起", exact=True).click()
        page.wait_for_timeout(500)
        check("点收起就缩成左下角一个方块，而且进了角队列",
              page.locator(".mgis-corner--bl .mgis-cube").count() >= 1
              and page.locator(".mgis-dock-bar").count() == 0)
        # 遮罩盖着地图，点方块之前先关面板
        prefs_modal.locator(".mgis-modal-x").click()
        page.wait_for_timeout(300)
        page.locator(".mgis-cube[title='展开工具条']").click()
        page.wait_for_timeout(500)
        check("点方块原样展开（横条贴下边）",
              page.locator(".mgis-dock--h-bottom .mgis-dock-bar").count() == 1)

        page.locator(".mgis-nav button[title^='界面偏好']").click()
        page.wait_for_timeout(300)
        prefs_modal = page.locator(".mgis-modal")
        prefs_modal.locator(".mgis-pref-row").nth(0).get_by_role("button", name="左上").click()
        page.wait_for_timeout(300)
        check("图层管理器搬到左上", page.locator(".mgis-layer-panel--tl").count() == 1)
        prefs_modal.locator(".mgis-pref-row").nth(2).get_by_role("button", name="右下").click()
        page.wait_for_timeout(300)
        check("缩放按钮搬到右下", page.locator(".mgis-corner--br .mgis-zoom").count() == 1)

        # 两样都摆到左上：角上是一列队列。顺序按入队先后，不按数组位置——
        # 缩放这一路被关过又打开，所以它排在图层按钮后面（这正是"追加到队尾"）
        prefs_modal.locator(".mgis-pref-row").nth(2).get_by_role("button", name="左上").click()
        page.wait_for_timeout(350)
        tops = page.evaluate(
            """() => {
                 const z = document.querySelector('.mgis-corner--tl .mgis-zoom');
                 const l = document.querySelector('.mgis-corner--tl .mgis-layer-btn');
                 if (!z || !l) return null;
                 return [Math.round(z.getBoundingClientRect().top),
                         Math.round(l.getBoundingClientRect().top)];
               }"""
        )
        check("同角两样排成一列，一上一下",
              tops is not None and abs(tops[0] - tops[1]) >= 30, str(tops))
        tops = tops or [0, 0]
        # 关掉贴角的那件，另一件应该自己补上来
        front = 0 if tops[1] < tops[0] else 2
        back = 2 if front == 0 else 0
        probe = ".mgis-layer-btn" if back == 0 else ".mgis-zoom"
        prefs_modal.locator(".mgis-pref-row").nth(front).get_by_role("switch").click()
        page.wait_for_timeout(350)
        moved = page.evaluate(
            """(sel) => {
                 const el = document.querySelector('.mgis-corner--tl ' + sel);
                 return el ? Math.round(el.getBoundingClientRect().top) : -1;
               }""",
            probe,
        )
        # 角里第一件的上沿 = 舞台顶 + 10（导航栏占掉 44，别写死屏幕坐标）
        stage_top = page.evaluate(
            "() => Math.round(document.querySelector('.mgis-stage').getBoundingClientRect().top)")
        check("贴角那件出队后，后面那件补到角上", moved == stage_top + 10, f"{moved} vs {stage_top + 10}")
        # 这一件一关一开，回来就回队列尾：不再抢回角落（它是从右上角挪来的，按横排接在右边）
        prefs_modal.locator(".mgis-pref-row").nth(front).get_by_role("switch").click()
        page.wait_for_timeout(350)
        again = page.evaluate(
            """() => {
                 const boxes = Array.from(document.querySelectorAll('.mgis-corner--tl > .mgis-corner-cell'));
                 return boxes.map((cell) => [Math.round(cell.getBoundingClientRect().left),
                                             Math.round(cell.getBoundingClientRect().top)]);
               }"""
        )
        check("关掉再开的那件回到队尾（横排接在右边）",
              len(again) == 2 and min(p[1] for p in again) == stage_top + 10
              and max(p[0] for p in again) > min(p[0] for p in again),
              str(again))

        # 每行前面一个开关：关掉整块就不画，角位跟着变灰
        prefs_modal.locator(".mgis-pref-row").nth(0).get_by_role("switch").click()
        page.wait_for_timeout(300)
        check("关掉图层管理器就整块不画", page.locator(".mgis-layer-panel").count() == 0)
        check("关掉后角位变灰",
              prefs_modal.locator(".mgis-pref-row").nth(0).locator(".mgis-choice.is-off").count() == 1)
        prefs_modal.locator(".mgis-pref-row").nth(2).get_by_role("switch").click()
        page.wait_for_timeout(300)
        check("关掉缩放按钮就没有 +/−", page.locator(".mgis-zoom").count() == 0)
        prefs_modal.locator(".mgis-pref-row").nth(0).get_by_role("switch").click()
        prefs_modal.locator(".mgis-pref-row").nth(2).get_by_role("switch").click()
        page.wait_for_timeout(300)
        check("再打开又回来了", page.locator(".mgis-layer-panel").count() == 1
              and page.locator(".mgis-zoom").count() == 1)

        # 收回默认，后面的断言按右上/左上来的
        prefs_modal.locator(".mgis-pref-row").nth(0).get_by_role("button", name="右上").click()
        prefs_modal.locator(".mgis-pref-row").nth(2).get_by_role("button", name="左上").click()
        page.wait_for_timeout(300)
        check("偏好改完立刻生效", page.locator(".mgis-dock--h-bottom").count() == 1
              and page.locator(".mgis-layer-panel--tr").count() == 1)

        # 开关是"整体隐藏"：关掉地图上连方块都不留
        head = prefs_modal.locator(".mgis-pref-block").first.locator(".mgis-pref-head")
        head.get_by_role("switch").click()
        page.wait_for_timeout(300)
        check("关掉开关整条都不画", page.locator(".mgis-dock-layer").count() == 0)
        head.get_by_role("switch").click()
        page.wait_for_timeout(300)
        check("再开回来还是展开的", page.locator(".mgis-dock--h-bottom").count() == 1)
        prefs_modal.locator(".mgis-modal-x").click()
        page.wait_for_timeout(300)
        check("关掉偏好面板", page.locator(".mgis-prefs").count() == 0)

        # 目录控件：角上一个小把手，开合都归它，形态在偏好里切
        #   侧栏 -> 从把手那一侧推入一整列；停靠 -> 浮在把手旁边，标题条上的短横能拖
        page.locator(".mgis-catalog-btn").click()
        page.wait_for_timeout(350)
        check("收起后侧栏让出那一列，只剩角上的目录把手",
              page.locator(".mgis-cat--sidebar.is-open").count() == 0
              and page.locator(".mgis-catalog-btn").count() == 1)

        page.locator(".mgis-nav button[title^='界面偏好']").click()
        page.wait_for_selector(".mgis-prefs")
        page.locator(".mgis-prefs").get_by_role("button", name="停靠", exact=True).click()
        page.wait_for_timeout(250)
        page.locator(".mgis-modal-x").click()
        page.wait_for_timeout(250)
        check("切成 dock 后没有侧栏列", page.locator(".mgis-side").count() == 0)

        page.locator(".mgis-catalog-btn").click()
        page.wait_for_timeout(350)
        dock_side = page.locator(".mgis-cat--dock")
        check("把手点开的还是同一份目录（浮层形态）",
              dock_side.count() == 1
              and dock_side.locator(".mgis-side-tab").count() == 2
              and dock_side.locator(".mgis-row--file").count() >= 1)
        check("浮层标题条上有拖动手柄", dock_side.locator(".mgis-side-grip").count() == 1)

        before = page.locator(".mgis-side").bounding_box()
        grip = page.locator(".mgis-side-grip").bounding_box()
        gx = grip["x"] + grip["width"] / 2
        gy = grip["y"] + grip["height"] / 2
        page.mouse.move(gx, gy)
        page.mouse.down()
        page.mouse.move(gx + 160, gy - 120, steps=6)
        page.mouse.up()
        page.wait_for_timeout(250)
        after = page.locator(".mgis-side").bounding_box()
        check("拖手柄能把浮层挪走",
              abs((after["x"] - before["x"]) - 160) <= 2
              and abs((after["y"] - before["y"]) + 120) <= 2)

        page.locator(".mgis-side-head button[title='关闭目录']").click()
        page.wait_for_timeout(300)
        check("关掉浮层", page.locator(".mgis-side").count() == 0)

        # 切回 sidebar：后面所有用例都按侧栏走
        page.locator(".mgis-nav button[title^='界面偏好']").click()
        page.wait_for_selector(".mgis-prefs")
        page.locator(".mgis-prefs").get_by_role("button", name="侧栏", exact=True).click()
        page.wait_for_timeout(250)
        page.locator(".mgis-modal-x").click()
        page.wait_for_timeout(250)
        page.locator(".mgis-catalog-btn").click()
        page.wait_for_timeout(350)
        check("角把手把侧栏拉回来", page.locator(".mgis-cat--sidebar").count() == 1
              and page.locator(".mgis-row--file").count() >= 1)
        check("侧栏从把手所在那一侧推入，地图跟着让位",
              page.locator(".mgis-cat--sidebar.mgis-cat--left").count() == 1
              and page.locator(".mgis-stage").bounding_box()["x"] >= 300)

        check("暗色是默认（白底刺眼）",
              page.evaluate("document.documentElement.dataset.theme") == "dark")
        check("文件树按文件夹铺开",
              page.locator(".mgis-row--dir .mgis-row-icon svg").count() >= 1)
        check("文件行有自己的图标（不是方块）",
              page.locator(".mgis-row--file .mgis-row-icon svg").count() >= 1)

        # 开合只有把手一个入口：点它收起、再点拉回来
        page.locator(".mgis-catalog-btn").click()
        page.wait_for_timeout(400)
        check("收起后目录列让位、导航栏还在",
              page.locator(".mgis-cat--sidebar.is-open").count() == 0
              and page.locator(".mgis-nav").count() == 1)
        page.locator(".mgis-catalog-btn").click()
        page.wait_for_timeout(400)
        check("角上那个把手能把侧栏拉回来",
              page.locator(".mgis-cat--sidebar.is-open").count() == 1)

        # 图层管理器的两个块各自可收
        groups = page.locator(".mgis-layer-group")
        check("图层管理器分底图 / 叠加图层两块", groups.count() == 2)
        groups.first.click()
        page.wait_for_timeout(200)
        check("底图块能收起", page.locator(".mgis-bm-list").count() == 0)
        groups.first.click()
        page.wait_for_timeout(200)
        check("再点又展开", page.locator(".mgis-bm-list").count() == 1)

        # 图层按钮常驻在角上：亮着 = 面板开着，再点一下收起（按钮不消失）
        layer_btn = page.locator(".mgis-layer-btn")
        check("图层按钮在角队列里、亮着表示面板开着",
              page.locator(".mgis-corner--tr .mgis-layer-btn").count() == 1
              and "is-on" in (layer_btn.get_attribute("class") or ""))
        layer_btn.click()
        page.wait_for_timeout(300)
        check("点一下收起面板，按钮还留在角上",
              page.locator(".mgis-layer-panel").count() == 0
              and page.locator(".mgis-corner--tr .mgis-layer-btn").count() == 1)
        layer_btn.click()
        page.wait_for_timeout(300)
        check("再点一下把面板放回来",
              page.locator(".mgis-layer-panel--tr").count() == 1)

        # 0. 详情浮层：栅格只有 General 一页，矢量多一页属性表
        modal = page.locator(".mgis-modal")
        page.locator(".mgis-row--file", has_text="2019_autumn.tif").first.click()
        modal.wait_for(state="visible")
        page.wait_for_selector(".mgis-modal .mgis-stats tbody tr")

        check("点一行弹出详情浮层", modal.count() == 1)
        check("栅格只有一个页签（没有属性表）",
              modal.get_by_role("tab").count() == 1)
        check("页签叫 General",
              modal.get_by_role("tab").first.inner_text().strip() == "General")
        rows = modal.locator(".mgis-stats tbody tr").count()
        check("栅格统计一行一波段", rows == 1, str(rows))
        kv = modal.locator(".mgis-kv").inner_text()
        check("基本信息给尺寸与坐标系",
              "14792 × 10799" in kv and "EPSG:32650" in kv, kv[:60].replace("\n", " "))
        check("取值分布十类", modal.locator(".mgis-class").count() == 10)
        stats_head = modal.locator(".mgis-sec-head").filter(has_text="统计").inner_text()
        check("抽样口径写在界面上", "1/21" in stats_head, stats_head)
        check("浮层开着时侧栏没被挤走", page.locator(".mgis-side .mgis-tree").count() == 1)
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "info-01-raster.png"))

        page.keyboard.press("Escape")
        modal.wait_for(state="detached")
        check("Esc 关掉浮层", page.locator(".mgis-modal").count() == 0)

        page.locator(".mgis-row--file", has_text="河南省.geojson").first.click()
        modal.wait_for(state="visible")
        page.get_by_role("tab", name="属性表").wait_for()
        check("矢量有两个页签", modal.get_by_role("tab").count() == 2)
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
        page.locator(".mgis-row--file", has_text="2019_autumn.tif").first.click()
        page.wait_for_selector(".mgis-modal .mgis-stats tbody tr")
        check("换文件后回到 General",
              page.get_by_role("tab", name="General").get_attribute("aria-selected") == "true")
        page.keyboard.press("Escape")
        page.locator(".mgis-modal").wait_for(state="detached")

        # 1. 资源 → 发布成服务（浮层里那条按钮）
        page.locator(".mgis-row--file", has_text="河南省.geojson").first.click()
        page.get_by_role("button", name="发布为服务").click()
        page.wait_for_timeout(1200)
        check("发布后浮层自动关掉", page.locator(".mgis-modal").count() == 0)

        # 行上的 ⤴ 也能发布：不用进浮层
        page.locator(".mgis-row--file", has_text="2019_autumn.cog.tif").first \
            .locator("[title='发布为服务']").click()
        page.wait_for_timeout(2500)

        # 服务行在服务栏里，发布完切过去看
        show_tab(page, "服务")
        services = svc_names(page)
        check("树里出现两个服务", len(services) == 2, str(services))
        check("服务行带模式标签",
              page.locator(".mgis-row--svc .mgis-tag").count() >= 1)
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "svc-01-list.png"))

        # 点服务上图（列表顺序：后发布的在上）
        page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first.click()
        page.wait_for_timeout(2200)
        page.locator(".mgis-row--svc", has_text="河南省").first.click()
        page.wait_for_timeout(1200)

        names = row_names(page)
        check("两层都在列表里", sorted(names) == ["2019_autumn.cog", "河南省"], str(names))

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
        check("眼睛按下去就是灭的",
              top.locator(".mgis-eye").get_attribute("aria-pressed") == "false")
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

        # 4. 叠放：把最上面那层往下挪一格，列表顺序和 pane 的 zIndex 都要对调
        before = row_names(page)
        page.locator(".mgis-layer-item").first.locator("[title='下移一层']").click()
        page.wait_for_timeout(400)
        after = row_names(page)
        check("下移一层后顺序对调", after == [before[1], before[0]], str(after))
        zs = layer_z(page)
        check("列表最上的层 zIndex 更高",
              zs[after[0]] > zs[after[1]], json.dumps(zs, ensure_ascii=False))

        # 5. 侧栏「添加服务」里粘一个外部 XYZ 模板（先切到服务栏）
        show_tab(page, "服务")
        page.get_by_role("button", name="添加服务").click()
        page.locator(".mgis-side-add input").fill("https://tile.openstreetmap.org/{z}/{x}/{y}.png")
        page.get_by_role("button", name="添加", exact=True).click()
        page.wait_for_timeout(1500)
        services = svc_names(page)
        check("外部服务进树", any("tile.openstreetmap.org" in item for item in services),
              str(services))
        check("外部服务带「外部」标记",
              page.locator(".mgis-row--svc .mgis-tag", has_text="外部").count() == 1)

        page.locator(".mgis-row--svc", has_text="tile.openstreetmap.org").first.click()
        page.wait_for_timeout(1500)
        names = row_names(page)
        check("外部服务也能上图",
              sorted(names) == ["2019_autumn.cog", "tile.openstreetmap.org", "河南省"], str(names))
        check("图上那层标了外部",
              page.locator(".mgis-layer-item").first.locator(".mgis-layer-tag").count() == 1)

        # 6. 模板不合法要拦住，不能静默建一个画不出来的服务
        # 成功添加后表单会自己收起来，这里再点开一次
        page.get_by_role("button", name="添加服务").click()
        page.locator(".mgis-side-add input").fill("这里没有占位符")
        page.get_by_role("button", name="添加", exact=True).click()
        page.wait_for_timeout(300)
        check("坏模板报错且不建服务",
              page.locator(".mgis-note--error").count() == 1 and len(svc_names(page)) == 3,
              str(svc_names(page)))

        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "layers-02-three.png"))

        # 6b. 生命周期分离：图层上的 × 只移出地图，服务还在树里
        page.locator(".mgis-layer-item", has_text="tile.openstreetmap.org").first \
            .locator("[title='移出地图']").click()
        page.wait_for_timeout(400)
        check("× 只移出图层", len(row_names(page)) == 2, str(row_names(page)))
        check("移出后服务还在", len(svc_names(page)) == 3, str(svc_names(page)))

        # 7. 底图是只读服务的一种：树里单开一组，单选，URL 挂在行 title 上
        check("底图在树里单独一组",
              page.locator(".mgis-subhead", has_text="底图").count() == 1)
        radios = page.locator(".mgis-row--base")
        check("单选块 = 两张底图 + 无底图", radios.count() == 3, str(radios.all_inner_texts()))
        base_title = page.locator(".mgis-row--base").first.get_attribute("title")
        check("底图把 URL 显示出来",
              "{z}" in base_title and "autonavi" in base_title, base_title)

        def base_tiles() -> int:
            return page.locator(".leaflet-tile-pane img").count()

        check("默认那张底图在画", base_tiles() > 0, str(base_tiles()))
        page.locator(".mgis-row--base", has_text="高德矢量").click()
        page.wait_for_timeout(1200)
        check("换一张底图，画布上还有瓦片", base_tiles() > 0, str(base_tiles()))
        check("显示中跟着换行",
              "显示中" in page.locator(".mgis-row--base.is-on").inner_text())
        page.locator(".mgis-row--base", has_text="无底图").click()
        page.wait_for_timeout(800)
        check("选「无底图」就真的没底图", base_tiles() == 0, str(base_tiles()))
        page.locator(".mgis-row--base", has_text="高德影像").click()
        page.wait_for_timeout(1000)
        check("再选回来还有瓦片", base_tiles() > 0, str(base_tiles()))
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "layers-04-basemap.png"))

        # 8. 服务详情 → 可视化页签：改渲染 → 保存 → rev+1、瓦片地址换、图上重画
        page.locator(".mgis-row--svc", has_text="tile.openstreetmap.org").first \
            .locator("[title='属性与渲染参数']").click()
        modal = page.locator(".mgis-modal")
        modal.wait_for(state="visible")
        page.wait_for_selector(".mgis-modal .mgis-kv")
        check("外部服务只有 General（没有可视化）", modal.get_by_role("tab").count() == 1)
        page.keyboard.press("Escape")
        modal.wait_for(state="detached")

        page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first \
            .locator("[title='属性与渲染参数']").click()
        modal.wait_for(state="visible")
        page.get_by_role("tab", name="可视化").wait_for()
        check("栅格服务有 General + 可视化两页", modal.get_by_role("tab").count() == 2)
        page.get_by_role("tab", name="可视化").click()
        page.wait_for_selector(".mgis-render")
        modes = page.locator(".mgis-render-mode")
        check("四种渲染形态都可选", modes.count() == 4, str(modes.all_inner_texts()))
        check("当前形态是唯一值（数据带调色板）",
              page.locator(".mgis-render-mode.is-on").inner_text().strip() == "唯一值")
        # 图例默认关着，所以选项区一开始不画：先勾上才看得到排数这些
        page.get_by_label("图例", exact=True).check()
        page.wait_for_timeout(200)
        check("横向数排：默认 2 排、有排数下拉",
              page.locator("#mgis-legend-cols").input_value() == "2"
              and "排数" in modal.inner_text(), page.locator("#mgis-legend-cols").input_value())
        page.get_by_label("图例", exact=True).uncheck()
        page.wait_for_timeout(200)
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "render-01-unique.png"))

        ramps_api = get("/api/ramps").get("ramps", [])
        check("服务端给了色带全表（图例/色条同一张表）", len(ramps_api) > 100,
              str(len(ramps_api)))

        # 切到「连续」= 整份替换（不该留着 unique 的键）
        def pick_ramp(name: str) -> None:
            """色带选择器现在是自绘色板（原生 option 画不了渐变），点开再点名字。"""
            page.locator("#mgis-ramp").click()
            page.wait_for_selector(".mgis-ramp-item")
            page.locator(f".mgis-ramp-item[data-name='{name}']").click()
            page.wait_for_timeout(150)

        page.get_by_role("radio", name="连续").click()
        page.wait_for_timeout(200)
        check("切形态后出现色带与拉伸", page.locator("#mgis-ramp").count() == 1)
        page.locator("#mgis-ramp").click()
        page.wait_for_selector(".mgis-ramp-item")
        short = page.locator(".mgis-ramp-item").count()
        check("色带先只摆 3 个", short == 3, str(short))
        more = page.locator(".mgis-ramp-more")
        check("多出来的收在「还有 n 个 · 展开」里",
              more.count() == 1 and "还有 18 个" in more.inner_text(),
              more.inner_text() if more.count() else "")
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "ramp-03-collapsed.png"))
        more.click()
        page.wait_for_timeout(200)
        ramps = page.locator(".mgis-ramp-item").count()
        check("点展开才全铺（≥20）", ramps >= 20, str(ramps))
        bars = page.evaluate("""() => Array.from(
            document.querySelectorAll('.mgis-ramp-item .mgis-ramp-bar'))
            .filter((node) => node.style.background.includes('gradient')).length""")
        check("每个色带都带渐变条", bars == ramps, f"{bars}/{ramps}")
        page.locator(".mgis-ramp-item[data-name='viridis']").click()
        page.wait_for_timeout(200)
        check("选中的色带回到触发器上",
              "viridis" in page.locator("#mgis-ramp").inner_text()
              and page.locator(".mgis-ramp-item").count() == 0,
              page.locator("#mgis-ramp").inner_text())
        page.get_by_role("button", name="用统计").click()
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "render-02-continuous.png"))
        page.get_by_role("button", name="应用").click()
        page.wait_for_timeout(1500)
        check("保存后提示已更新", "已更新" in modal.inner_text())
        rev_text = page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first.inner_text()
        check("服务 rev 变成 v2", "v2" in rev_text, rev_text.replace("\n", " "))
        check("图层上的瓦片地址带上了新 rev",
              page.evaluate("""() => Array.from(document.querySelectorAll(
                  '.leaflet-pane[class*="mgis-pane"] img')).some(
                  (img) => img.src.includes('rev=2'))"""))
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "render-03-applied.png"))

        # 8b-0. 分级：断点回服务端按像元算，方法可换（自然间断 / 等间距 / 分位数）
        page.get_by_role("radio", name="分级").click()
        page.wait_for_timeout(1200)
        check("分级有方法 + 段数两个下拉",
              page.locator("#mgis-class-method").count() == 1
              and page.locator("#mgis-class-count").count() == 1)
        method_options = page.locator("#mgis-class-method option").all_inner_texts()
        check("分级方法三种都给出来", len(method_options) == 3, str(method_options))
        breaks_box = page.locator(".mgis-render-row textarea").first
        jenks = breaks_box.input_value()
        check("切到分级先按自然间断算了一组断点", bool(jenks), jenks)
        page.locator("#mgis-class-method").select_option("equal")
        page.wait_for_timeout(1200)
        equal = breaks_box.input_value()
        check("换方法断点真的重算", bool(equal) and equal != jenks, f"{jenks} -> {equal}")
        page.locator("#mgis-class-count").select_option("4")
        page.wait_for_timeout(1200)
        segments = page.locator(".mgis-class-color").count()
        check("段数改成 4 段，色块跟着是 4 个", segments == 4, str(segments))
        check("每段还带一个段名输入框（别名）", page.locator(".mgis-class-label").count() == 4,
              str(page.locator(".mgis-class-label").count()))
        check("段名默认写区间",
              "–" in page.locator(".mgis-class-label").first.input_value(),
              page.locator(".mgis-class-label").first.input_value())
        counts = page.locator("#mgis-class-count option").all_inner_texts()
        check("段数档位放到 12", counts and counts[-1] == "12", str(counts))
        page.locator("#mgis-class-count").select_option("12")
        page.wait_for_timeout(1500)
        segments = page.locator(".mgis-class-color").count()
        check("12 段也画得出来", segments >= 10, f"{segments} 段")

        # 分级也能选色带：按段数从色带上取色，不是只认那套默认暖色阶
        check("分级也有色带可选", page.locator("#mgis-class-ramp").count() == 1)
        before = page.evaluate("""() => Array.from(
            document.querySelectorAll('.mgis-class-color input[type=color]')).map((node) => node.value)""")
        page.locator("#mgis-class-ramp").click()
        page.wait_for_selector(".mgis-ramp-item")
        page.locator(".mgis-ramp-item[data-name='viridis']").click()
        page.wait_for_timeout(900)
        after = page.evaluate("""() => Array.from(
            document.querySelectorAll('.mgis-class-color input[type=color]')).map((node) => node.value)""")
        check("选色带后每段颜色跟着换", bool(after) and after != before,
              f"{before[:3]} -> {after[:3]}")
        check("取的是 viridis 的色（首段 #440154）", after and after[0] == '#440154',
              str(after[:3]))
        check("段数不变、颜色条数还对得上", len(after) == len(before), f"{len(before)} -> {len(after)}")
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "render-07-classes-ramp.png"))
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "render-06-classes.png"))
        # 换回连续：后面的 nodata / 报错用例仍测连续那一套
        page.get_by_role("radio", name="连续").click()
        page.wait_for_timeout(250)
        pick_ramp("viridis")

        # 8b. nodata 值：值合法但其实是空的像元（比如 0 被画成白色），写值列表让服务挖掉
        #     输入框里不写等号，`=` 由前端补——存下来的仍是 =1（契约没动）
        page.locator("#mgis-mask").fill("1")
        check("nodata 输入框里看不到等号", page.locator("#mgis-mask").input_value() == "1",
              page.locator("#mgis-mask").input_value())
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "render-05-nodata.png"))
        page.get_by_role("button", name="应用").click()
        page.wait_for_timeout(1500)
        check("加了 nodata 值也能存", "已更新" in modal.inner_text())
        rev_text = page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first.inner_text()
        check("nodata 改动也升 rev", "v3" in rev_text, rev_text.replace("\n", " "))
        sid = next((item["id"] for item in get("/api/services")["services"]
                    if item["name"] == "2019_autumn.cog"), None)
        query = get(f"/api/services/{sid}/spec")["query"] if sid else {}
        check("值列表进了渲染描述", query.get("mask_cond") == "=1",
              json.dumps(query, ensure_ascii=False))
        # 算法名写错 titiler 会 400/500，所以"出得来一张 PNG"就是它真被认了
        try:
            shot = urllib.request.urlopen(
                f"{BASE}/api/services/{sid}/tiles/10/836/404.png", timeout=60)
            ok_tile, detail = shot.status == 200, f"{shot.status} {shot.headers.get_content_type()}"
        except urllib.error.HTTPError as exc:
            ok_tile, detail = False, f"{exc.code} {exc.read()[:120]!r}"
        check("带算法的瓦片真的出得来", ok_tile, detail)

        # 8c. 区间不接受：只做等值列表，把服务端原文贴出来
        page.locator("#mgis-mask").fill("<=0")
        page.get_by_role("button", name="应用").click()
        page.wait_for_timeout(1200)
        check("区间被拒且说明只做等值",
              "只支持等值列表" in page.locator(".mgis-render-error").inner_text(),
              page.locator(".mgis-render-error").inner_text()[:80])
        rev_text = page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first.inner_text()
        check("被拒不动 rev", "v3" in rev_text, rev_text.replace("\n", " "))
        page.locator("#mgis-mask").fill("1")

        # 8d. 图例：渲染表单里的一段（和波段/nodata 并排），一起应用——rev 一个都不动
        check("图例行就在渲染表单里",
              page.locator(".mgis-render-grid #mgis-legend-visible").count() == 1)
        check("整页只有一个「应用」，没有单独的保存图例",
              modal.get_by_role("button", name="应用").count() == 1
              and modal.get_by_role("button", name="保存图例").count() == 0
              and modal.get_by_role("button", name="保存渲染").count() == 0)
        # 新服务默认不画图例：十二波段的 COG 一进来就贴一屏图例，那不是用户要的
        check("默认不在图上贴图例", page.locator(".mgis-legend-box").count() == 0,
              str(page.locator(".mgis-legend-box").count()))
        check("默认不勾时图例那块也收着", page.locator(".mgis-legend-block").count() == 0)
        page.get_by_label("图例", exact=True).check()
        page.locator("#mgis-legend-title").fill("秋季影像")
        page.get_by_role("button", name="应用").click()
        page.wait_for_timeout(1200)
        check("手动勾上才出现在图上", page.locator(".mgis-legend-box").count() >= 1,
              str(page.locator(".mgis-legend-box").count()))
        check("图例落在图例区（默认左下）",
              page.locator(".mgis-corner--bl .mgis-legend-box",
                           has_text="秋季影像").count() == 1)
        check("图例名用配置里的",
              "秋季影像" in page.locator(".mgis-corner--bl .mgis-legend-box",
                                       has_text="秋季影像").inner_text())
        rev_text = page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first.inner_text()
        check("改图例不动 rev", "v3" in rev_text, rev_text.replace("\n", " "))

        # 8d-2. 图例区是虚线框起来的左右分区，右边一块 canvas 按当前配置画预览
        check("图例区是虚线圆角框", page.locator(".mgis-legend-block").count() == 1)
        check("框里左右分区：选项 + 预览", page.locator(
            ".mgis-legend-block-fields").count() == 1
            and page.locator(".mgis-legend-preview canvas").count() == 1)
        size = page.evaluate("""() => {
            const c = document.querySelector('.mgis-legend-preview canvas')
            return c ? [c.width, c.height] : [0, 0]
        }""")
        check("预览画布真画了（像素尺寸 > 0）", size[0] > 100 and size[1] > 50, str(size))
        page.get_by_role("radio", name="纵向").click()
        page.wait_for_timeout(300)
        check("切成纵向预览跟着说纵向",
              "纵向" in page.locator(".mgis-legend-preview-note").inner_text(),
              page.locator(".mgis-legend-preview-note").inner_text())
        page.get_by_role("radio", name="横向").click()
        page.wait_for_timeout(250)
        check("点回横向预览也回横向",
              "横向" in page.locator(".mgis-legend-preview-note").inner_text(),
              page.locator(".mgis-legend-preview-note").inner_text())

        page.get_by_label("图例", exact=True).uncheck()
        page.get_by_role("button", name="应用").click()
        page.wait_for_timeout(1200)
        check("关掉图例后它从图上消失",
              page.locator(".mgis-corner--bl .mgis-legend-box", has_text="秋季影像").count() == 0)
        check("不勾时整块虚线框也收起来",
              page.locator(".mgis-legend-block").count() == 0
              and page.locator("#mgis-legend-visible").count() == 1)
        page.get_by_label("图例", exact=True).check()
        page.get_by_role("button", name="应用").click()
        page.wait_for_timeout(1200)
        check("再勾回来又出现",
              page.locator(".mgis-corner--bl .mgis-legend-box", has_text="秋季影像").count() == 1)
        page.mouse.move(4, 4)

        # 9. 校验交给服务端：非法参数原文贴在表单下，rev 不动
        pick_ramp("viridis")
        page.locator(".mgis-render-num").first.fill("不是数字")
        page.get_by_role("button", name="应用").click()
        page.wait_for_timeout(1200)
        error_text = page.locator(".mgis-render-error").inner_text()
        check("非法参数把服务端原文贴出来", len(error_text) > 0, error_text[:60])
        rev_text = page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first.inner_text()
        check("失败不动 rev", "v3" in rev_text, rev_text.replace("\n", " "))
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "render-04-error.png"))
        page.keyboard.press("Escape")
        modal.wait_for(state="detached")

        # 8d-3. 图例位置搬到「界面偏好 → 图例区」：一个角管所有图例，也是角队列里的一件
        page.locator(".mgis-nav button[title^='界面偏好']").click()
        page.wait_for_selector(".mgis-prefs")
        prefs_modal = page.locator(".mgis-modal")
        legend_row = prefs_modal.locator(".mgis-pref-row").nth(1)
        check("偏好里有一行叫图例区", "图例区" in legend_row.inner_text(),
              legend_row.inner_text().replace("\n", " ")[:40])
        legend_row.get_by_role("button", name="左上").click()
        page.wait_for_timeout(350)
        check("图例区换到左上，图例跟着走",
              page.locator(".mgis-corner--tl .mgis-legend-box", has_text="秋季影像").count() == 1)
        legend_row.get_by_role("switch").click()
        page.wait_for_timeout(300)
        check("关掉图例区整块都不画", page.locator(".mgis-legend-box").count() == 0)
        legend_row.get_by_role("switch").click()
        page.wait_for_timeout(300)
        prefs_modal.locator(".mgis-modal-x").click()
        page.wait_for_timeout(300)
        page.screenshot(path=str(SHOTS / "legend-01-config.png"))

        # 8e. 矢量服务的可视化页只有图例：描边/填充是图层的事，服务这边没有渲染表单
        page.locator(".mgis-row--svc", has_text="河南省").first \
            .locator("[title='属性与渲染参数']").click()
        modal.wait_for(state="visible")
        page.get_by_role("tab", name="可视化").click()
        page.wait_for_selector("#mgis-legend-visible")
        check("矢量服务也有可视化页签", modal.get_by_role("tab").count() == 3)
        check("矢量可视化里只有图例、没有渲染表单",
              modal.locator(".mgis-render-mode").count() == 0
              and modal.locator("#mgis-ramp").count() == 0
              and modal.locator("#mgis-mask").count() == 0)
        check("矢量那边也只有一个「应用」",
              modal.get_by_role("button", name="应用").count() == 1)
        page.keyboard.press("Escape")
        modal.wait_for(state="detached")

        # 10. 删服务：确认框通过后图上那层一起下掉（放在最后，前面对它做过渲染实验）
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first \
            .locator("[title='删除服务（不动真源）']").click()
        page.wait_for_timeout(1200)
        check("删服务后服务列表少一个", len(svc_names(page)) == 2, str(svc_names(page)))
        check("引用它的图层也下掉", len(row_names(page)) == 1, str(row_names(page)))
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "svc-02-one-service.png"))

        # 11. 窄一点也放得下（右侧面板不压死地图）
        page.set_viewport_size({"width": 1100, "height": 760})
        page.wait_for_timeout(600)
        box = page.locator(".mgis-layer-panel").bounding_box()
        check("面板在视口内", bool(box and box["x"] + box["width"] <= 1100))
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "layers-03-narrow.png"))

        # 12. 图例条目装不下：先说"还有 n 项"，点开画布按内容长高
        #     （借一份 12 条目的唯一值渲染：横向每排 2 个，5 排只放得下 10 个）
        #     先清掉同名服务：前面几步也发布过同一个 tif，留着会让 .first 点到别的那份
        for item in get("/api/services")["services"]:
            target = item.get("path") or ""
            if target.lower().endswith("2019_autumn.cog.tif"):
                delete(f"/api/services/{item['id']}")
        probe = post("/api/services", {
            "path": str(pathlib.Path(ROOT) / "2019_autumn.cog.tif"),
            "render": {"mode": "unique", "bidx": [1],
                       "colors": {str(value): f"#2050a{value % 10}" for value in range(1, 13)},
                       "labels": {str(value): f"类别{value}" for value in range(1, 13)}},
        })
        # 图例默认关，这条用例要的是一份带图例的服务（发布接口不收 legend，改一次）
        patch(f"/api/services/{probe['id']}", {"legend": {"visible": True}})
        page.reload(wait_until="networkidle")
        show_tab(page, "服务")   # reload 后页签回到默认的文件夹栏
        page.wait_for_selector(".mgis-row--svc")
        page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first \
            .locator("[title='属性与渲染参数']").click()
        modal.wait_for(state="visible")
        page.get_by_role("tab", name="可视化").click()
        page.wait_for_selector("#mgis-legend-visible")
        page.get_by_role("radio", name="列", exact=True).click()
        page.wait_for_timeout(300)
        check("切到列：改成数几条竖列", "列数" in modal.inner_text()
              and "2 列" in page.locator("#mgis-legend-cols").inner_text(),
              page.locator("#mgis-legend-cols").inner_text())
        # 12a. 别名：唯一值的每个值都能起名，图例上写名字而不是数字
        alias_boxes = page.locator(".mgis-unique-alias")
        check("唯一值每个值都有别名输入框", alias_boxes.count() == 12,
              str(alias_boxes.count()))
        check("已存的别名回填进表单", alias_boxes.first.input_value() == "类别1",
              alias_boxes.first.input_value())
        alias_boxes.first.fill("林地")
        page.get_by_role("button", name="应用").click()
        page.wait_for_timeout(1500)
        spec = get(f"/api/services/{probe['id']}/spec")
        labels = (spec.get("config") or {}).get("labels") or {}
        entry = next((item for item in (spec.get("legend", {}).get("entries") or [])
                      if item.get("value") == 1), {})
        check("别名落进渲染参数（不是图例配置）", labels.get("1") == "林地",
              json.dumps(labels, ensure_ascii=False)[:80])
        check("图例条目带着别名下来", entry.get("label") == "林地", str(entry))
        more = page.locator(".mgis-legend-more")
        check("条目装不下时先说还有几项", more.count() == 1 and "还有 2 项" in more.inner_text(),
              more.inner_text() if more.count() else "")
        def height() -> float:
            return page.evaluate(
                "() => document.querySelector('.mgis-legend-preview canvas')"
                ".getBoundingClientRect().height")
        before = height()
        more.click()
        page.wait_for_timeout(300)
        after = height()
        check("点开按内容长高（12 条目 = 6 排，多出一整排）", after >= before + 16,
              f"{before} -> {after}")
        page.mouse.move(4, 4)
        page.screenshot(path=str(SHOTS / "legend-02-expanded.png"))
        page.locator(".mgis-legend-more").click()
        page.wait_for_timeout(250)
        check("收起回到原高", abs(height() - before) < 1, f"{height()} vs {before}")
        page.keyboard.press("Escape")
        modal.wait_for(state="detached")
        request = urllib.request.Request(BASE + f"/api/services/{probe['id']}", method="DELETE")
        urllib.request.urlopen(request, timeout=15).read()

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
