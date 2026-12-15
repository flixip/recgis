"""剧本 1：外壳——导航栏、目录两栏、地图底边工具条。

最浅的一条，不碰数据：确认这一屏的骨架是对的，后面所有剧本都站在它上面。
"""
from __future__ import annotations

import pytest

pytestmark = pytest.mark.e2e


def test_shell_tabs_and_dock(page, page_errors):
    # 顶上一整条导航栏横贯全窗，品牌和开关都在它上面
    assert page.locator(".mgis-app > .mgis-nav").count() == 1
    assert page.locator(".mgis-nav .mgis-brand").count() == 1

    # 目录抬头只有"目录"两个字：副文案在停靠形态会被手柄压住，已撤。
    # 默认是窗格形态，所以抬头右侧恰好一个「关闭目录」——整列收起就在那儿；
    # 侧栏/停靠那种"把手开合"是不带按钮的（见 test_ui_catalog）
    assert page.locator(".mgis-side-head .mgis-side-title").count() == 1
    assert page.locator(".mgis-side-head .mgis-side-sub").count() == 0
    assert page.locator(".mgis-pane--cat .mgis-side-head button").count() == 1
    assert page.locator(".mgis-pane--cat button[title='关闭目录']").count() == 1

    tabs = page.locator(".mgis-side-tab")
    assert tabs.count() == 2
    assert "文件夹" in tabs.nth(0).inner_text()
    assert "服务" in tabs.nth(1).inner_text()

    # 默认开文件夹栏，动作只有一个
    assert page.locator(".mgis-side-actions button").count() == 1
    assert "连接文件夹" in page.locator(".mgis-side-actions").inner_text()

    # 一次只开一栏；再点当前那栏就收起
    tabs.nth(1).click()
    page.wait_for_timeout(200)
    assert "添加服务" in page.locator(".mgis-side-actions").inner_text()
    assert page.locator(".mgis-row--file").count() == 0

    tabs.nth(0).click()
    page.wait_for_timeout(200)
    assert page.locator(".mgis-row--file").count() >= 1

    tabs.nth(0).click()
    page.wait_for_timeout(200)
    assert page.locator(".mgis-tree").count() == 0, "再点当前页签要收起"

    tabs.nth(0).click()
    page.wait_for_timeout(200)
    assert page.locator(".mgis-row--file").count() >= 1

    # 树是铺开的文件夹 + 带图标的文件行，不是一列方块
    assert page.locator(".mgis-row--dir .mgis-row-icon svg").count() >= 1
    assert page.locator(".mgis-row--file .mgis-row-icon svg").count() >= 1

    # 地图底边三个算子，点开是带校验的表单面板（第一个是转 COG）
    assert page.locator(".mgis-dock-bar .mgis-dock-btn").count() == 3
    page.locator(".mgis-dock-btn").first.click()
    page.wait_for_timeout(700)
    assert page.locator(".mgis-dock-panel .mgis-tool-form").count() == 1
    assert page.locator(".mgis-dock-panel .mgis-tool-field").count() >= 5
    assert "→ 栅格" in page.locator(".mgis-dock-panel").inner_text(), "面板要写出参类型"
    page.locator(".mgis-dock-panel .mgis-icon-btn").click()
    page.wait_for_timeout(200)
    assert page.locator(".mgis-dock-panel").count() == 0

    # 暗色是默认（白底刺眼）
    assert page.evaluate("document.documentElement.dataset.theme") == "dark"

    assert not page_errors
