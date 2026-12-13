"""工具面板的剧本：校验 -> 转 COG -> 发布 -> 镶嵌入图 -> 表达式发布 -> 服务列表。

为什么是一条：后一步吃前一步的产物（镶嵌要 COG、入图要镶嵌服务、表达式发布要
一份真栅格）。拆开就得各自造数据，还测不到"产物真能用"。

校验也在这一条里顺路断言——"填错了立刻红字、按钮变灰"本来就是点面板时看到的
东西，不该为了它另开一个浏览器。三个工具各给一次"故意填错再改回来"：
  · 转 COG：输出名撞上已有文件 -> 红字 + 按钮禁用
  · 镶嵌：清单里混进非 COG -> 红字 + 按钮禁用，移出去恢复
  · 表达式：单波段之外的越界引用 -> 红字（用 3 波段影像写 b4）

数据现造（两块 3 波段 COG + 一块普通 tif，各几十 KB），不往 test_data 里塞产物。
"""
from __future__ import annotations

import re
import shutil
import tempfile
from pathlib import Path

import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin

from minigis.catalog.cog import convert

from ui_api import Api


def _write(path: Path, bands: int, left: float, base: int) -> None:
    """一块 256×256 的 uint8 影像：波段之间差 17，方便看出"读的是哪个波段"。"""
    profile = {
        "driver": "GTiff", "width": 256, "height": 256, "count": bands,
        "dtype": "uint8", "crs": "EPSG:32650",
        "transform": from_origin(left, 3_500_000, 10, 10),
        "tiled": True, "blockxsize": 256, "blockysize": 256,
    }
    if bands > 1:
        profile["interleave"] = "pixel"
    data = np.stack([np.full((256, 256), base + index * 17, dtype="uint8")
                     for index in range(bands)])
    with rasterio.open(path, "w", **profile) as dst:
        dst.write(data)


def _tile_of(path: Path, zoom: int = 12) -> dict[str, int]:
    """这份数据中心点落在 WebMercator 的哪一张瓦片上。"""
    import morecantile
    from rasterio.crs import CRS
    from rasterio.warp import transform_bounds

    with rasterio.open(path) as src:
        west, south, east, north = transform_bounds(src.crs, CRS.from_epsg(4326), *src.bounds)
    tile = morecantile.tms.get("WebMercatorQuad").tile(
        (west + east) / 2, (south + north) / 2, zoom)
    return {"z": tile.z, "x": tile.x, "y": tile.y}


@pytest.fixture(scope="module")
def ops_dir() -> Path:
    """两块相邻的 3 波段 COG（拼镶嵌）+ 一块普通 tif（转 COG 用），同一目录。"""
    root = Path(tempfile.mkdtemp(prefix="mgis-e2e-tools-"))
    try:
        _write(root / "part0.tif", 3, 500_000, 10)
        _write(root / "part1.tif", 3, 502_560, 70)
        _write(root / "plain.tif", 3, 505_120, 130)
        convert(root / "part0.tif", mode="cog")
        convert(root / "part1.tif", mode="cog")
        yield root
    finally:
        shutil.rmtree(root, ignore_errors=True)


@pytest.mark.e2e
def test_tools_chain(page, api: Api, ops_dir: Path, page_errors: list[str]) -> None:
    api.mount(ops_dir)
    page.reload(wait_until="networkidle")
    page.wait_for_selector(".mgis-tree .mgis-row--file")
    try:
        # 目录里每个文件行都有自己的垃圾桶：删真源不再挤在属性浮层的底栏
        assert page.locator("[aria-label='删除：plain.tif']").count() == 1

        # ---- 1 转 COG：先从文件树里挑源（自绘选择器），再校验，再真跑
        page.locator(".mgis-dock-btn", has_text="转 COG").click()
        page.get_by_label("选择：源栅格").click()
        pop = page.locator(".mgis-path-pop")
        pop.wait_for(timeout=15_000)
        assert pop.locator(".mgis-path-row", has_text="此电脑").count() == 1
        assert pop.get_by_text("文件夹连接").count() == 1
        pop.locator(".mgis-path-row.is-sub", has_text=ops_dir.name).click()
        pop.locator(".mgis-path-row", has_text="plain.tif").first.click()
        page.wait_for_timeout(300)
        assert page.get_by_label("源栅格", exact=True).input_value().endswith("plain.tif")
        assert pop.count() == 0, "选中一个文件就该把弹层收掉"

        page.wait_for_timeout(900)
        assert page.locator(".mgis-tool-line.is-error").count() == 0

        page.get_by_label("文件名").fill("plain.tif")
        page.wait_for_selector(".mgis-tool-line.is-error", timeout=15_000)
        assert page.get_by_role("button", name="转成 COG").is_disabled(), "撞车就不该能点"
        page.get_by_label("文件名").fill("")
        page.wait_for_selector(".mgis-tool-line.is-error", state="detached", timeout=15_000)

        page.get_by_role("button", name="转成 COG").click()
        page.wait_for_selector(".mgis-tool-result", timeout=120_000)
        done = page.locator(".mgis-tool-result").inner_text()
        assert "plain_cog.tif" in done and "已生成" in done

        # 产物落到源旁边：目录树里要能看见（发布前先刷新过目录）
        page.wait_for_selector(".mgis-tree .mgis-row--file:has-text('plain_cog.tif')",
                               timeout=30_000)

        # 发布服务不要求文件夹连接：这里只给路径
        page.get_by_role("button", name="发布为服务").click()
        page.wait_for_selector(".mgis-tool-result:has-text('已发布')", timeout=30_000)
        assert api.service_named("plain_cog.tif") is not None

        # ---- 2 镶嵌：清单就是参数；混进非 COG 当场红，移出去恢复
        page.locator(".mgis-dock-btn", has_text="镶嵌").click()
        picker = page.get_by_label("候选源", exact=True)
        for name in ("part0_cog.tif", "part1_cog.tif"):
            picker.fill(str(ops_dir / name))
            page.get_by_role("button", name="加入", exact=True).click()
        page.wait_for_timeout(900)
        assert page.locator(".mgis-tool-item").count() == 2

        picker.fill(str(ops_dir / "plain.tif"))          # 还不是 COG
        page.get_by_role("button", name="加入", exact=True).click()
        page.wait_for_selector(".mgis-tool-line.is-error", timeout=15_000)
        assert "还不是 COG" in page.locator(".mgis-tool-line.is-error").first.inner_text()
        assert page.get_by_role("button", name="拼成虚拟栅格（3）").is_disabled()
        page.get_by_role("button", name="移出 plain.tif").click()
        page.wait_for_selector(".mgis-tool-line.is-error", state="detached", timeout=15_000)

        page.get_by_role("button", name="拼成虚拟栅格（2）").click()
        page.wait_for_selector(".mgis-tool-result", timeout=120_000)
        result = page.locator(".mgis-tool-result").inner_text()
        assert "2 块" in result and "索引" in result

        page.get_by_role("button", name="发布并加入地图").click()
        page.wait_for_selector(f".mgis-layer-row:has-text('{ops_dir.name}')", timeout=30_000)
        mosaic = api.service_named(ops_dir.name)
        assert mosaic is not None and mosaic["kind"] == "mosaic"
        # 瓦片坐标按数据自己的位置算：假数据在 UTM 50N 的中央经线上，
        # 写死 test_data 那组（113.8E）只会取到一片没有数据的瓦片
        status, kind = api.tile_status(mosaic["id"], **_tile_of(ops_dir / "part1_cog.tif"))
        assert status == 200 and kind == "image/png"

        # ---- 3 表达式：越界先红、除零给黄，发布即进服务列表并上图
        page.locator(".mgis-dock-btn", has_text="表达式").click()
        page.get_by_label("表达式数据", exact=True).fill(str(ops_dir / "part0_cog.tif"))
        formula = page.locator(".mgis-tool-input.is-mono")
        formula.fill("(b4-b3)/(b4+b3)")
        # 等"波段越界"这一条，别拿 first() 去撞刚填完时空表单留下的其它红字
        page.wait_for_selector(".mgis-tool-line.is-error:has-text('个波段')", timeout=15_000)
        assert "b4" in page.locator(".mgis-tool-line.is-error:has-text('个波段')").first.inner_text()
        assert page.get_by_role("button", name="发布", exact=True).is_disabled()

        formula.fill("(b2-b1)/(b2+b1)")
        page.wait_for_selector(".mgis-tool-line.is-warning:has-text('分母为 0')", timeout=15_000)

        # 服务名可自己给（不给就用「表达式 <文件名>」）
        page.get_by_label("服务名", exact=True).fill("假彩色")

        page.get_by_role("button", name="发布", exact=True).click()
        page.wait_for_selector(".mgis-layer-row:has-text('假彩色')", timeout=120_000)
        result = page.locator(".mgis-tool-result").inner_text()
        assert "p2/p98" in result and "已加入地图" in result
        assert page.locator(".mgis-tool-shot").count() == 0, "不再先出一张试算小图"

        published = next((item for item in api.services()
                          if item.get("name") == "假彩色"), None)
        assert published is not None, "起的服务名要原样落到后端"
        assert published["render"]["expression"] == "(b2-b1)/(b2+b1)"

        # 发布完就该躺在侧栏「服务」里，不用刷新页面
        page.get_by_role("tab", name=re.compile("服务")).click()
        page.wait_for_selector(".mgis-row--svc:has-text('假彩色')", timeout=15_000)

        # ---- 4 再发一次：同名不覆盖，后端给它挂 v1，两条都在
        page.get_by_role("button", name="发布", exact=True).click()
        page.wait_for_selector(".mgis-row--svc:has-text('假彩色 v1')", timeout=120_000)
        names = [item["name"] for item in api.services()]
        assert "假彩色" in names and "假彩色 v1" in names, names

        assert page_errors == []
    finally:
        api.call("/api/catalog/unmount", "POST", {"path": str(ops_dir)})
