'''minigis.services：HTTP 服务层。

一个服务一个文件，各自独立进程，互不 import。

  ttserver.py   titiler 动态切片（纯 titiler，不管渲染口径）
  gisserver.py  minigis 的对外服务：渲染参数 + 瓦片代理 + catalog（视图/检查/转化/删除）

两个服务的分工是"谁定口径"：渲染口径只在 core.render，目录口径只在 catalog；
服务层只负责把它翻译成 HTTP。
'''
