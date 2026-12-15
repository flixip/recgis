"""剧本 3：目录控件——一个把手两种形态（侧栏推入 / 停靠浮动），外加拖动手柄。

侧栏和停靠共用同一份目录内容，所以这条剧本顺带把"侧栏开合、地图让位、页签和树
还在不在"一起确认掉：把手点开的是不是同一份东西，是这条剧本最深的那个断言。
"""
from __future__ import annotations

import pytest

from ui_dom import close_prefs, open_prefs, pref_block

pytestmark = pytest.mark.e2e


def test_catalog_sidebar_dock_and_drag(page, page_errors):
    # 默认是"目录窗格"（钉在右边一整列）。这条剧本测的是把手 + 侧栏/停靠那两套外壳，
    # 所以先把形态切回侧栏；窗格本身由 test_ui_panes 管
    assert page.locator(".mgis-pane--cat").count() == 1
    open_prefs(page)
    pref_block(page, "目录").get_by_role("button", name="侧栏", exact=True).click()
    page.wait_for_timeout(300)
    close_prefs(page)

    # 侧栏形态：推入一整列，地图让位
    assert page.locator(".mgis-cat--sidebar.is-open").count() == 1
    assert page.locator(".mgis-stage").bounding_box()["x"] >= 300, "侧栏占列，地图跟着右移"

    # 点把手收起：那一列让出来，导航栏还在；占列只剩左边那条地图侧栏
    page.locator(".mgis-catalog-btn").click()
    page.wait_for_timeout(400)
    assert page.locator(".mgis-cat--sidebar.is-open").count() == 0
    assert page.locator(".mgis-nav").count() == 1
    rail = page.locator(".mgis-rail").first.bounding_box()
    stage = page.locator(".mgis-stage").bounding_box()
    if rail:
        # 中间还隔着那道窗格缝（--mgis-gutter-w）
        assert abs(stage["x"] - (rail["x"] + rail["width"])) <= 8, "目录收起后只剩地图侧栏占列"
    else:
        assert stage["x"] < 20

    # 再点拉回来
    page.locator(".mgis-catalog-btn").click()
    page.wait_for_timeout(400)
    assert page.locator(".mgis-cat--sidebar.is-open").count() == 1
    assert page.locator(".mgis-row--file").count() >= 1

    # 切停靠：先收起侧栏，切完才是真"地图上什么目录都没有"
    page.locator(".mgis-catalog-btn").click()
    page.wait_for_timeout(350)
    open_prefs(page)
    pref_block(page, "目录").get_by_role("button", name="停靠", exact=True).click()
    page.wait_for_timeout(250)
    close_prefs(page)
    assert page.locator(".mgis-side").count() == 0

    # 把手点开的还是同一份目录（页签、树都在），只是换了外壳
    page.locator(".mgis-catalog-btn").click()
    page.wait_for_timeout(350)
    dock = page.locator(".mgis-cat--dock")
    assert dock.count() == 1
    assert dock.locator(".mgis-side-tab").count() == 2
    assert dock.locator(".mgis-row--file").count() >= 1
    assert dock.locator(".mgis-side-grip").count() == 1, "浮层标题条上要有拖动手柄"

    # 手柄拖动：浮层跟着走，位移与鼠标一致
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
    assert abs((after["x"] - before["x"]) - 160) <= 2
    assert abs((after["y"] - before["y"]) + 120) <= 2

    # 浮层上的关闭按钮只关浮层，把手还在
    page.locator(".mgis-side-head button[title='关闭目录']").click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-side").count() == 0
    assert page.locator(".mgis-catalog-btn").count() == 1

    # 切回侧栏：从把手所在那一侧推入
    open_prefs(page)
    pref_block(page, "目录").get_by_role("button", name="侧栏", exact=True).click()
    page.wait_for_timeout(250)
    close_prefs(page)
    page.locator(".mgis-catalog-btn").click()
    page.wait_for_timeout(350)
    assert page.locator(".mgis-cat--sidebar.mgis-cat--left").count() == 1
    assert page.locator(".mgis-row--file").count() >= 1
    assert page.locator(".mgis-stage").bounding_box()["x"] >= 300

    # 目录整块关掉：连把手都不画
    open_prefs(page)
    pref_block(page, "目录").get_by_role("switch").click()
    page.wait_for_timeout(300)
    close_prefs(page)
    assert page.locator(".mgis-catalog-btn").count() == 0
    assert page.locator(".mgis-side").count() == 0

    assert not page_errors
