"""e2e 的夹具：一个浏览器、每个剧本一个干净页面，服务端先清空再挂 test_data。

为什么是"一个剧本一个 context"而不是"一个断言开一次浏览器"：这一步测的面板、
下一步就要用它的产物，链条断了后面全是假绿。所以每个用例本身就是一条剧本——
从准备数据一路点到最深，沿途顺手把可见性、位置、状态断言掉。

浏览器整个 session 只起一次；context 每个用例新开，为的是 localStorage
（偏好、角位）从默认开始，不受上一条剧本影响。

跑法（要先把后端起起来）：
    run\\ctl.ps1 start gis          # 8001 + 8000
    E:\\miniconda3\\python.exe -m pytest -m e2e test/ui
不加 -m e2e 时这些用例默认不跑（见 pytest.ini）。
"""
from __future__ import annotations

from urllib.error import HTTPError, URLError

import pytest
from playwright.sync_api import sync_playwright

from ui_api import BASE, DATA, SHOTS, Api


@pytest.fixture(scope="session")
def api() -> Api:
    """后端必须已经在跑：没起就明确说清楚怎么起，别让每条用例各自超时。"""
    client = Api()
    try:
        client.services()
    except (URLError, HTTPError, TimeoutError) as error:
        pytest.exit(
            f"e2e 需要 gisserver 在 {BASE}：先跑 run\\ctl.ps1 start gis（8001 + 8000）。"
            f"当前连不上：{error}",
            returncode=2,
        )
    return client


@pytest.fixture(scope="session")
def browser():
    with sync_playwright() as playwright:
        instance = playwright.chromium.launch()
        yield instance
        instance.close()


@pytest.fixture
def fresh(api: Api) -> Api:
    """每条剧本从零开始：服务清空、test_data 挂上。

    服务是落盘 + 内存单例，不清理的话"发布"这一步根本不会产生新服务，
    后面一串断言就变成在测上一轮留下的东西。
    """
    api.clear()
    api.clear_maps()
    api.mount(DATA)
    return api


@pytest.fixture
def page_errors() -> list[str]:
    """页面运行期错误：剧本最后一句拿它断言，别让 React 报错悄悄过去。"""
    return []


@pytest.fixture
def page(browser, fresh: Api, page_errors: list[str], request):
    """一个用例一个干净 context（偏好从默认开始），浏览器复用。"""
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    instance = context.new_page()
    instance.on("pageerror", lambda error: page_errors.append(str(error)))
    instance.goto(BASE + "/", wait_until="networkidle")
    instance.wait_for_selector(".mgis-tree .mgis-row--file")
    yield instance
    failed = getattr(request.node, "rep_call", None)
    if failed is not None and failed.failed:
        SHOTS.mkdir(parents=True, exist_ok=True)
        instance.screenshot(path=str(SHOTS / f"{request.node.name}.png"))
    context.close()


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    report = outcome.get_result()
    setattr(item, "rep_" + report.when, report)
