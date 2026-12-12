"""剧本 5：服务这一侧的生命周期——外部 XYZ、坏模板、删服务级联。

起点是"已经发布好的一个本地服务"，用 API 摆好（这条剧本测的不是发布，是发布之后
服务怎么被加、被拦住、被删）。删服务放在最后：它会连引用它的图层一起带走。
"""
from __future__ import annotations

import pytest

from ui_api import COG
from ui_dom import row_names, show_tab, svc_names

pytestmark = pytest.mark.e2e

XYZ = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"


def test_external_service_and_delete_cascade(page, fresh, page_errors):
    fresh.publish(COG)
    page.reload(wait_until="networkidle")
    show_tab(page, "服务")
    assert svc_names(page) == ["2019_autumn.cog"]

    # 本地服务上图
    page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first.click()
    page.wait_for_timeout(2200)
    assert row_names(page) == ["2019_autumn.cog"]

    # 粘一个外部 XYZ 模板：建的是只读服务，不是直接塞一层
    page.get_by_role("button", name="添加服务").click()
    page.locator(".mgis-side-add input").fill(XYZ)
    page.get_by_role("button", name="添加", exact=True).click()
    page.wait_for_timeout(1600)

    services = svc_names(page)
    assert any("tile.openstreetmap.org" in item for item in services), services
    assert page.locator(".mgis-row--svc .mgis-tag", has_text="外部").count() == 1

    page.locator(".mgis-row--svc", has_text="tile.openstreetmap.org").first.click()
    page.wait_for_timeout(1500)
    assert sorted(row_names(page)) == ["2019_autumn.cog", "tile.openstreetmap.org"]
    assert page.locator(".mgis-layer-item").first.locator(".mgis-layer-tag").count() == 1, \
        "图上那层也要标外部"

    # 坏模板要拦住，不能静默建一个画不出来的服务
    page.get_by_role("button", name="添加服务").click()
    page.locator(".mgis-side-add input").fill("这里没有占位符")
    page.get_by_role("button", name="添加", exact=True).click()
    page.wait_for_timeout(400)
    assert page.locator(".mgis-note--error").count() == 1
    assert len(svc_names(page)) == 2

    # 服务详情：外部只有 General，本地栅格多一页可视化
    modal = page.locator(".mgis-modal")
    page.locator(".mgis-row--svc", has_text="tile.openstreetmap.org").first \
        .locator("[title='属性与渲染参数']").click()
    modal.wait_for(state="visible")
    page.wait_for_selector(".mgis-modal .mgis-kv")
    assert modal.get_by_role("tab").count() == 1
    page.keyboard.press("Escape")
    modal.wait_for(state="detached")

    page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first \
        .locator("[title='属性与渲染参数']").click()
    modal.wait_for(state="visible")
    page.get_by_role("tab", name="可视化").wait_for()
    assert modal.get_by_role("tab").count() == 2
    page.keyboard.press("Escape")
    modal.wait_for(state="detached")

    # 删服务：确认框通过后，引用它的图层一起下掉
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first \
        .locator("[title='删除服务（不动真源）']").click()
    page.wait_for_timeout(1400)
    assert svc_names(page) == ["tile.openstreetmap.org"]
    assert row_names(page) == ["tile.openstreetmap.org"]
    assert fresh.service_named("2019_autumn.cog") is None

    assert not page_errors
