from fastapi import FastAPI
from starlette.middleware.cors import CORSMiddleware
from titiler.core.factory import TilerFactory

from minigis.services.titiler_algo import ALGORITHMS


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
# 注意 titiler 2.x 没有 supported_algorithm 参数，`?algorithm=` 的可选值就是这份注册表。
cog = TilerFactory(process_dependency=ALGORITHMS.dependency)
app.include_router(cog.router, tags=["COG"])

@app.get("/")
def home():
    return {"msg": "TiTiler dynamic tiler ready"}


@app.get("/healthz")
def healthz():
    return {"ok": True}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)