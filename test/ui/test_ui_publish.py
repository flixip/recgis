"""剧本 4：资源 → 详情 → 发布 → 服务树 → 上图 → 图层操作 → 底图。

这是最短的一条"真实工作流"：用户点一行看属性，觉得行就发布成服务，
服务入图，然后调显隐、透明度、叠放，最后换成自己能看的底图。
中间每一步的产物（服务行、图层 pane、瓦片）都是下一步的输入。
"""
from __future__ import annotations

import pytest

from ui_dom import base_tiles, layer_z, row_names, show_tab, svc_names

pytestmark = pytest.mark.e2e


def test_from_detail_to_published_layer(page, page_errors):
    # ---- 1. 栅格详情：只有一个 General 页签
    modal = page.locator(".mgis-modal")
    page.locator(".mgis-row--file", has_text="2019_autumn.tif").first.click()
    modal.wait_for(state="visible")
    page.wait_for_selector(".mgis-modal .mgis-stats tbody tr")

    assert modal.get_by_role("tab").count() == 1, "栅格没有属性表"
    assert modal.get_by_role("tab").first.inner_text().strip() == "General"
    assert modal.locator(".mgis-stats tbody tr").count() == 1, "统计一行一波段"
    kv = modal.locator(".mgis-kv").inner_text()
    assert "14792 × 10799" in kv and "EPSG:32650" in kv
    assert modal.locator(".mgis-class").count() == 10, "取值分布十类"
    assert "1/21" in modal.locator(".mgis-sec-head").filter(has_text="统计").inner_text()
    assert page.locator(".mgis-side .mgis-tree").count() == 1, "浮层不把侧栏挤走"

    page.keyboard.press("Escape")
    modal.wait_for(state="detached")

    # ---- 2. 矢量详情：多一页属性表
    page.locator(".mgis-row--file", has_text="河南省.geojson").first.click()
    modal.wait_for(state="visible")
    page.get_by_role("tab", name="属性表").wait_for()
    assert modal.get_by_role("tab").count() == 2
    page.get_by_role("tab", name="属性表").click()
    page.wait_for_selector(".mgis-modal .mgis-table tbody tr")
    assert modal.locator(".mgis-table tbody tr").count() == 18
    assert "郑州市" in modal.locator(".mgis-table tbody tr").first.inner_text()
    assert modal.get_by_role("button", name="下一页").is_disabled(), "单页时下一页禁用"

    page.get_by_role("tab", name="General").click()
    assert "18 个要素" in modal.locator(".mgis-badges").inner_text()
    geom = modal.locator(".mgis-geom").inner_text()
    assert "18" in geom and "面" in geom
    assert modal.locator(".mgis-field-chip").count() == 6

    # ---- 3. 发布（浮层里那条按钮）→ 浮层自己关掉
    page.get_by_role("button", name="发布为服务").click()
    page.wait_for_timeout(1500)
    assert page.locator(".mgis-modal").count() == 0

    # 行上的 ⤴ 也能发布，不用进浮层
    page.locator(".mgis-row--file", has_text="2019_autumn.cog.tif").first \
        .locator("[title='发布为服务']").click()
    page.wait_for_timeout(2600)

    # ---- 4. 服务树：两个服务，带模式标签
    show_tab(page, "服务")
    services = svc_names(page)
    assert len(services) == 2, services
    assert page.locator(".mgis-row--svc .mgis-tag").count() >= 1

    # 点服务入图（列表顺序：后发布的在上）
    page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first.click()
    page.wait_for_timeout(2200)
    page.locator(".mgis-row--svc", has_text="河南省").first.click()
    page.wait_for_timeout(1200)

    assert sorted(row_names(page)) == ["2019_autumn.cog", "河南省"]
    panes = page.evaluate(
        """() => Array.from(document.querySelectorAll('.leaflet-pane'))
             .filter((node) => node.className.includes('mgis-pane'))
             .map((node) => ({ z: Number(node.style.zIndex),
                               kids: node.querySelectorAll('img,svg').length }))"""
    )
    assert len(panes) == 2
    assert sorted(item["z"] for item in panes) == [300, 301], "叠放次序连着递增"
    assert all(item["kids"] > 0 for item in panes), "两层都真的画出来了"

    # ---- 5. 显隐：关掉最上面那层，pane 里清空
    top = page.locator(".mgis-layer-item").first
    top.locator(".mgis-eye").click()
    page.wait_for_timeout(400)
    assert top.locator(".mgis-eye").get_attribute("aria-pressed") == "false"
    assert any(item["kids"] == 0 for item in page.evaluate(
        """() => Array.from(document.querySelectorAll('.leaflet-pane'))
             .filter((node) => node.className.includes('mgis-pane'))
             .map((node) => ({ kids: node.querySelectorAll('img,svg').length }))"""
    ))
    top.locator(".mgis-eye").click()
    page.wait_for_timeout(600)

    # ---- 6. 透明度：选中层展开滑块，读数与 DOM 上的 opacity 一起变
    top.click()
    page.wait_for_timeout(200)
    slider = top.locator("input[type=range]")
    assert slider.count() == 1
    # 直接 el.value= 会被 React 的值跟踪器吞掉，得走原生 setter 再派发 input
    slider.evaluate(
        """el => {
             const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
             setter.call(el, '40')
             el.dispatchEvent(new Event('input', { bubbles: true }))
           }"""
    )
    page.wait_for_timeout(600)
    assert page.locator(".mgis-layer-op em").inner_text().strip() == "40%"
    opacities = page.evaluate(
        """() => Array.from(document.querySelectorAll(
               '.leaflet-pane[class*="mgis-pane"] > .leaflet-layer')).map((node) => node.style.opacity)"""
    )
    assert any(abs(float(value) - 0.4) < 0.02 for value in opacities), opacities

    # ---- 7. 叠放：下移一格，列表顺序和 pane 的 zIndex 一起对调
    # 行尾动作只在 hover / 选中时出现，先点行把它选中，按钮才是可点的
    before = row_names(page)
    first_item = page.locator(".mgis-layer-item").first
    first_item.locator(".mgis-layer-row").click()
    page.wait_for_timeout(200)
    first_item.locator("[title='下移一层']").click()
    page.wait_for_timeout(400)
    after = row_names(page)
    assert after == [before[1], before[0]]
    zs = layer_z(page)
    assert zs[after[0]] > zs[after[1]], zs

    # ---- 8. 底图：树里单开一组、只读单选，URL 挂在行 title 上
    assert page.locator(".mgis-subhead", has_text="底图").count() == 1
    assert page.locator(".mgis-row--base").count() == 3, "两张底图 + 无底图"
    title = page.locator(".mgis-row--base").first.get_attribute("title")
    assert "{z}" in title and "autonavi" in title, title
    assert base_tiles(page) > 0, "默认那张底图在画"

    page.locator(".mgis-row--base", has_text="高德矢量").click()
    page.wait_for_timeout(1200)
    assert base_tiles(page) > 0
    assert "显示中" in page.locator(".mgis-row--base.is-on").inner_text()

    page.locator(".mgis-row--base", has_text="无底图").click()
    page.wait_for_timeout(800)
    assert base_tiles(page) == 0, "选无底图就真的没底图"

    page.locator(".mgis-row--base", has_text="高德影像").click()
    page.wait_for_timeout(1000)
    assert base_tiles(page) > 0

    # ---- 9. 图层上的 × 只移出地图，服务还在树里
    first_item = page.locator(".mgis-layer-item").first
    first_item.locator(".mgis-layer-row").click()
    page.wait_for_timeout(200)
    first_item.locator("[title='移出地图']").click()
    page.wait_for_timeout(400)
    assert len(row_names(page)) == 1
    assert len(svc_names(page)) == 2

    # ---- 10. 窄一点也放得下：右侧面板不压死地图
    page.set_viewport_size({"width": 1100, "height": 760})
    page.wait_for_timeout(600)
    box = page.locator(".mgis-layer-panel").bounding_box()
    assert box and box["x"] + box["width"] <= 1100

    assert not page_errors
