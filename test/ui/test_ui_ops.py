"""算子的剧本：转 COG -> 镶嵌 -> 入图 -> 表达式 -> 发布。

为什么是一条而不是三条：后面两步都吃前面一步的产物（镶嵌要 COG、入图要镶嵌服务），
拆开就得各自造一遍数据，还没测到"产物真的能用"。可见性同理——转完 COG 该在目录里
看到新文件、镶嵌完该在地图上看到那块、表达式出图该有真实像素，顺手一起断言。

数据是现造的（两块 COG + 一块普通 tif，各 30KB 级），不往 test_data 里塞产物。
"""
from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

import pytest
import rasterio
from rasterio.windows import Window

from minigis.catalog.cog import convert

from ui_api import COG, Api


@pytest.fixture(scope="module")
def ops_dir() -> Path:
    """两块 COG（拼镶嵌用）+ 一块普通 tif（转 COG 用），同一目录。"""
    root = Path(tempfile.mkdtemp(prefix="mgis-e2e-ops-"))
    try:
        with rasterio.open(COG) as src:
            height, width = src.shape
            profile = src.profile.copy()
            for index, left in enumerate((0, width // 2)):
                window = Window(left, 0, width // 2, height)
                target = root / f"part{index}.tif"
                profile.update(width=window.width, height=window.height)
                with rasterio.open(target, "w", **profile) as dst:
                    dst.write(src.read(window=window))
                convert(target, mode="cog")
            with rasterio.open(root / "plain.tif", "w", **profile) as dst:
                dst.write(src.read(window=Window(0, 0, width // 2, height)))
        yield root
    finally:
        shutil.rmtree(root, ignore_errors=True)


@pytest.mark.e2e
def test_ops_chain(page, api: Api, ops_dir: Path, page_errors: list[str]) -> None:
    api.mount(ops_dir)
    page.reload(wait_until="networkidle")
    page.wait_for_selector(".mgis-tree .mgis-row--file")
    try:
        # ---- 1 转 COG：产物落在源旁边，目录树里要能看见
        page.get_by_role("button", name="转 COG").first.click()
        page.locator(".mgis-dock-input").first.select_option(label="plain.tif")
        page.get_by_role("button", name="转成 COG").click()
        page.wait_for_selector(".mgis-dock-result", timeout=90_000)
        assert "plain_cog.tif" in page.locator(".mgis-dock-result").inner_text()
        page.wait_for_selector(".mgis-tree .mgis-row--file:has-text('plain_cog.tif')",
                               timeout=30_000)

        # ---- 2 镶嵌：两块 COG -> .mosjson + 一个 mosaic 服务，并且能入图
        page.get_by_role("button", name="镶嵌").first.click()
        for name in ("part0_cog.tif", "part1_cog.tif"):
            page.locator(".mgis-dock-opt", has_text=name).first.locator("input").check()
        page.get_by_role("button", name="拼成虚拟栅格（2）").click()
        page.wait_for_selector(".mgis-dock-result", timeout=90_000)
        result = page.locator(".mgis-dock-result").inner_text()
        assert ops_dir.name in result and "索引" in result

        page.get_by_role("button", name="加入地图").click()
        page.wait_for_selector(f".mgis-layer-row:has-text('{ops_dir.name}')", timeout=30_000)
        mosaic = api.service_named(ops_dir.name)
        assert mosaic is not None and mosaic["kind"] == "mosaic"
        status, kind = api.tile_status(mosaic["id"], z=12, x=3342, y=1617)
        assert status == 200 and kind == "image/png"

        # ---- 3 表达式：试算出真图 -> 发布成服务（同一个 context 接着点）
        page.get_by_role("button", name="表达式").first.click()
        page.locator(".mgis-dock-input.is-mono").fill("b1*2")
        page.get_by_role("button", name="试算").click()
        page.wait_for_selector(".mgis-dock-shot", timeout=90_000)
        shot = page.locator(".mgis-dock-shot")
        shot.wait_for(state="visible")
        page.wait_for_function(
            "() => document.querySelector('.mgis-dock-shot')?.naturalWidth > 0", timeout=30_000)
        assert "p2/p98" in page.locator(".mgis-dock-meta").inner_text()

        page.get_by_role("button", name="发布为服务").click()
        page.wait_for_selector(".mgis-layer-row:has-text('表达式')", timeout=30_000)
        # 服务名带"表达式"前缀，但不认死拼法：按公式反查，发布这一环才算验到
        published = next((item for item in api.services()
                          if (item.get("render") or {}).get("expression") == "b1*2"), None)
        assert published is not None, "发布后服务清单里要有这条公式"
        assert "表达式" in published["name"]

        assert page_errors == []
    finally:
        api.call("/api/catalog/unmount", "POST", {"path": str(ops_dir)})
