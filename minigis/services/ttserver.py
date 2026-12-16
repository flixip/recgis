from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import Response
from rio_tiler.colormap import cmap as default_cmap
from starlette.middleware.cors import CORSMiddleware
from titiler.core.dependencies import (
    BidxExprParams, DatasetParams, ImageRenderingParams, create_colormap_dependency,
)
from titiler.core.factory import TilerFactory
from titiler.core.resources.enums import ImageType
from titiler.core.utils import render_image

from minigis.render import mosaic as mosaic_source
from minigis.render.titiler import ALGORITHMS


app = FastAPI(title="My Dynamic COG Tiler")

# 跨域，前端地图（Cesium/OpenLayers）访问要用
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 工厂自动生成全套瓦片接口：tile、statistics、info、WMTS、TileJSON
# process_dependency 换成自己的算法注册表：多一个 maskcond（渲染层用它挖 nodata）。
# `?expression=`（band math）是 titiler 2.x 的 layer_dependency=BidxExprParams 自带的，
# 不用另注册——渲染层只负责把 expression 与 bidx 互斥地拼进查询串。
# 注意 titiler 2.x 没有 supported_algorithm 参数，`?algorithm=` 的可选值就是这份注册表。
cog = TilerFactory(process_dependency=ALGORITHMS.dependency)
app.include_router(cog.router, tags=["COG"])

# ---------------------------------------------------------------- 镶嵌（.mosjson）
#
# 一块瓦片由几个 COG 拼出来：索引只在文件里，读取时才按 quadkey 打开相交的那几块
# （见 minigis/render/mosaic.py）。参数用的就是上面 COG 那一套 dependency
# ——bidx / expression / rescale / colormap_name / nodata 名字一致，
# render 层的 to_titiler 不需要为镶嵌写第二份拼串逻辑。
CMAP = create_colormap_dependency(default_cmap)


def _blank_png() -> bytes:
    from io import BytesIO

    from PIL import Image

    buf = BytesIO()
    Image.new("RGBA", (256, 256), (0, 0, 0, 0)).save(buf, format="PNG")
    return buf.getvalue()


_BLANK_PNG = _blank_png()


@app.get("/mosaic/tiles/{tileMatrixSetId}/{z}/{x}/{y}.png")
def mosaic_tile(
    z: int,
    x: int,
    y: int,
    url: str,
    layer_params: BidxExprParams = Depends(BidxExprParams),
    dataset_params: DatasetParams = Depends(DatasetParams),
    render_params: ImageRenderingParams = Depends(ImageRenderingParams),
    colormap=Depends(CMAP),
    post_process=Depends(ALGORITHMS.dependency),
):
    """从镶嵌描述里拼一块瓦片：只读相交的源，重叠区后来的压住先来的。"""
    from rio_tiler.errors import EmptyMosaicError, TileOutsideBounds

    doc = mosaic_source.load(url)
    try:
        image = mosaic_source.read(doc, x=x, y=y, z=z, tilesize=256,
                                   **layer_params.as_dict(), **dataset_params.as_dict())
    except TileOutsideBounds:
        # 这一格没有源覆盖不是错误：地图会把边界外的空瓦片当"没东西"跳过。
        # 不给它翻成 404 的话 FastAPI 只能回 500，前端日志里全是假故障。
        raise HTTPException(status_code=404, detail="这格没有源覆盖") from None
    except EmptyMosaicError:
        # 极低缩放（如 z0）一整块源不足一个输出像素时，可能落不进像元中心：
        # 返回透明瓦片，让地图继续加载别的级，别把"小到看不见"翻成 500。
        return Response(content=_BLANK_PNG, media_type="image/png")
    if post_process:
        image = post_process(image)
    content, media_type = render_image(
        image, output_format=ImageType.png, colormap=colormap,
        **render_params.as_dict(),
    )
    return Response(content, media_type=media_type)

@app.get("/")
def home():
    return {"msg": "TiTiler dynamic tiler ready"}


@app.get("/healthz")
def healthz():
    return {"ok": True}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)