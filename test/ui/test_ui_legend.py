"""剧本 7：图例——默认不贴、手动开、预览、换角、别名、装不下，最后看矢量那侧的图例。

图例是"渲染表单里的一段"，所以这条剧本接着渲染面板往下走：改图例不该动 rev，
图例的名字/别名却落在渲染参数里——这两件事在同一条链上才看得出区别。
"""
from __future__ import annotations

import pytest

from ui_api import COG, VECTOR
from ui_dom import close_prefs, open_prefs, pref_block, show_tab

pytestmark = pytest.mark.e2e

CLASSES = {str(value): f"#2050a{value % 10}" for value in range(1, 13)}
LABELS = {str(value): f"类别{value}" for value in range(1, 13)}


def open_render_tab(page, name: str):
    show_tab(page, "服务")
    page.locator(".mgis-row--svc", has_text=name).first \
        .locator("[title='属性与渲染参数']").click()
    modal = page.locator(".mgis-modal")
    modal.wait_for(state="visible")
    page.get_by_role("tab", name="可视化").click()
    page.wait_for_selector("#mgis-legend-visible")
    return modal


def test_legend_default_off_then_full_config(page, fresh, page_errors):
    # 12 类唯一值：横向每排 2 个，5 排只放得下 10 个，好让"还有 n 项"出现
    fresh.publish(COG, render={"mode": "unique", "bidx": [1],
                               "colors": CLASSES, "labels": LABELS})
    page.reload(wait_until="networkidle")
    show_tab(page, "服务")
    page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first.click()
    page.wait_for_timeout(2200)

    modal = open_render_tab(page, "2019_autumn.cog")
    row = page.locator(".mgis-row--svc", has_text="2019_autumn.cog").first

    # ---- 1. 新服务默认不画图例：一进来就贴一屏图例不是用户要的
    assert page.locator(".mgis-legend-box").count() == 0
    assert page.locator(".mgis-legend-block").count() == 0, "不勾时整块虚线框也收着"
    assert page.locator("#mgis-legend-visible").count() == 1

    # 图例行就在渲染表单里，整页只有一个「应用」
    assert page.locator(".mgis-render-grid #mgis-legend-visible").count() == 1
    assert modal.get_by_role("button", name="应用").count() == 1
    assert modal.get_by_role("button", name="保存图例").count() == 0

    # ---- 2. 手动勾上才有，落在图例区（默认左下）
    page.get_by_label("图例", exact=True).check()
    page.locator("#mgis-legend-title").fill("秋季影像")
    page.get_by_role("button", name="应用").click()
    page.wait_for_timeout(1400)
    assert page.locator(".mgis-corner--bl .mgis-legend-box", has_text="秋季影像").count() == 1
    assert "v1" in row.inner_text(), "改图例不动 rev"

    # ---- 3. 图例区是虚线框：左边选项、右边 canvas 预览
    #     唯一值谈"排/列"（不是横/竖），文案和下拉一起跟着变
    assert page.locator(".mgis-legend-block").count() == 1
    assert page.locator(".mgis-legend-block-fields").count() == 1
    assert page.locator(".mgis-legend-preview canvas").count() == 1
    size = page.evaluate(
        """() => {
             const canvas = document.querySelector('.mgis-legend-preview canvas')
             return canvas ? [canvas.width, canvas.height] : [0, 0]
           }"""
    )
    assert size[0] > 100 and size[1] > 50, f"预览是真画了：{size}"

    note = page.locator(".mgis-legend-preview-note")
    assert "2 排" in note.inner_text(), note.inner_text()
    page.get_by_role("radio", name="列", exact=True).click()
    page.wait_for_timeout(300)
    assert "2 列" in note.inner_text()
    assert "列数" in modal.inner_text()
    assert "2 列" in page.locator("#mgis-legend-cols").inner_text()
    page.get_by_role("radio", name="排", exact=True).click()
    page.wait_for_timeout(300)
    assert "2 排" in note.inner_text()

    # ---- 4. 关掉就消失；再勾回来又出现
    page.get_by_label("图例", exact=True).uncheck()
    page.get_by_role("button", name="应用").click()
    page.wait_for_timeout(1400)
    assert page.locator(".mgis-corner--bl .mgis-legend-box", has_text="秋季影像").count() == 0
    assert page.locator(".mgis-legend-block").count() == 0
    page.get_by_label("图例", exact=True).check()
    page.get_by_role("button", name="应用").click()
    page.wait_for_timeout(1400)
    assert page.locator(".mgis-corner--bl .mgis-legend-box", has_text="秋季影像").count() == 1

    # ---- 5. 列模式 + 别名：12 个值每个都能起名，图例上写名字
    page.get_by_role("radio", name="列", exact=True).click()
    page.wait_for_timeout(300)
    assert "列数" in modal.inner_text()
    assert "2 列" in page.locator("#mgis-legend-cols").inner_text(), \
        page.locator("#mgis-legend-cols").inner_text()

    aliases = page.locator(".mgis-unique-alias")
    assert aliases.count() == 12
    assert aliases.first.input_value() == "类别1", "已存的别名要回填"
    aliases.first.fill("林地")
    page.get_by_role("button", name="应用").click()
    page.wait_for_timeout(1600)

    spec = fresh.spec(next(item["id"] for item in fresh.services()
                          if item["name"] == "2019_autumn.cog"))
    labels = (spec.get("config") or {}).get("labels") or {}
    assert labels.get("1") == "林地", "别名落进渲染参数，不是图例配置"
    entry = next((item for item in (spec.get("legend", {}).get("entries") or [])
                  if item.get("value") == 1), {})
    assert entry.get("label") == "林地", "图例条目要带着别名下来"

    # ---- 6. 条目装不下先说还有几项，点开按内容长高，再点收回去
    more = page.locator(".mgis-legend-more")
    assert more.count() == 1 and "还有 2 项" in more.inner_text()

    def canvas_height() -> float:
        return page.evaluate(
            "() => document.querySelector('.mgis-legend-preview canvas')"
            ".getBoundingClientRect().height")

    before = canvas_height()
    more.click()
    page.wait_for_timeout(350)
    assert canvas_height() >= before + 16, f"{before} -> {canvas_height()}"
    page.locator(".mgis-legend-more").click()
    page.wait_for_timeout(300)
    assert abs(canvas_height() - before) < 1

    page.keyboard.press("Escape")
    modal.wait_for(state="detached")

    # ---- 7. 图例区在偏好里：换角跟着走，关掉整块不画
    open_prefs(page)
    legend_row = pref_block(page, "图例区")
    assert legend_row.count() == 1
    legend_row.get_by_role("button", name="左上").click()
    page.wait_for_timeout(400)
    assert page.locator(".mgis-corner--tl .mgis-legend-box", has_text="秋季影像").count() == 1
    legend_row.get_by_role("switch").click()
    page.wait_for_timeout(300)
    assert page.locator(".mgis-legend-box").count() == 0
    legend_row.get_by_role("switch").click()
    page.wait_for_timeout(300)
    close_prefs(page)
    assert page.locator(".mgis-corner--tl .mgis-legend-box", has_text="秋季影像").count() == 1

    # ---- 8. 矢量服务：可视化页只有图例，没有渲染表单
    fresh.publish(VECTOR)
    page.reload(wait_until="networkidle")
    modal = open_render_tab(page, "河南省")
    assert modal.get_by_role("tab").count() == 3, "General / 属性表 / 可视化"
    assert modal.locator(".mgis-render-mode").count() == 0
    assert modal.locator("#mgis-ramp").count() == 0
    assert modal.locator("#mgis-mask").count() == 0
    assert modal.get_by_role("button", name="应用").count() == 1

    assert not page_errors
