"""默认档：没人选的时候给哪一档、这一层能选哪几档。

全是纯规则，一行 I/O 都没有：RenderCapability 说"能选哪几档"，
RenderHelper.recommend 按规则折成 RenderSpec，quick_render 只把
调用方送来的样本（QuickProbe）折成结论——取数那半在 IO 层。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, ClassVar

from minigis.render.errors import GeoError
from minigis.render.spec import (
    BandIndex, ContinuousRender, FilePalette, RampName, RampPaint, RenderBase,
    RenderSpec, RgbRender, Span, Stretch, UniqueRender,
)

# ============================================================ 能力与图例形态

@dataclass(frozen=True, slots=True)
class RenderCapability:
    """这一层能选哪几档、默认哪一档——同一条规则不再前后端各写一半。"""
    bands: int
    has_file_palette: bool
    discrete: tuple[int, ...] | None      # None = 浮点/基数超限，唯一值不可用

    @property
    def modes(self) -> tuple[Mode, ...]:
        if self.bands >= 3:
            base: tuple[Mode, ...] = ("rgb", "continuous", "classes")
            return base + (("unique",) if self.discrete else ())
        return tuple(m for m in ("unique", "continuous", "classes")
                     if m != "unique" or self.discrete)

    @property
    def default(self) -> Mode:
        if self.bands < 3 and (self.has_file_palette or (self.discrete and len(self.discrete) > 1)):
            return "unique"
        return "rgb" if self.bands >= 3 else "continuous"


# ============================================================ 样本（IO 层给的一手材料）

@dataclass(frozen=True, slots=True)
class QuickProbe:
    '''默认档要读的那点东西，由 IO 层取好送进来。

    rows 是**已剔掉 nodata 的**逐波段样本（最粗 ovr 上的降采样行），
    口径是"能代表这幅图的值"，不是像素。空行表示该波段整行无效。
    '''
    bands: int                                  # 文件真实波段数（1/3/4…）
    rows: tuple[Any, ...]                       # 逐波段有效值数组（numpy 或等价序列）
    palette: bool = False                       # 文件自带色表


# ============================================================ 快速渲染（用户什么都不填）

class RenderHelper:
    '''默认档：用户什么都不填时走这条。阈值与配色全挂在类属性上，改默认档只改这里。

    职责就两段，彼此不依赖：
      recommend()    纯决策：波段数 / 离散程度 / 有没有自带色表 -> 一份 RenderSpec
      quick_render() 把这个判断用到 IO 层送来的 QuickProbe 上（p2/p98 + 离散值个数）

    和 RenderCapability 的分工：Capability 说"这份数据能选哪几档"，
    RenderHelper 说"没人选的时候默认给哪一档"。
    '''

    MAX_UNIQUE: ClassVar[int] = 32                          # 离散值 <= 它就推唯一值
    RGB_BANDS: ClassVar[tuple[BandIndex, ...]] = (1, 2, 3)  # BGR 顺序 / 4 波段得调用方覆盖
    RAMP: ClassVar[RampName] = 'gray'
    CATEGORICAL: ClassVar[RampName] = 'tab20'
    PCT: ClassVar[tuple[float, float]] = (2, 98)

    @classmethod
    def recommend(cls, *, bands: int, discrete: int | None = None,
                  spans: tuple[Span, ...] = (),
                  has_file_palette: bool = False) -> RenderSpec:
        '''把"几波段 / 离散值几个 / p2p98 拉伸 / 有没有自带色表"折成默认可用的
        RenderSpec。不读文件、不碰 numpy——规则全在这里。

        · 3 波段及以上 -> RGB 合成（取 RGB_BANDS）
        · 单波段 + 文件自带色表 -> 唯一值（一条色表参数都不传）
        · 单波段 + 离散值 <= MAX_UNIQUE -> 唯一值（按 CATEGORICAL 分色）
        · 其余 -> 连续值（RAMP + p2p98）
        · **不推分级**：断点怎么选涉及业务口径，属高级操作，留给用户显式选。
        '''
        if bands >= 3:
            stretch = Stretch(spans) if len(spans) in (0, 1, 3) else Stretch()
            return RgbRender(base=RenderBase(bands=cls.RGB_BANDS, stretch=stretch))

        single = RenderBase(bands=(BandIndex(1),))
        if has_file_palette:
            return UniqueRender(base=single, paint=FilePalette())
        if discrete is not None and discrete <= cls.MAX_UNIQUE:
            return UniqueRender(base=single, paint=RampPaint(name=cls.CATEGORICAL))
        return ContinuousRender(base=RenderBase(bands=(BandIndex(1),),
                                                stretch=Stretch(spans[:1])),
                                ramp=cls.RAMP)

    @classmethod
    def quick_render(cls, probe: QuickProbe,
                     *, pct: tuple[float, float] | None = None) -> RenderSpec:
        '''把一份样本折成能立刻出图的 RenderSpec。

        只取两件事——拉伸范围、离散程度——样本由调用方从**最粗的概览层**上取
        （`rasterslv.sample` 的 decimated read），规则交给 recommend。
        实测（159M 像元、ovr 到 32）：只读 ~40 万像元，端到端 0.1s 量级；
        同一个文件让 GDAL 现算全图直方图要 0.71s 且吃满整幅。

        没有概览层的文件仍能跑，只是 GDAL 得扫基态才能降采样——那时它就不是
        "快速"档了，先 gdaladdo 更划算。

        两波段图按 1 号波段给单波段默认（渲染档位只有 1 或 3，凑不出合成立）。'''
        import numpy as np                        # 局部导入：契约层不背 numpy 依赖

        low_pct, high_pct = cls.PCT if pct is None else pct
        spans: list[Span] = []
        discrete: int | None = None
        for index, values in enumerate(probe.rows):
            values = np.asarray(values)
            if not values.size:
                continue
            low, high = (float(v) for v in np.percentile(values, (low_pct, high_pct)))
            spans.append((low, high))
            if index == 0 and np.issubdtype(values.dtype, np.integer):
                discrete = int(np.unique(values).size)
        if any(low >= high for low, high in spans):
            spans = []                        # 任一常量波段：整份拉伸都不给，走快照

        return cls.recommend(bands=probe.bands, discrete=discrete,
                             spans=tuple(spans), has_file_palette=probe.palette)




__all__ = [
    'QuickProbe',
    'RenderCapability',
    'RenderHelper',
]
