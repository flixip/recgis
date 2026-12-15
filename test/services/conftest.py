'''服务 / 地图 / 分享三张表都是模块级单例，这里统一换成 tmp 里的。

以前只有地图和分享在用例里换掉，服务注册表漏了——于是每跑一次测试，真仓库的
`.minigis/services.json` 里就多几条 `a` / `b v7`（`root` 夹具造的就是这两个文件名）。
跑十几轮就是六七十条，把面板淹掉：2026-12-14 一次清掉了 69 条 pytest 残留。
所以不靠各个用例自觉，凡是通过 TestClient 打接口的都从这里兜住。
'''
from __future__ import annotations

import pytest

import minigis.services.gisserver as server
from minigis.catalog import MapStore, ServiceStore, ShareStore


@pytest.fixture(autouse=True)
def isolated_stores(tmp_path):
    """`_state/` 与数据目录分开：catalog 扫的是数据目录，别把 JSON 扫进去。

    catalog 的根也一起兜住：进程启动时默认把 `.minigis/workspace` 挂上去了，
    留着它，凡是数 counts / 数 roots 的断言都会被"用户本机那几个文件"影响。
    """
    state = tmp_path / "_state"
    services, maps, shares = server.SERVICES, server.MAPS, server.SHARES
    roots = tuple(server.CATALOG.roots)
    server.SERVICES = ServiceStore(state / "services.json")
    server.MAPS = MapStore(state / "maps.json")
    server.SHARES = ShareStore(state / "shares.json")
    for root in roots:
        server.CATALOG.unmount(root)
    try:
        yield server.SERVICES
    finally:
        server.SERVICES, server.MAPS, server.SHARES = services, maps, shares
        for root in server.CATALOG.roots:
            server.CATALOG.unmount(root)
        for root in roots:
            server.CATALOG.mount(root)