"""服务的运行时存储：Catalog / 服务 / 地图 / 分享。

单独放一份是为了让各个路由模块都读同一组实例；`gisserver` 模块通过属性代理
把 `server.MAPS = ...` 这类老写法转发到这里，测试与脚本不用改。
"""
from __future__ import annotations

from minigis.catalog import Catalog, MapStore, ServiceStore, ShareStore

CATALOG = Catalog()
# 服务注册表：真源之外的另一个真源（服务定义要活过刷新），落 .minigis/services.json
SERVICES = ServiceStore()
# 地图（视图）与分享：只存服务 id，分享 token 的作用域是"一组引用"
MAPS = MapStore()
SHARES = ShareStore()