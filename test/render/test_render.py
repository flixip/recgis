'''render.py 的边界契约：越界一律 GeoError，不静默截断、不静默降级。

只测判据与三种投影的形状，不碰文件、不需要测试数据（夹具与 quick_render 的
端到端在 test_render_helper.py）。
'''
from __future__ import annotations

import json

import pytest

from minigis import render as R


# ------------------------------------------------------------------ 入口

class TestEntry:
    @pytest.mark.parametrize("raw", [None, {}, [], "mode=unique", 0])
    def test_non_dict_rejected(self, raw):
        with pytest.raises(R.GeoError, match="JSON 对象"):
            R.parse_render(raw)

    def test_missing_bands_defaults_to_one(self):
        assert R.parse_render({"mode": "continuous"}).base.bands == (1,)

    def test_unknown_keys_are_shape_dependent(self):
        # config 是我们自己人写的：宽容丢弃
        spec = R.parse_render({"mode": "continuous", "bidx": [1], "breaks": [1, 2]})
        assert isinstance(spec, R.ContinuousRender)

        # 只认认不出的键：query 直接拒
        with pytest.raises(R.GeoError, match="不认识的渲染字段"):
            R.parse_render({"mode": "continuous", "foo": 1}, shape="query")

        # 认得出但这一档不收的键：config 丢弃，query 拒
        with pytest.raises(R.GeoError, match="continuous 不接受"):
            R.parse_render({"mode": "continuous", "bidx": [1], "breaks": [1, 2]},
                           shape="query")
        with pytest.raises(R.GeoError, match="continuous 不接受"):
            R.parse_render({"mode": "continuous", "bidx": [1], "breaks": [1, 2]},
                           strict=True)

    def test_rgb_rejects_colormap(self):
        with pytest.raises(R.GeoError, match="rgb 不接受"):
            R.parse_render({"mode": "rgb", "bidx": [1, 2, 3], "colormap": "gray"},
                           strict=True)


# ------------------------------------------------------------------ 波段

class TestBands:
    @pytest.mark.parametrize("bands", [(), (1, 2), (0,), (-1,), (1, 2, 3, 4)])
    def test_only_one_or_three(self, bands):
        with pytest.raises(R.GeoError):
            R.RenderBase(bands=bands)

    def test_rgb_needs_exactly_three(self):
        with pytest.raises(R.GeoError, match="需要 3 个波段"):
            R.RgbRender(base=R.RenderBase(bands=(1,)))
        assert R.RgbRender(base=R.RenderBase(bands=(4, 3, 2))).base.bands == (4, 3, 2)

    def test_single_needs_exactly_one(self):
        with pytest.raises(R.GeoError, match="需要 1 个波段"):
            R.ContinuousRender(base=R.RenderBase(bands=(1, 2, 3)), ramp="gray")

    def test_bidx_zero_rejected(self):
        with pytest.raises(R.GeoError, match="1 起"):
            R.parse_render({"mode": "continuous", "bidx": [0]})

    def test_bidx_string_form(self):
        assert R.parse_render({"mode": "rgb", "bidx": "4,3,2"}).base.bands == (4, 3, 2)


# ------------------------------------------------------------------ 拉伸

class TestStretch:
    def test_config_uses_colon(self):
        assert R.parse_render({"mode": "continuous", "rescale": "1:10"}).base.stretch.spans == ((1.0, 10.0),)

    def test_comma_is_query_form_not_config(self):
        with pytest.raises(R.GeoError, match="rescale"):
            R.parse_render({"mode": "continuous", "rescale": "1,10"})

    @pytest.mark.parametrize("text", ["10:1", "5:5"])
    def test_high_must_exceed_low(self, text):
        with pytest.raises(R.GeoError, match="high > low"):
            R.parse_render({"mode": "continuous", "rescale": text})

    @pytest.mark.parametrize("text", ["abc:10", "0:xyz", "1:2,foo:3"])
    def test_non_numeric_rescale_is_geo_error(self, text):
        """调用方写错数字必须收到 422，不能漏成 ValueError（HTTP 层的 500）。"""
        with pytest.raises(R.GeoError, match="不是数字"):
            R.parse_render({"mode": "continuous", "rescale": text})

    def test_span_count_must_match_bands(self):
        spec = R.parse_render({"mode": "rgb", "bidx": [1, 2, 3], "rescale": "0:1,0:2"})
        with pytest.raises(R.GeoError, match="不匹配"):
            spec.to_titiler(source="/x.tif")

    def test_one_span_is_reused_for_all_bands(self):
        spec = R.parse_render({"mode": "rgb", "bidx": [1, 2, 3], "rescale": "0:1"})
        params = spec.to_titiler(source="/x.tif")
        assert [v for k, v in params if k == "rescale"] == ["0,1", "0,1", "0,1"]

    def test_titiler_uses_comma_not_colon(self):
        params = dict(R.parse_render({"mode": "continuous", "rescale": "1:10"})
                      .to_titiler(source="/x.tif"))
        assert params["rescale"] == "1,10"

    def test_snapshot_fallback_when_no_stretch(self):
        row = {"stats": [{"band": 1, "p2": 3.0, "p98": 91.0}]}
        params = dict(R.parse_render({"mode": "continuous"}).to_titiler(source="/x.tif", row=row))
        assert params["rescale"] == "3,91"


# ------------------------------------------------------------------ 连续值

class TestContinuous:
    def test_ticks_must_increase(self):
        with pytest.raises(R.GeoError, match="刻度必须严格递增"):
            R.parse_render({"mode": "continuous", "ticks": [0, 1, 1]})

    def test_ticks_over_limit(self):
        with pytest.raises(R.GeoError, match=f"最多 {R.MAX_TICKS} 个"):
            R.parse_render({"mode": "continuous", "ticks": [float(i) for i in range(R.MAX_TICKS + 1)]})

    def test_ticks_do_not_reach_titiler(self):
        params = dict(R.parse_render({"mode": "continuous", "ticks": [0, 1, 2]})
                      .to_titiler(source="/x.tif"))
        assert "ticks" not in params and "colormap_name" in params


# ------------------------------------------------------------------ 唯一值

class TestUnique:
    def test_stretch_forbidden(self):
        # parse 这一层会把 unique 的 rescale 当"本档不收"丢掉，判据得直接构造才验得到
        with pytest.raises(R.GeoError, match="不允许拉伸"):
            R.UniqueRender(base=R.RenderBase(bands=(1,), stretch=R.Stretch(((0.0, 1.0),))),
                           paint=R.RampPaint(name="tab20"))

    def test_negative_key_rejected(self):
        with pytest.raises(R.GeoError, match="非负整数"):
            R.parse_render({"mode": "unique", "colors": {"-1": "#ffffff"}})

    def test_nothing_to_paint_rejected(self):
        # parse 在没给 colors 时总会兜一个 tab20，所以"两个都没有"只有直接构造才碰得到
        with pytest.raises(R.GeoError, match="两个都没有"):
            R.UniqueRender(base=R.RenderBase(bands=(1,)))

    def test_parse_never_returns_unpainted_unique(self):
        assert isinstance(R.parse_render({"mode": "unique"}).paint, R.RampPaint)

    def test_file_palette_and_entries_exclusive(self):
        with pytest.raises(R.GeoError, match="只能二选一"):
            R.UniqueRender(base=R.RenderBase(bands=(1,)), paint=R.FilePalette(),
                           entries=(R.UniqueEntry(value=1, color="#ffffff"),))

    def test_entries_over_limit(self):
        colors = {str(i): "#ffffff" for i in range(R.MAX_UNIQUE + 1)}
        with pytest.raises(R.GeoError, match=f"最多 {R.MAX_UNIQUE} 个"):
            R.parse_render({"mode": "unique", "colors": colors})

    def test_invalid_colors_fall_back_to_ramp(self):
        spec = R.parse_render({"mode": "unique", "colors": {"水": "#ffffff"}})
        assert spec.entries == () and isinstance(spec.paint, R.RampPaint)

    def test_expression_incompatible(self):
        spec = R.parse_render({"mode": "unique", "colormap": "tab20"})
        with pytest.raises(R.GeoError, match="唯一值从根上不可用"):
            spec.to_titiler(source="/x.tif", expression="b1-b2")

    def test_file_palette_sends_nothing(self):
        spec = R.UniqueRender(base=R.RenderBase(bands=(1,)), paint=R.FilePalette())
        assert spec.to_query() == {"bidx": "1", "mode": "unique"}
        assert "colormap" not in dict(spec.to_titiler(source="/x.tif", row={}))

    def test_file_palette_survives_config_roundtrip(self):
        """FilePalette 一条参数都不传，所以必须有个存档键，否则回读会兜成 tab20。"""
        spec = R.UniqueRender(base=R.RenderBase(bands=(1,)), paint=R.FilePalette())
        config = spec.to_config()
        assert config["use_file_palette"] is True
        back = R.parse_render(config)
        assert isinstance(back.paint, R.FilePalette) and back == spec

    def test_file_palette_is_config_only(self):
        assert "use_file_palette" not in R.QUERY_KEYS
        with pytest.raises(R.GeoError, match="不认识的渲染字段"):
            R.parse_render({"mode": "unique", "use_file_palette": True}, shape="query")

    def test_file_palette_conflicts_with_colors(self):
        for extra in ({"colors": {"1": "#ffffff"}}, {"colormap": "tab20"}):
            with pytest.raises(R.GeoError, match="只能二选一"):
                R.parse_render({"mode": "unique", "use_file_palette": True, **extra})

    def test_entries_beat_paint_in_config(self):
        spec = R.parse_render({"mode": "unique",
                               "colors": {"1": "#e41a1c", "2": "#377eb8"}})
        config = spec.to_config()
        assert "colormap" not in config and config["colors"]["1"] == "#e41a1c"
        assert json.loads(spec.to_query()["colormap"]) == {"1": [228, 26, 28], "2": [55, 126, 184]}


# ------------------------------------------------------------------ 分级

class TestClasses:
    def test_breaks_and_colors_must_be_parallel(self):
        with pytest.raises(R.GeoError, match="颜色数量"):
            R.parse_render({"mode": "classes", "breaks": [0, 1, 2, 3],
                            "colors": ["#000000", "#ffffff"]})

    def test_at_least_two_steps(self):
        with pytest.raises(R.GeoError, match="至少 2 段"):
            R.parse_render({"mode": "classes", "breaks": [0, 1], "colors": ["#000000"]})

    def test_breaks_over_limit(self):
        breaks = [float(i) for i in range(R.MAX_CLASSES + 2)]
        colors = ["#000000"] * (len(breaks) - 1)
        with pytest.raises(R.GeoError, match=f"最多 {R.MAX_CLASSES + 1} 个"):
            R.parse_render({"mode": "classes", "breaks": breaks, "colors": colors})

    def test_span_must_match_ladder(self):
        with pytest.raises(R.GeoError, match="首尾同源"):
            R.parse_render({"mode": "classes", "breaks": [0, 20, 50],
                            "colors": ["#000000", "#ffffff"], "rescale": "0:100"})

    def test_query_carries_no_rescale(self):
        spec = R.parse_render({"mode": "classes", "breaks": [0, 20, 50],
                               "colors": ["#000000", "#ffffff"]})
        assert "rescale" not in spec.to_query()
        assert spec.to_query()["palette"] == "#000000,#ffffff"
        params = dict(spec.to_titiler(source="/x.tif"))
        assert params["rescale"] == "0,50" and len(json.loads(params["colormap"])) == 256


# ------------------------------------------------------------------ 三种投影

class TestProjections:
    @pytest.mark.parametrize("raw", [
        {"mode": "rgb", "bidx": [4, 3, 2], "rescale": "0:3000"},
        {"mode": "continuous", "bidx": [1], "colormap": "viridis", "rescale": "0:1"},
        {"mode": "continuous", "bidx": [1], "colormap": "gray", "ticks": [0, 0.5, 1]},
        {"mode": "unique", "bidx": [1], "colors": {"1": "#e41a1c", "2": "#377eb8"},
         "labels": {"1": "水", "2": "林"}},
        {"mode": "unique", "bidx": [1], "use_file_palette": True},
        {"mode": "unique", "bidx": [1], "colormap": "viridis"},
        {"mode": "classes", "bidx": [1], "breaks": [0, 20, 50, 100],
         "colors": ["#2c7bb6", "#abd9e9", "#fdae61"], "labels": ["低", "中", "高"]},
    ])
    def test_config_roundtrip(self, raw):
        spec = R.parse_render(raw)
        assert R.parse_render(spec.to_config()) == spec

    def test_rgb_query_has_no_mode(self):
        assert "mode" not in R.parse_render({"mode": "rgb", "bidx": [1, 2, 3]}).to_query()

    def test_rgb_sends_no_colormap(self):
        params = dict(R.parse_render({"mode": "rgb", "bidx": [1, 2, 3]}).to_titiler(source="/x.tif"))
        assert "colormap" not in params and "colormap_name" not in params

    def test_nodata_is_forwarded_when_present(self):
        params = dict(R.parse_render({"mode": "continuous"}).to_titiler(source="/x.tif", row={"nodata": 0}))
        assert params["nodata"] == "0"

    def test_nodata_absent_stays_absent(self):
        params = dict(R.parse_render({"mode": "continuous"}).to_titiler(source="/x.tif", row={"nodata": None}))
        assert "nodata" not in params

    def test_key_sets_stay_closed(self):
        assert set(R.RenderInput.__annotations__) == R.CONFIG_KEYS | {"palette"}
        assert set(R.MODE_KEYS) == set(R.MODES)
        assert R.QUERY_KEYS <= set(R.RenderInput.__annotations__)
        assert all(keys <= set(R.RenderInput.__annotations__) for keys in R.MODE_KEYS.values())

    # ---- mask_cond：等值列表式 nodata（比单个 nodata 值宽）
    @pytest.mark.parametrize("raw, want", [("=0", "=0"), ("=1,2,3", "=1,2,3")])
    def test_mask_cond_survives_config_roundtrip(self, raw, want):
        spec = R.parse_render({"mode": "continuous", "bidx": [1], "mask_cond": raw})
        assert spec.base.mask == want
        assert spec.to_config()["mask_cond"] == want
        assert spec.to_query()["mask_cond"] == want
        assert R.parse_render(spec.to_config()) == spec

    def test_mask_cond_canonicalised(self):
        spec = R.parse_render({"mode": "unique", "bidx": [1], "use_file_palette": True,
                               "mask_cond": " = 1, 2 "})
        assert spec.base.mask == "=1,2"

    def test_mask_cond_becomes_algorithm_param(self):
        params = dict(R.parse_render({"mode": "classes", "bidx": [1], "breaks": [0, 1, 2],
                                      "colors": ["#000000", "#ffffff"], "mask_cond": "=0"})
                      .to_titiler(source="/x.tif"))
        assert params["algorithm"] == "bandmath"
        assert json.loads(params["algorithm_params"]) == {"formula": "", "cond": "=0"}

    def test_no_mask_cond_still_carries_algorithm(self):
        """没列 nodata 也带算法：它顺路挖 NaN，不然没声明 nodata 的数据满屏黑边。"""
        params = dict(R.parse_render({"mode": "continuous", "bidx": [1]}).to_titiler(source="/x.tif"))
        assert params["algorithm"] == "bandmath"
        assert json.loads(params["algorithm_params"]) == {"formula": "", "cond": ""}
        assert "mask_cond" not in R.parse_render({"mode": "continuous", "bidx": [1]}).to_query()

    def test_expression_goes_through_bandmath_not_titiler(self):
        """公式自己算：titiler 的 `?expression=` 会 nan_to_num，把无效像元压成 0。"""
        params = dict(R.parse_render({"mode": "continuous", "expression": "(b4-b3)/(b4+b3)"})
                      .to_titiler(source="/x.tif"))
        assert "expression" not in params
        # bidx 就是公式引用的波段，顺序与 indexes() 一致（BandMath 靠它对号）
        assert [key for key in params if key == "bidx"] == ["bidx"]
        assert params["algorithm"] == "bandmath"
        payload = json.loads(params["algorithm_params"])
        assert payload["formula"] == "(b4-b3)/(b4+b3)"

    @pytest.mark.parametrize("raw", ["0", "<=0", ">=9999", "!=3", "=x"])
    def test_bad_mask_cond_is_geo_error(self, raw):
        with pytest.raises(R.GeoError, match="nodata 值"):
            R.parse_render({"mode": "continuous", "bidx": [1], "mask_cond": raw})


# ------------------------------------------------------------------ 图例与能力

class TestLegendAndCapability:
    def test_legend_kind_follows_mode(self):
        assert R.legend_kind(R.parse_render({"mode": "continuous"})) == "ramp"
        assert R.legend_kind(R.parse_render({"mode": "classes", "breaks": [0, 20, 50],
                                             "colors": ["#000000", "#ffffff"]})) == "blocks"
        assert R.legend_kind(R.parse_render({"mode": "unique", "colormap": "tab20"})) == "entries"

    def test_rgb_has_no_legend(self):
        with pytest.raises(R.GeoError, match="RGB 合成不出分类图例"):
            R.legend_kind(R.parse_render({"mode": "rgb", "bidx": [1, 2, 3]}))

    def test_capability_single_discrete(self):
        cap = R.RenderCapability(bands=1, has_file_palette=False, discrete=(1, 2))
        assert cap.modes == ("unique", "continuous", "classes") and cap.default == "unique"

    def test_capability_single_float(self):
        cap = R.RenderCapability(bands=1, has_file_palette=False, discrete=None)
        assert "unique" not in cap.modes and cap.default == "continuous"

    def test_capability_three_bands(self):
        cap = R.RenderCapability(bands=3, has_file_palette=False, discrete=None)
        assert cap.modes == ("rgb", "continuous", "classes") and cap.default == "rgb"
