"""CLI 的契约：JSON 形状、退出码、以及"参数怎么变成了请求"。

不连真服务：把 cli.call 换成一张路由表，测的是 CLI 自己的判断——
服务端该做什么、错在哪句话，已经由 test/services 那边断言过了。
"""
import json

import pytest

from minigis import cli


@pytest.fixture
def wire(monkeypatch, tmp_path):
    """一张按 (方法, 路径前缀) 匹配的假服务端；table 里记下最后一次请求。"""
    routes: list[tuple[str, str, object]] = []
    sent: dict[str, tuple] = {}

    def fake_call(method, path, payload=None, *, base, timeout=60.0):
        sent["last"] = (method, path, payload)
        for want_method, prefix, answer in routes:
            if want_method == method and path.startswith(prefix):
                return answer(payload) if callable(answer) else answer
        raise cli.CliError(cli.REJECTED, f"没这条路由：{method} {path}")

    monkeypatch.setattr(cli, "call", fake_call)
    monkeypatch.setattr(cli, "probe", lambda url, timeout=2.0: True)
    monkeypatch.setattr(cli, "STATE", tmp_path / "cli.json")

    class Wire:
        def on(self, method, prefix, answer):
            routes.append((method, prefix, answer))
            return self

    return Wire(), sent


def run(capsys, argv):
    code = cli.main(argv + ["--base", "http://x"])
    out = capsys.readouterr()
    return code, out


def test_status_json_shape(wire, capsys):
    w, _ = wire
    w.on("GET", "/api/catalog", {"roots": [], "counts": {}})
    w.on("GET", "/api/services", {"services": [{"id": "a"}], "home": ""})
    w.on("GET", "/api/maps", {"maps": []})
    w.on("GET", "/api/tools", {"tools": [{"id": "cog"}]})

    code, out = run(capsys, ["status", "--json"])
    assert code == cli.OK
    payload = json.loads(out.out)
    assert payload["ok"] is True
    assert payload["data"]["gis"] is True and payload["data"]["services"] == 1


def test_down_service_exits_two_with_hint(wire, capsys):
    w, _ = wire

    def boom(*_args, **_kwargs):
        raise cli.CliError(cli.UNREACHABLE, "连不上", cli.HINT_DOWN)

    cli.call = boom
    code, out = run(capsys, ["status", "--json"])
    assert code == cli.UNREACHABLE == 2
    payload = json.loads(out.out)
    assert payload["ok"] is False and payload["hint"] == cli.HINT_DOWN


def test_publish_sends_path_and_name(wire, capsys):
    w, sent = wire
    w.on("POST", "/api/services", {"id": "s1", "name": "演示", "kind": "raster", "mode": "rgb"})
    code, out = run(capsys, ["publish", "-f", "F:/a.tif", "-n", "演示", "--json"])
    assert code == cli.OK
    assert sent["last"][2] == {"path": "F:/a.tif", "render": None, "name": "演示"}
    assert json.loads(out.out)["data"]["id"] == "s1"


def test_publish_many_files_goes_mosaic(wire, capsys):
    w, sent = wire
    w.on("POST", "/api/mosaic",
         {"mosaic": {"sources": 2}, "service": {"id": "m1", "name": "拼", "kind": "mosaic"}})
    code, _ = run(capsys, ["publish", "-f", "a.tif", "-f", "b.tif", "--json"])
    assert code == cli.OK
    assert sent["last"][1] == "/api/mosaic" and sent["last"][2]["paths"] == ["a.tif", "b.tif"]


def test_unpublish_deletes_each_id(wire, capsys):
    w, sent = wire
    w.on("DELETE", "/api/services/s1", {"deleted": True, "id": "s1"})
    w.on("DELETE", "/api/services/s2", {"deleted": True, "id": "s2"})
    code, out = run(capsys, ["unpublish", "s1", "s2", "--json"])
    assert code == cli.OK
    assert json.loads(out.out)["data"]["deleted"] == ["s1", "s2"]


def test_unpublish_skips_missing(wire, capsys):
    """已经没了的服务不算失败：删十来个的时候，中间有一条对不上不该中断。"""
    w, _ = wire

    def gone(_payload=None):
        raise cli.CliError(cli.REJECTED, "服务不存在（可能已被删除）", status=404)

    w.on("DELETE", "/api/services/s1", gone)
    code, out = run(capsys, ["unpublish", "s1", "--json"])
    assert code == cli.OK
    payload = json.loads(out.out)["data"]
    assert payload["deleted"] == [] and payload["missing"] == ["s1"]


def test_unpublish_needs_an_id(wire, capsys):
    code, out = run(capsys, ["unpublish", "--json"])
    assert code == cli.USAGE
    assert "服务 id" in out.out


def test_bad_params_json_is_usage_error(wire, capsys):
    code, out = run(capsys, ["tool", "cog", "-p", "{不是 json}"])
    assert code == cli.USAGE == 1
    assert "JSON" in out.err


def test_tool_check_failure_blocks_before_run(wire, capsys):
    w, sent = wire
    w.on("POST", "/api/tools/cog/check",
         {"ok": False, "errors": [{"field": "source", "message": "文件不存在"}],
          "warnings": [], "detail": {}})
    code, out = run(capsys, ["tool", "cog", "-p", '{"source": "F:/没有.tif"}'])
    assert code == cli.USAGE
    assert "source" in out.err and "文件不存在" in out.err
    assert sent["last"][0] == "POST"                    # 只打过 check，没有 run


def test_tool_waits_for_job(wire, capsys):
    w, _ = wire
    w.on("POST", "/api/tools/expression/check", {"ok": True, "errors": [], "warnings": [], "detail": {}})
    w.on("POST", "/api/tools/expression/run", {"job": {"id": "j1", "state": "queued", "percent": 0}})
    w.on("GET", "/api/tools/jobs/j1", {"job": {"id": "j1", "state": "done", "percent": 100,
                                               "result": {"service": "s9"}, "error": ""}})
    code, out = run(capsys, ["tool", "expression", "-p", '{"path": "F:/a.tif"}', "--json"])
    assert code == cli.OK
    assert json.loads(out.out)["data"]["state"] == "done"


def test_tool_job_failure_exits_rejected(wire, capsys):
    w, _ = wire
    w.on("POST", "/api/tools/cog/check", {"ok": True, "errors": [], "warnings": [], "detail": {}})
    w.on("POST", "/api/tools/cog/run", {"job": {"id": "j2", "state": "running", "percent": 5}})
    w.on("GET", "/api/tools/jobs/j2", {"job": {"id": "j2", "state": "error", "percent": 5,
                                               "result": None, "error": "GDAL 挂了"}})
    code, out = run(capsys, ["tool", "cog", "-p", '{"source": "F:/a.tif"}'])
    assert code == cli.REJECTED == 3
    assert "GDAL 挂了" in out.err


def test_map_add_keeps_order_and_marks_top(wire, capsys):
    w, sent = wire
    base_doc = {"id": "m1", "name": "图", "view": {"center": [35.0, 113.0], "zoom": 8},
                "basemap": None, "layers": [{"service": "a", "visible": True, "opacity": 1.0}]}
    w.on("GET", "/api/maps/m1", base_doc)
    w.on("PATCH", "/api/maps/m1", lambda payload: {**base_doc, "layers": payload["layers"]})
    cli.remember(map="m1")

    code, _ = run(capsys, ["map", "add", "b", "--opacity", "0.6", "--json"])
    assert code == cli.OK
    layers = sent["last"][2]["layers"]
    assert [item["service"] for item in layers] == ["a", "b"]      # 后加的在上（数组尾）
    assert layers[1] == {"service": "b", "visible": True, "opacity": 0.6}


def test_map_add_same_service_moves_to_top(wire, capsys):
    w, sent = wire
    doc = {"id": "m1", "name": "图", "view": {"center": [0, 0], "zoom": 4}, "basemap": None,
           "layers": [{"service": "a", "visible": True, "opacity": 1.0},
                      {"service": "b", "visible": True, "opacity": 1.0}]}
    w.on("GET", "/api/maps/m1", doc)
    w.on("PATCH", "/api/maps/m1", lambda payload: {**doc, "layers": payload["layers"]})
    cli.remember(map="m1")

    run(capsys, ["map", "add", "a", "--json"])
    assert [item["service"] for item in sent["last"][2]["layers"]] == ["b", "a"]


def test_map_create_sends_the_whole_map_in_one_request(wire, capsys, tmp_path):
    """一次成型：层/相机/底图/图/排版塞进一个 POST，不留中间态。"""
    w, sent = wire
    chart_file = tmp_path / "charts.json"
    chart_file.write_text(json.dumps([
        {"service": "t1", "spec": {"by": "城市", "measure": "人口", "agg": "sum", "kind": "bar"}},
        {"service": "t1", "spec": {"by": "城市", "measure": "面积", "agg": "sum",
                                   "kind": "pie"}, "slot": "right"},
    ], ensure_ascii=False), encoding="utf-8")
    w.on("POST", "/api/maps", {"id": "m9", "name": "概览", "layers": [{"service": "a"}],
                               "charts": [{}, {}]})

    code, out = run(capsys, [
        "map", "create", "-n", "概览",
        "--layer", "a,b:0.5", "--layer", "c:hidden",
        "--view", "34.8,113.9,7", "--basemap", "amap-img",
        "--chart", f"@{chart_file}",
        "--chart", '{"service": "t1", "spec": {"by": "城市"}}',
        "--layout", "showcase,dock", "--json",
    ])
    assert code == cli.OK
    method, path, body = sent["last"]
    assert (method, path) == ("POST", "/api/maps")
    assert body["name"] == "概览"
    assert body["layers"] == [
        {"service": "a", "visible": True, "opacity": 1.0},
        {"service": "b", "visible": True, "opacity": 0.5},
        {"service": "c", "visible": False, "opacity": 1.0},
    ]
    assert body["view"] == {"center": [34.8, 113.9], "zoom": 7}
    assert body["basemap"] == "amap-img"
    assert [item["spec"]["by"] for item in body["charts"]] == ["城市", "城市", "城市"]
    assert body["charts"][1]["slot"] == "right"
    assert body["layout"] == {"layers": "showcase", "catalog": "dock"}
    assert json.loads(out.out)["data"]["id"] == "m9"


def test_map_create_minimal_body_and_becomes_current(wire, capsys):
    """什么都没给也能建：只发名字 + 空的层数组，相机/底图交给服务端的默认。"""
    w, sent = wire
    w.on("POST", "/api/maps", {"id": "m0", "name": "空图", "layers": [], "charts": []})
    code, out = run(capsys, ["map", "create"])
    assert code == cli.OK
    assert sent["last"][2] == {"name": "未命名地图", "layers": []}
    assert cli.state()["map"] == "m0"                        # 建完即当前图
    assert "空图" in out.out


def test_map_create_rejects_bad_view_and_layout(wire, capsys):
    w, _ = wire
    code, out = run(capsys, ["map", "create", "--view", "34.8,113.9"])
    assert code == cli.USAGE and "纬度,经度,层级" in out.err

    code, out = run(capsys, ["map", "create", "--layout", "悬浮"])
    assert code == cli.USAGE and "图层形态" in out.err

    code, out = run(capsys, ["map", "create", "--layer", "a:透明"])
    assert code == cli.USAGE and "sid:hidden" in out.err


def test_map_create_basemap_none_means_null(wire, capsys):
    w, sent = wire
    w.on("POST", "/api/maps", {"id": "m1", "name": "无底图", "layers": [], "charts": []})
    run(capsys, ["map", "create", "--basemap", "none"])
    assert sent["last"][2]["basemap"] is None


def test_share_uses_current_map(wire, capsys):
    w, sent = wire
    w.on("POST", "/api/maps/m1/share",
         {"token": "t0ken", "map_id": "m1", "url": "http://x/s/t0ken", "created_at": 0})
    cli.remember(map="m1")
    code, out = run(capsys, ["share"])
    assert code == cli.OK
    assert "http://x/s/t0ken" in out.out
    assert sent["last"][1] == "/api/maps/m1/share"


def test_ambiguous_map_needs_explicit_id(wire, capsys):
    w, _ = wire
    w.on("GET", "/api/maps", {"maps": [{"id": "m1"}, {"id": "m2"}]})
    code, out = run(capsys, ["share"])
    assert code == cli.REJECTED
    assert "--map" in out.err


def test_caps_lists_tool_fields(wire, capsys):
    w, _ = wire
    w.on("GET", "/api/tools", {"tools": [{"id": "cog", "title": "转 COG", "brief": "…",
                                          "fields": [{"name": "source", "required": True}]}]})
    w.on("GET", "/api/catalog", {"roots": ["F:/data"], "counts": {}})
    code, out = run(capsys, ["caps"])
    assert code == cli.OK
    assert "F:/data" in out.out and "source*" in out.out
