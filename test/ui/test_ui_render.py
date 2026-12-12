"""剧本 6：栅格渲染——四种形态、色带、分级、nodata、校验、rev 与真瓦片。

最深的一条：从"服务已发布"开始，把渲染表单点到底，最后还要用 HTTP 去要一张
带算法的瓦片——算法名写错 titiler 会 400/500，出得来图才说明参数真被认了，
比看界面上的回显可靠。
"""
from __future__ import annotations

import json

import pytest

from ui_api import COG
from ui_dom import show_tab

pytestmark = pytest.mark.e2e


def pick_ramp(page, name: str) -> None:
    """色带选择器是自绘色板（原生 option 画不了渐变），点开再点名字。"""
    page.locator("#mgis-ramp").click()
    page.wait_for_selector(".mgis-ramp-item")
    page.locator(f".mgis-ramp-item[data-name='{name}']").click()
    page.wait_for_timeout(150)


def test_raster_render_from_unique_to_nodata(page, fresh, page_errors):
    service = fresh.publish(COG)
    sid = service["id"]
    page.reload(wait_until="networkidle")
    show_tab(page, "服务")
    row = page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first
    row.click()
    page.wait_for_timeout(2200)

    row.locator("[title='属性与渲染参数']").click()
    modal = page.locator(".mgis-modal")
    modal.wait_for(state="visible")
    page.get_by_role("tab", name="可视化").click()
    page.wait_for_selector(".mgis-render")

    # ---- 1. 四种形态，默认唯一值（数据带调色板）
    assert page.locator(".mgis-render-mode").count() == 4
    assert page.locator(".mgis-render-mode.is-on").inner_text().strip() == "唯一值"

    # 图例默认关着，所以选项区一开始不画：先勾上才看得到排数
    page.get_by_label("图例", exact=True).check()
    page.wait_for_timeout(250)
    assert page.locator("#mgis-legend-cols").input_value() == "2"
    assert "排数" in modal.inner_text()
    page.get_by_label("图例", exact=True).uncheck()
    page.wait_for_timeout(200)

    # 色带/图例共用服务端那张全表
    assert len(fresh.call("/api/ramps").get("ramps", [])) > 100

    # ---- 2. 连续：整份替换（不该留着 unique 的键）
    page.get_by_role("radio", name="连续").click()
    page.wait_for_timeout(250)
    assert page.locator("#mgis-ramp").count() == 1

    page.locator("#mgis-ramp").click()
    page.wait_for_selector(".mgis-ramp-item")
    assert page.locator(".mgis-ramp-item").count() == 3, "色带先只摆 3 个"
    more = page.locator(".mgis-ramp-more")
    assert more.count() == 1 and "还有 18 个" in more.inner_text()

    more.click()
    page.wait_for_timeout(250)
    ramps = page.locator(".mgis-ramp-item").count()
    assert ramps >= 20, f"点展开才全铺：{ramps}"
    bars = page.evaluate(
        """() => Array.from(document.querySelectorAll('.mgis-ramp-item .mgis-ramp-bar'))
             .filter((node) => node.style.background.includes('gradient')).length"""
    )
    assert bars == ramps, f"每个色带都要带渐变条：{bars}/{ramps}"

    page.locator(".mgis-ramp-item[data-name='viridis']").click()
    page.wait_for_timeout(250)
    assert "viridis" in page.locator("#mgis-ramp").inner_text()
    assert page.locator(".mgis-ramp-item").count() == 0, "选完要收起来"

    page.get_by_role("button", name="用统计").click()
    page.get_by_role("button", name="应用").click()
    page.wait_for_timeout(1600)
    assert "已更新" in modal.inner_text()
    assert "v2" in row.inner_text(), "保存后 rev 升到 v2"
    assert page.evaluate(
        """() => Array.from(document.querySelectorAll(
            '.leaflet-pane[class*="mgis-pane"] img')).some((img) => img.src.includes('rev=2'))"""
    ), "图层上的瓦片地址要带上新 rev"

    # ---- 3. 分级：断点回服务端按像元算，方法可换
    page.get_by_role("radio", name="分级").click()
    page.wait_for_timeout(1400)
    assert page.locator("#mgis-class-method").count() == 1
    assert page.locator("#mgis-class-count").count() == 1
    methods = page.locator("#mgis-class-method option").all_inner_texts()
    assert len(methods) == 3, methods

    breaks = page.locator(".mgis-render-row textarea").first
    jenks = breaks.input_value()
    assert jenks, "切到分级先按自然间断算一组断点"

    page.locator("#mgis-class-method").select_option("equal")
    page.wait_for_timeout(1400)
    equal = breaks.input_value()
    assert equal and equal != jenks, f"换方法断点要重算：{jenks} -> {equal}"

    page.locator("#mgis-class-count").select_option("4")
    page.wait_for_timeout(1400)
    assert page.locator(".mgis-class-color").count() == 4
    assert page.locator(".mgis-class-label").count() == 4, "每段一个别名框"
    assert "–" in page.locator(".mgis-class-label").first.input_value(), "段名默认写区间"
    counts = page.locator("#mgis-class-count option").all_inner_texts()
    assert counts and counts[-1] == "12", counts

    page.locator("#mgis-class-count").select_option("12")
    page.wait_for_timeout(1600)
    assert page.locator(".mgis-class-color").count() >= 10, "12 段也画得出来"

    # 分级也能选色带：按段数从色带上取色
    assert page.locator("#mgis-class-ramp").count() == 1
    before = page.evaluate(
        """() => Array.from(document.querySelectorAll('.mgis-class-color input[type=color]'))
             .map((node) => node.value)"""
    )
    page.locator("#mgis-class-ramp").click()
    page.wait_for_selector(".mgis-ramp-item")
    page.locator(".mgis-ramp-item[data-name='viridis']").click()
    page.wait_for_timeout(1000)
    after = page.evaluate(
        """() => Array.from(document.querySelectorAll('.mgis-class-color input[type=color]'))
             .map((node) => node.value)"""
    )
    assert after and after != before, f"{before[:3]} -> {after[:3]}"
    assert after[0] == "#440154", "取的是 viridis 的首段色"
    assert len(after) == len(before), "段数不变、颜色条数还对得上"

    # 回连续：后面的 nodata / 报错用例走连续那一套
    page.get_by_role("radio", name="连续").click()
    page.wait_for_timeout(250)
    pick_ramp(page, "viridis")

    # ---- 4. nodata 值：输入框里不写等号，`=` 由前端补
    page.locator("#mgis-mask").fill("1")
    assert page.locator("#mgis-mask").input_value() == "1"
    page.get_by_role("button", name="应用").click()
    page.wait_for_timeout(1600)
    assert "已更新" in modal.inner_text()
    assert "v3" in row.inner_text(), "nodata 改动也升 rev"

    query = fresh.spec(sid).get("query") or {}
    assert query.get("mask_cond") == "=1", json.dumps(query, ensure_ascii=False)
    status, detail = fresh.tile_status(sid)
    assert status == 200 and "image" in detail, f"带算法的瓦片要真的出得来：{status} {detail}"

    # ---- 5. 区间不接受：只做等值列表，把服务端原文贴出来
    page.locator("#mgis-mask").fill("<=0")
    page.get_by_role("button", name="应用").click()
    page.wait_for_timeout(1400)
    assert "只支持等值列表" in page.locator(".mgis-render-error").inner_text()
    assert "v3" in row.inner_text(), "被拒不动 rev"
    page.locator("#mgis-mask").fill("1")

    # ---- 6. 非法数字也是服务端说了算：原文贴出来、rev 不动
    pick_ramp(page, "viridis")
    page.locator(".mgis-render-num").first.fill("不是数字")
    page.get_by_role("button", name="应用").click()
    page.wait_for_timeout(1400)
    assert page.locator(".mgis-render-error").inner_text()
    assert "v3" in row.inner_text()

    assert not page_errors
