"""minigis HTTP 服务（catalog / 服务 / 地图 / 分享 / 渲染代理 / 工具）。

对外是 FastAPI `app`；路由按域拆在 `minigis.services.api` 下：
  catalog_api.py  catalog 与服务的发布/修改/删除、镶嵌
  maps_api.py     地图与分享：文档 CRUD、只读投影、快照
  tiles_api.py    瓦片、要素、服务 spec 与预览
  render_api.py   渲染参数、图例、分级、色带、表达式、范围
  tools_api.py    注册算子的统一工具层（cog/mosaic/expression/terrain）
  data_api.py     栅格/矢量/表的属性与图表出数
  pages.py        静态页与健康检查
"""