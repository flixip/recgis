"""剧本里反复用到的"看一眼 DOM"：图层 pane、树里的行、角上的位置。

这些都只读页面，不改状态——改状态的动作写在用例里，读起来才看得出剧本顺序。
"""
from __future__ import annotations

from playwright.sync_api import Page


def panes(page: Page) -> list[dict]:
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


def row_names(page: Page) -> list[str]:
    return page.locator(".mgis-layer-item .mgis-layer-name").all_inner_texts()


def svc_names(page: Page) -> list[str]:
    return page.locator(".mgis-tree .mgis-row--svc .mgis-row-name").all_inner_texts()


def layer_z(page: Page) -> dict[str, int]:
    """图层名 -> 它的 pane 的 zIndex（pane 的类名里带服务 id）。"""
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


def show_tab(page: Page, label: str) -> None:
    """切到某一栏。已经是那栏就什么都不做——再点一次是收起，会把后面的选择器全饿死。"""
    tab = page.locator(".mgis-side-tab", has_text=label)
    if tab.get_attribute("aria-selected") != "true":
        tab.click()
        page.wait_for_timeout(200)


def base_tiles(page: Page) -> int:
    return page.locator(".leaflet-tile-pane img").count()


def stage_top(page: Page) -> int:
    """地图区上沿：角里第一件的上沿 = 这个 + 10，别写死屏幕坐标。"""
    return page.evaluate(
        "() => Math.round(document.querySelector('.mgis-stage').getBoundingClientRect().top)")


def open_prefs(page: Page):
    page.locator(".mgis-nav button[title^='界面偏好']").click()
    page.wait_for_selector(".mgis-prefs")
    return page.locator(".mgis-modal")


def close_prefs(page: Page) -> None:
    page.locator(".mgis-modal-x").click()
    page.wait_for_timeout(250)


def pref_block(page: Page, label: str):
    """偏好里的一块：可能是 .mgis-pref-block（带开关的两块），也可能是 .mgis-pref-row。"""
    return page.locator(".mgis-pref-block, .mgis-pref-row").filter(
        has=page.locator(f".mgis-pref-label:text-is('{label}')"))


def corner_cells(page: Page, corner: str) -> list[list[int]]:
    """某个角里每件的 [left, top]，用来判断谁贴角、谁横着排、谁竖着排。"""
    return page.evaluate(
        """(corner) => Array.from(
             document.querySelectorAll('.mgis-corner--' + corner + ' .mgis-corner-cell'))
             .map((cell) => {
               const box = cell.getBoundingClientRect()
               return [Math.round(box.left), Math.round(box.top)]
             })""",
        corner,
    )


def no_errors(errors: list[str]) -> None:
    assert not errors, f"页面有 JS 运行期错误：{errors[:3]}"
