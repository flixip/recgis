# -*- mode: python ; coding: utf-8 -*-
"""把 minigis 后端冻结成 onedir 目录，供 Tauri 安装包作为资源携带。

产出：desktop/src-tauri/resources/backend/{minigis-backend.exe, _internal/...}
"""
import sys
from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files

ROOT = Path(SPECPATH).resolve().parent
PREFIX = Path(sys.prefix)

# 运行期数据文件：rio-tiler 色表、titiler 模板、GDAL/PROJ 数据。
# 不调用 collect_all：它会扫描整个环境的发行版元数据，在 conda 环境里非常慢。
datas = [(str(ROOT / "minigis" / "webui" / "dist"), "webui/dist")]
for package in ("rio_tiler", "titiler", "morecantile", "pyogrio"):
    datas += collect_data_files(package, include_py_files=False)

for source, target in ((PREFIX / "Library" / "share" / "gdal", "gdal_data"),
                       (PREFIX / "Library" / "share" / "proj", "proj_data")):
    if source.is_dir():
        datas.append((str(source), target))

binaries = []
bin_dir = PREFIX / "Library" / "bin"
for name in ("gdal_translate.exe", "gdaladdo.exe", "gdalwarp.exe",
             "gdalbuildvrt.exe", "gdal_edit.exe", "gdalinfo.exe"):
    source = bin_dir / name
    if source.is_file():
        binaries.append((str(source), "bin"))

# conda 的参考 BLAS（libblas.dll）由 MinGW 编出来，运行时还要 libgfortran-3
# 及它的一串依赖；PyInstaller 不会顺着 Library/bin 找到 mingw-w64/bin，要手动带。
mingw_dir = PREFIX / "Library" / "mingw-w64" / "bin"
for name in ("libgfortran-3.dll", "libquadmath-0.dll",
             "libgcc_s_seh-1.dll", "libwinpthread-1.dll"):
    source = mingw_dir / name
    if source.is_file():
        binaries.append((str(source), "."))

hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops.auto",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan.on",
    "minigis.services.gisserver",
    "minigis.services.ttserver",
    "titiler.core.algorithm",
    "titiler.core.algorithm.algorithms",
    "titiler.core.factory",
    "titiler.core.dependencies",
    "titiler.core.utils",
    "rio_tiler.io.rasterio",
    "rio_tiler.mosaic",
    "rasterio.sample",
    "rasterio.warp",
    "pyogrio._err",
    "pyogrio._geometry",
    "pyogrio._io",
    "pyogrio._ogr",
    "pyogrio._vsi",
    "pyogrio.raw",
    "pyogrio.geopandas",
    "geopandas",
    "pandas",
    "openpyxl",
    "shapely",
    "pyproj",
    "numexpr",
    "affine",
    "tqdm",
    # GEE 可选能力（earthengine-api / geedim 延迟导入）：打包时一并带上，
    # 并通过 hiddenimports 确保函数内延迟导入也被收集。
    "ee",
    "ee.data",
    "ee.image",
    "ee.imagecollection",
    "ee.geometry",
    "ee.featurecollection",
    "geedim",
    "geedim.utils",
    "geedim.image",
    "geedim.download",
    "aiohttp",
    "fsspec",
    "fsspec.core",
    "fsspec.implementations.local",
    "tabulate",
    "google.auth.transport.requests",
    "googleapiclient.discovery",
]

a = Analysis(
    [str(ROOT / "packaging" / "desktop_backend.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    # 后端运行期不用的重型可选依赖：不排除的话 PyInstaller 会把 torch/scipy/
    # sklearn/matplotlib 整棵依赖树都卷进来，安装包白白膨胀几百 MB。
    excludes=["pytest", "tkinter", "matplotlib", "IPython", "jupyter",
              "PySide6", "PyQt6", "PyQt5", "torch", "torchvision", "scipy",
              "sklearn", "scikit-learn", "numba", "llvmlite",
              "grpc", "xarray", "zarr", "dask", "distributed", "fiona",
              "sympy", "networkx", "tensorflow", "skimage", "cv2", "ray",
              "mapclassify",
              # FastAPI 0.162 顶层 import 了 opentelemetry API，必须保留；
              # SDK/exporter 只在自动配置遥测时才用，本机环境的 SDK 本身也坏了，排除掉。
              "opentelemetry.sdk", "opentelemetry.exporter", "grpc",
              # 扫描字节码时被顺带发现的可选子系统，后端完全用不到；
              # 其中 conda 的 zmq 会让 PyInstaller 的隔离分析子进程直接崩掉。
              "zmq", "bcrypt", "psutil", "pygments",
              "bokeh", "altair", "holoviews", "datashader", "selenium",
              "playwright", "boto3", "botocore", "s3fs",
              # pandas 的可选加速/IO 后端：不排除会卷进 pyarrow、sqlalchemy、
              # folium、psycopg2、lxml 等整棵依赖树，安装包白胖几十上百 MB。
              "pyarrow", "lxml", "sqlalchemy", "psycopg2",
              "folium", "branca", "xyzservices", "tables", "bs4"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="minigis-backend",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="backend",
)