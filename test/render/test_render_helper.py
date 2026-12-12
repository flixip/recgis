r'''RenderHelper（默认档）边界：推荐决策 + 在夹具造的小栅格上跑 quick_render。

数据全部由 conftest 的 make_tif 现造，单文件都在 1MB 以内；真 Sentinel 只在
需要端到端切片时才从 F:\gisdata 裁，且落在 test/ 下、<10MB。
'''
from __future__ import annotations

import pytest

from minigis import render as R
from minigis.core import primitives, rasterslv
from minigis.core.rasterslv import detect, sample


def probe(path) -> R.QuickProbe:
    '''测试自己充当 IO 层：detect + 最粗 ovr 取样，掩掉 nodata 后交给默认档。'''
    meta = rasterslv.detect(path)
    take = min(meta.bands_count, 3)
    arr, _factor = rasterslv.sample(path, bidx=tuple(range(1, take + 1)))
    rows = tuple(row[primitives.nodata_mask(row, meta.nodata)] for row in arr)
    return R.QuickProbe(bands=meta.bands_count, rows=rows, palette=bool(meta.palette))


def quick(path, **kwargs) -> R.RenderSpec:
    return R.RenderHelper.quick_render(probe(path), **kwargs)


class TestRecommend:
    def test_three_bands_go_rgb(self):
        spec = R.RenderHelper.recommend(bands=3)
        assert isinstance(spec, R.RgbRender)
        assert spec.base.bands == R.RenderHelper.RGB_BANDS

    def test_file_palette_wins_over_discrete(self):
        spec = R.RenderHelper.recommend(bands=1, has_file_palette=True, discrete=4)
        assert isinstance(spec, R.UniqueRender)
        assert isinstance(spec.paint, R.FilePalette)

    @pytest.mark.parametrize("discrete,unique", [(1, True), (32, True), (33, False), (256, False)])
    def test_discrete_threshold_boundary(self, discrete, unique):
        spec = R.RenderHelper.recommend(bands=1, discrete=discrete)
        assert isinstance(spec, R.UniqueRender) is unique

    def test_float_is_never_unique(self):
        assert isinstance(R.RenderHelper.recommend(bands=1, discrete=None), R.ContinuousRender)

    def test_never_recommends_classes(self):
        for kwargs in (dict(bands=3), dict(bands=1, discrete=2), dict(bands=1)):
            assert not isinstance(R.RenderHelper.recommend(**kwargs), R.ClassesRender)

    def test_rgb_drops_two_spans(self):
        spec = R.RenderHelper.recommend(bands=3, spans=((0, 1), (2, 3)))
        assert spec.base.stretch.spans == ()

    def test_rgb_keeps_three_spans(self):
        spans = ((0, 1), (2, 3), (4, 5))
        assert R.RenderHelper.recommend(bands=3, spans=spans).base.stretch.spans == spans

    def test_knobs_live_on_the_class(self):
        assert R.RenderHelper.PCT == (2, 98)
        assert R.RenderHelper.RAMP == 'gray'
        assert R.RenderHelper.CATEGORICAL == 'tab20'
        assert R.RenderHelper.RGB_BANDS == (1, 2, 3)


class TestQuickRender:
    def test_discrete_file_goes_unique(self, discrete):
        spec = quick(discrete)
        assert isinstance(spec, R.UniqueRender)
        assert spec.entries == () and isinstance(spec.paint, R.RampPaint)
        assert spec.base.stretch.spans == ()          # 唯一值永不带拉伸

    def test_paletted_file_keeps_file_palette(self, paletted):
        assert isinstance(quick(paletted).paint, R.FilePalette)

    def test_float_file_gets_p2p98(self, floats):
        spec = quick(floats)
        assert isinstance(spec, R.ContinuousRender)
        assert len(spec.base.stretch.spans) == 1
        low, high = spec.base.stretch.spans[0]
        assert high > low

    def test_constant_file_gets_no_stretch(self, constant):
        spec = quick(constant)
        assert isinstance(spec, R.ContinuousRender)
        assert spec.base.stretch.spans == ()

    def test_three_band_file_gets_three_spans(self, rgb3):
        spec = quick(rgb3)
        assert isinstance(spec, R.RgbRender)
        assert len(spec.base.stretch.spans) == 3

    def test_two_band_falls_back_to_band_one(self, two_band):
        assert quick(two_band).base.bands == (1,)

    def test_pct_override_widens_the_span(self, floats):
        default = quick(floats).base.stretch.spans[0]
        wider = quick(floats, pct=(1, 99)).base.stretch.spans[0]
        assert wider[0] <= default[0] and wider[1] >= default[1]

    def test_coarsest_overview_is_used(self, with_ovr):
        assert list(detect(with_ovr).ovrs) == [2, 4]
        _arr, factor = sample(with_ovr)
        assert factor == 4                             # quick 的最粗一层
        assert isinstance(quick(with_ovr), R.UniqueRender)

    def test_too_many_levels_go_continuous(self, levels):
        spec = quick(levels)
        assert isinstance(spec, R.ContinuousRender)
        assert spec.ramp == R.RenderHelper.RAMP
