'''图例配置：服务自己的展示参数，和渲染参数分家。

为什么存在服务上而不是图层上：
    渲染参数决定"图上画成什么样"，图例只是这份渲染的说明书；同一份服务加两次，
    说明书当然是同一份。图层那边已经有显隐/透明度/颜色这些每层的舞台状态，再塞
    一份图例就是第三套真值。

为什么不是地图级（VRMS 是地图级）：
    VRMS 是"一个地图工程 + 多个图层条目"，图例是工程级的一份排版；我们还没有地图
    工程这个概念，服务就是最小可发布单位。所以位置收在服务上，同角多份图例由前端
    按加入顺序竖着摞（同角间距固定，不做地图级的 flow/padding 配置）。

和 VRMS 的字段对齐（`geo/maps.py:_legend_layout` 的白名单）：
    地图级的 visible / title / position 三个照搬；条目级的 direction / columns /
    numbers 也照搬，只是我们一个服务只有一份图例，没有再分 entries[]。
    padding / flow 是"同角多份图例怎么排"的地图级排版，等有了地图工程再说。
'''
from __future__ import annotations

from typing import Any

POSITIONS = ('top-left', 'top-right', 'bottom-left', 'bottom-right')
DIRECTIONS = ('horizontal', 'vertical')
TITLE_MAX = 60          # 按字符算，中文 60 字真的要能放下
COLUMNS_MIN, COLUMNS_MAX = 1, 3


class LegendError(ValueError):
    '''图例参数不合法：HTTP 层翻成 422，和渲染参数的报错同一个待遇。'''


def default_legend() -> dict[str, Any]:
    '''新服务的默认图例：**不显示**，用户想看图例就在服务详情里手动勾上。

    以前默认开，结果是每发布一个 COG 往地图上贴一张图例——十二波段那种一屏贴六块，
    还都不是用户要的。位置和排布仍先填好默认值，勾上之后不用再调。
    `columns` 是"沿排布方向的格数"：横向 = 排数，纵向 = 列数。默认横向两排——
    十个条目挤成一条横带子既不好看也看不清。
    每次返回新对象——不要给两个服务共享同一个 dict。
    '''
    return {
        'visible': False,
        'title': '',
        'position': 'bottom-left',
        'direction': 'horizontal',
        'columns': 2,
        'numbers': True,
    }


def _check_bool(value: Any, label: str) -> bool:
    if not isinstance(value, bool):
        raise LegendError(f'{label} 必须是 true / false')
    return value


def _check_title(value: Any) -> str:
    text = '' if value is None else str(value).strip()
    if len(text) > TITLE_MAX:                     # len() 按码点算，中文 1 字 = 1
        raise LegendError(f'图例名不能超过 {TITLE_MAX} 个字')
    return text


def check_legend(raw: Any, current: dict[str, Any] | None = None) -> dict[str, Any]:
    '''把调用方给的东西折成完整的图例配置；没给的字段沿用 current。

    语义是**补丁**（前端改一个开关不必重发整块），但校验针对合并后的整份对象：
    半截配置不许进文件，否则读的时候到处要 `if key in`。
    多给的键直接丢掉，不报错——将来加字段时老前端不该被卡住。
    '''
    if raw is None:
        return default_legend()
    if not isinstance(raw, dict):
        raise LegendError('legend 必须是对象')

    merged = {**default_legend(), **(current or {}), **raw}

    position = merged.get('position')
    if position not in POSITIONS:
        raise LegendError(f'图例位置必须是 {" / ".join(POSITIONS)} 之一')

    direction = merged.get('direction')
    if direction not in DIRECTIONS:
        raise LegendError(f'图例方向必须是 {" / ".join(DIRECTIONS)} 之一')

    columns = merged.get('columns')
    if isinstance(columns, bool) or not isinstance(columns, int) \
            or not COLUMNS_MIN <= columns <= COLUMNS_MAX:
        raise LegendError(f'图例列数必须是 {COLUMNS_MIN}–{COLUMNS_MAX} 的整数')

    return {
        'visible': _check_bool(merged.get('visible'), '图例显隐'),
        'title': _check_title(merged.get('title')),
        'position': position,
        'direction': direction,
        'columns': columns,
        'numbers': _check_bool(merged.get('numbers'), '图例数值'),
    }
