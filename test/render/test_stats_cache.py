'''抽样快照：采样一次，属性面板 / 图例 / 分级 / 兜底拉伸共用同一份像元。

以前每个消费者各自 sample() 一遍——同一次打开可视化页签能采三四遍，采完就丢。
这里守三件事：只采一次、文件变了要失效、唯一值图例的颜色必须和瓦片同源。
'''
from __future__ import annotations

import json
import os

import pytest

import minigis.catalog.info as info
from minigis import render
from minigis.services import gisserver


@pytest.fixture(autouse=True)
def _fresh_cache():
    info.clear_snapshots()
    yield
    info.clear_snapshots()


@pytest.fixture
def sampled(monkeypatch):
    '''数一数到底采了几遍样。'''
    calls: list[str] = []
    real = info.sample

    def counting(path=None, src=None, bidx=None, factor=None):
        calls.append(str(path))
        return real(path=path, src=src, bidx=bidx, factor=factor)

    monkeypatch.setattr(info, 'sample', counting)
    return calls


def test_info_samples_once_then_reuses(discrete, sampled):
    first = info.raster_info(discrete)
    second = info.raster_info(discrete)
    assert len(sampled) == 1
    assert first.sample_pixels == second.sample_pixels
    assert first.stats == second.stats


def test_legend_and_classify_share_the_same_sample(discrete, sampled):
    '''图例、分级、兜底拉伸都不许自己再读像元。'''
    info.raster_info(discrete)                      # 属性面板先跑一遍
    spec = render.parse_render(
        {'mode': 'unique', 'bidx': [1], 'colormap': 'tab20'}, strict=True)
    legend = render.legend_payload(spec, str(discrete))
    assert legend['kind'] == 'entries' and legend['entries']
    gisserver._row(str(discrete))
    gisserver.api_classify(path=str(discrete), band=1, method='equal', classes=4)
    assert len(sampled) == 1


def test_rewriting_the_file_invalidates(discrete, sampled):
    info.raster_info(discrete)
    assert len(sampled) == 1
    stat = discrete.stat()
    os.utime(discrete, (stat.st_atime, stat.st_mtime + 10))   # 模拟被重新生成
    info.raster_info(discrete)
    assert len(sampled) == 2


def test_unique_legend_colors_come_from_unique_rgb(discrete):
    '''图上按 tab20 上色，图例也必须是同一条规则算出来的同一批色。'''
    spec = render.parse_render(
        {'mode': 'unique', 'bidx': [1], 'colormap': 'tab20'}, strict=True)
    legend = render.legend_payload(spec, str(discrete))
    snap = info.snapshot(discrete)
    values = [int(value) for value in sorted(set(snap.valid(1).tolist()))]
    rgb = render.unique_rgb(values, 'tab20')
    expected = [{'value': value,
                 'color': f'#{rgb[value][0]:02x}{rgb[value][1]:02x}{rgb[value][2]:02x}'}
                for value in values]
    assert legend['entries'] == expected
    assert len({item['color'] for item in legend['entries']}) == len(values)   # 分类色带不重色


def test_unique_colormap_still_matches_unique_rgb(discrete):
    '''瓦片那份 JSON 色表和图例用的 rgb 是同一份数据，不能各算各的。'''
    snap = info.snapshot(discrete)
    values = [int(value) for value in sorted(set(snap.valid(1).tolist()))]
    table = json.loads(render.unique_colormap(values, 'tab20'))
    rgb = render.unique_rgb(values, 'tab20')
    assert table == {str(value): list(rgb[value]) for value in values}


def test_explicit_colors_become_sorted_entries(discrete):
    '''逐值指定：图例只给一种形状（entries 数组），前端不用再去拆 colors 字典。'''
    colors = {str(value): f'#00000{value}' for value in (5, 1, 3)}
    spec = render.parse_render({'mode': 'unique', 'bidx': [1], 'colors': colors}, strict=True)
    legend = render.legend_payload(spec, str(discrete))
    assert [item['value'] for item in legend['entries']] == [1, 3, 5]
    assert legend['entries'][0] == {'value': 1, 'color': '#000001'}


def test_file_palette_entries_still_win_for_paletted(paletted):
    '''带文件色板的数据仍按文件色板出图例（色板是真源，别拿色带去覆盖它）。'''
    spec = render.parse_render(
        {'mode': 'unique', 'bidx': [1], 'use_file_palette': True}, strict=True)
    legend = render.legend_payload(spec, str(paletted))
    # 值 1 -> (40, 0, 0)：颜色只能来自文件色板
    assert {'value': 1, 'color': '#280000'} in legend['entries']
