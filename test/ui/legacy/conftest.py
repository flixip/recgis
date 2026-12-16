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

import os
import shutil
import sys
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError, URLError

import pytest
from playwright.sync_api import sync_playwright

# 归档后脚本同目录的 ui_api/ui_dom 仍按平铺导入；把本目录加回 sys.path 才能被收集
sys.path.insert(0, str(Path(__file__).resolve().parent))
from ui_api import BASE, DATA, SHOTS, Api

# 这些剧本写于旧工作台（prefs 角位 / showcase / 服务级图例勾选）时代，
# 选择器与流程都已过时；默认全部不收集。只有显式设置 MINIGIS_LEGACY_E2E=1 才尝试。
collect_ignore_glob = [] if os.environ.get("MINIGIS_LEGACY_E2E") == "1" else ["*.py"]

# 真注册表（.minigis/*.json）就在仓库根下；剧本会把它清空，先留个底
REGISTRY = Path(__file__).resolve().parents[2] / ".minigis"


@pytest.fixture(scope="session", autouse=True)
def registry_backup():
    """动手之前把真注册表拷一份。

    fresh 夹具要 clear / clear_maps，清的是**正在跑的那个服务**的落盘文件，
    本机攒的服务、地图、分享快照会一起没。所以先拷到 .minigis/e2e-backup-<时间>/：
    真要还原就停服务 → 把里面的 json 拷回 .minigis/ → 把 workspace/ 里那几份
    工程文件拷回 .minigis/workspace/ → 起服务（注册表是启动时读进内存的，
    只拷文件不重启不生效）。

    工程文件（`*.mapjson`）也要拷：地图是文件，`DELETE /api/maps/{id}` 连文件一起删，
    只备份 json 的话还原出来是一张指向空处的图。
    """
    files = sorted(REGISTRY.glob("*.json")) if REGISTRY.exists() else []
    projects = sorted((REGISTRY / "workspace").glob("*.mapjson")) if REGISTRY.exists() else []
    empty = all(path.stat().st_size < 60 for path in files)
    if (not files and not projects) or (files and empty and not projects):
        yield None
        return
    dest = REGISTRY / f"e2e-backup-{datetime.now():%Y%m%d-%H%M%S}"
    dest.mkdir(parents=True, exist_ok=True)
    for path in files:
        shutil.copy2(path, dest / path.name)
    if projects:
        (dest / "workspace").mkdir(exist_ok=True)
        for path in projects:
            shutil.copy2(path, dest / "workspace" / path.name)
    print(f"\n[e2e] 注册表已备份：{dest}")
    yield dest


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
    """一个用例一个干净 context（偏好从默认开始），浏览器复用。

    从 `/map/draft` 进：`/` 现在是开始页（最近工程 / 服务预览），工作台在 `/map/{id}`，
    草稿有它自己的地址——剧本要的是"一张空地图的工作台"，不是入口页。
    """
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    instance = context.new_page()
    instance.on("pageerror", lambda error: page_errors.append(str(error)))
    instance.goto(BASE + "/map/draft", wait_until="networkidle")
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
