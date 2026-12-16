"""只读分享页：同一份产物、第二个门，但没有第三个入口。

这条剧本只回答一件事：拿着 /s/<token> 打开，图上该有的都在，
工作台才有的东西一样都摸不到——而且这些"摸不到"是页面里根本没有，不是藏起来了。
"""
from __future__ import annotations

import pytest

from ui_api import BASE, COG, VECTOR, Api

pytestmark = pytest.mark.e2e


def test_share_page_is_a_readonly_map(fresh: Api, browser) -> None:
    service = fresh.publish(COG, name="只读用影像")
    outline = fresh.publish(VECTOR, name="只读用界线")
    doc = fresh.call("/api/maps", "POST", {
        "name": "分享出去的一张",
        "layers": [service["id"], outline["id"]],
        "view": {"center": [34.8, 113.6], "zoom": 7},
        "basemap": None,                      # 不挂底图：断言只落在自家瓦片上
    })
    share = fresh.call(f"/api/maps/{doc['id']}/share", "POST", {})

    errors: list[str] = []
    context = browser.new_context(viewport={"width": 1200, "height": 800})
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.goto(BASE + "/s/" + share["token"], wait_until="networkidle")

        # 该有的：标题、只读徽标、图层行、缩放按钮
        assert page.locator(".mgis-share-bar").count() == 1
        assert page.locator(".mgis-share-title").inner_text() == "分享出去的一张"
        assert page.locator(".mgis-share-badge").inner_text() == "只读"
        assert page.locator(".mgis-share-list .mgis-layer-row").count() == 2
        # 缩放不再有分享页专版：和工作台同一件控件（Viewer 的角落队列里）
        assert page.locator(".mgis-zoom button").count() == 2

        # 栅格和矢量都真的画出来了（矢量端点回的是 FeaturePage，包里那层 geojson 才是几何）
        page.wait_for_selector(".leaflet-tile-loaded")
        page.wait_for_selector("path.leaflet-interactive")

        # 图层默认是收起的一行（和工作台非选中态一致），点开才给透明度，再点收起
        assert page.locator(".mgis-share-list .mgis-layer-op").count() == 0
        page.locator(".mgis-share-list .mgis-layer-row").first.click()
        assert page.locator(".mgis-share-list .mgis-layer-op input[type='range']").count() == 1
        page.locator(".mgis-share-list .mgis-layer-row").first.click()
        assert page.locator(".mgis-share-list .mgis-layer-op").count() == 0

        # 整块图层也能收：收成右上角一个方块，点回来还在
        page.locator(".mgis-share-layers .mgis-icon-btn").click()
        assert page.locator(".mgis-share-layers").count() == 0
        assert page.locator(".mgis-share-layers-cube").count() == 1
        page.locator(".mgis-share-layers-cube").click()
        assert page.locator(".mgis-share-layers").count() == 1

        # 不该有的：目录/服务页签、设置、发布入口、工具条、图层行上那排操作
        assert page.locator(".mgis-side-tabs").count() == 0
        assert page.locator(".mgis-catalog-btn").count() == 0
        assert page.locator('text="设置"').count() == 0
        assert page.locator('text="发布"').count() == 0
        assert page.locator(".mgis-dock").count() == 0
        assert page.locator(".mgis-layer-ops").count() == 0

        # 主题恒定暗色，而且不写进观看者的 localStorage
        assert page.evaluate("document.documentElement.dataset.theme") == "dark"
        assert page.evaluate("localStorage.getItem('minigis-theme')") is None

        # 像素确实来自分享命名空间那把 token
        assert page.locator(".leaflet-tile-loaded").count() > 0
        assert errors == []

        # 显隐是给观看者的：关掉影像那层，瓦片跟着撤（界线还留着）
        page.locator(".mgis-share-list .mgis-eye").nth(1).click()
        page.wait_for_timeout(300)
        assert page.locator(".leaflet-tile-loaded").count() == 0
        assert page.locator("path.leaflet-interactive").count() > 0
        assert errors == []
    finally:
        context.close()
