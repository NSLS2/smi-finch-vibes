import io
import sys
import time
from zipfile import ZipFile

import h5py
import numpy as np
import pytest
from fastapi.testclient import TestClient

from examples import fixture_app


@pytest.fixture
def workstation(monkeypatch, tmp_path):
    monkeypatch.setenv("SMI_BROWSER_CACHE_DIR", str(tmp_path))
    app, ws = fixture_app(monkeypatch, "offline")
    with TestClient(app) as client:

        def call(route, **values):
            response = client.post(
                "/api/" + route,
                json=values,
                headers={"Authorization": "Bearer offline"},
            )
            assert response.is_success, response.text
            if response.headers["content-type"].startswith("application/json"):
                return response.json()
            return response.content

        yield client, call, ws


def finish(call):
    end = time.monotonic() + 10
    while time.monotonic() < end:
        job = call("job")
        if job["state"] != "running":
            assert job["state"] == "complete", job
            return job["result"]
        time.sleep(0.01)
    pytest.fail("fixture job did not finish")


def test_analysis_has_no_beamline_operations(monkeypatch):
    import socket

    monkeypatch.setenv('QSERVER_HTTP_SERVER_API_KEY', 'fixture')
    monkeypatch.setenv('TILED_BLUESKY_WRITING_API_KEY_SMI', 'fixture')
    monkeypatch.setenv('FINCH_ACQUIRE_OPTIONS', '{"queue_controls": true}')
    attempts = []

    def forbid_network(sock, address):
        attempts.append(address)
        raise AssertionError('Analysis attempted an outbound connection')

    monkeypatch.setattr(socket.socket, 'connect', forbid_network)
    app, _ = fixture_app(monkeypatch, 'offline')
    with TestClient(app) as client:
        client.headers['Authorization'] = 'Bearer offline'
        assert client.post('/api/unlock', json={}).is_success
        for action in ('tiled-export-preview', 'tiled-export', 'qserver-getStatus', 'qserver-startQueue'):
            assert client.post('/api/' + action, json={'confirm': True}).status_code == 404
        assert client.get('/api/acquire/state').status_code == 404
        assert client.post('/api/acquire/state', json={}).status_code in (404, 405)
        for asset in ('qserver', 'qserver.js', 'qserver.css'):
            assert client.get('/' + asset).status_code == 404
    assert not attempts


def test_find_compare_explore_and_roi(workstation):
    client, call, ws = workstation
    assert client.get("/browser").is_success
    assert client.post("/api/search", json={}).status_code == 403
    rows = call("search", filters=[["anywhere", "", "Standard 2"]], page=0)["rows"]
    assert [r["uid"] for r in rows] == ["fixture-b"]
    ids = ["fixture-a", "fixture-b"]
    run = {"uid": ids[0], "stream": "arc20"}
    assert (
        call("metadata-list", uids=ids)[ids[1]]["start"]["sample_name"] == "Standard 2"
    )
    assert call("baselines", uids=ids)[ids[0]][0]["after"] == 302
    assert call("scalars", **run)["columns"]["signal"] == [1, 4, 9]
    detector = ws.catalog[ids[0]]["arc20"]["camera"]
    assert detector.reads == []
    frame = call("frame", **run, field="camera", index=1)
    assert frame["z"][1][1] == 309 and detector.reads == [1]
    measured = call("frame", **run, field="camera", index=1, statistics=True)
    assert sum(measured["histogram"]["y"]) == 12 * 16 and measured["limits"] == [
        292,
        483,
    ]
    assert call(
        "frame", **run, field="camera", index=1
    ) == frame and detector.reads == [1]
    assert call("frame", **run, field="camera", live=True, follow=True)["index"] == 2
    call(
        "roi",
        **run,
        field="camera",
        rois=[dict(name="corner", x=1, y=1, width=2, height=2)],
    )
    assert finish(call)["failed"] == []
    cols = call("scalars", **run)["columns"]
    np.testing.assert_equal(cols["roi:camera:corner:count"], [3, 4, 4])
    assert cols["roi:camera:corner:sum"][0] == 334
    assert (
        "roi:camera:corner:count"
        not in call("scalars", uid=ids[0], stream="primary")["columns"]
    )
    call("save-rois", **run, field="camera", rois=[])
    assert "roi:camera:corner:count" not in call("scalars", **run)["columns"]
    assert not {"panel", "bokeh"} & sys.modules.keys()


def test_batch_products_calibration_collection_exports(workstation):
    _, call, _ = workstation
    ids = ["fixture-a", "fixture-b"]
    uid = ids[0]
    settings = {
        "peak_fits": [{"name": "ring", "q_min": 0.91, "q_max": 1.19}],
        "line_cuts": [{"name": "equator", "kind": "h", "center": 0, "width": 20}],
    }
    call("reduce", uids=ids, geometry="transmission", settings=settings)
    assert finish(call) == ids
    products = call("products", uid=uid)
    assert products["maps"]["q / chi"]["shape"] == [45, 150]
    assert products["derived"]["peak fits"]["data_vars"]["center"]["data"][0][
        0
    ] == pytest.approx(1.076, abs=0.01)
    assert "equator" in products["derived"]
    np.testing.assert_allclose(
        call("products", uid=uid, frame=1)["curves"]["I"]["y"],
        np.array(products["curves"]["I"]["y"]) * 2,
    )
    fit = call(
        "calibrate",
        uid=uid,
        settings=dict(
            detector="saxs",
            standard="silver_behenate",
            order=1,
            half_width=0.13,
            wavelength=0.1,
            distance=1000,
            pixel=0.172,
        ),
    )
    assert fit["A_r"] == pytest.approx(0.012, abs=0.001)
    assert call("overlay", uids=ids)[uid]["y"] == products["curves"]["I"]["y"]
    for op in ["export", "collection-export"]:
        archive = ZipFile(
            io.BytesIO(call(op, uids=ids, formats=["h5", "csv_iq", "png_iq"]))
        )
        assert {p.split(".")[-1] for p in archive.namelist()} == {"h5", "csv", "png"}
        h5 = next(n for n in archive.namelist() if n.endswith(".h5"))
        with h5py.File(io.BytesIO(archive.read(h5))) as handle:
            assert len(handle) > 0
    call("reduce", uids=[uid], geometry="grazing", settings={})
    finish(call)
    assert call("products", uid=uid, frame=1)["maps"]["qxy / qz"]["z"][0] == [1, 5, 9]
    assert not {"panel", "bokeh"} & sys.modules.keys()


def test_mask_profile_fits_and_map(workstation):
    _, call, ws = workstation
    uid = "fixture-a"
    stream = "primary"
    field = "pil2M_image"
    ws.catalog[uid][stream][field] = ws.catalog[uid][stream]["camera"]
    params = dict(uid=uid, stream=stream, field=field)
    mask = {
        "image_shape": [12, 16],
        "static_regions": {"rectangle": [[1, 2], [4, 2], [4, 6], [1, 6]]},
        "beamstops": {},
    }
    projected = call("mask", **params, mask=mask)
    assert call("mask-edit", **params, polygons=projected["polygons"])["mask"] == mask
    profile = call(
        "profile",
        uid=uid,
        stream=stream,
        field="camera",
        index=1,
        line=[1.5, 1.5, 4.5, 1.5],
        width=1,
    )
    np.testing.assert_allclose([profile["y"][0], profile["y"][-1]], [209, 212])
    x = np.linspace(-4, 4, 100)
    y = 3 * np.exp(-0.5 * ((x - 0.3) / 0.5) ** 2) + 1
    fit = call("fit", x=x.tolist(), y=y.tolist(), model="Gaussian")
    assert fit["center"] == pytest.approx(0.3) and fit["fwhm"] == pytest.approx(
        1.17741, rel=1e-5
    )
    composite = call(
        "composite",
        x=[0, 1, 0, 1],
        y=[0, 0, 1, 1],
        channels=[
            dict(id="A", values=[0, 1, 2, 3], color=[1, 0, 0], gain=1, log=False)
        ],
    )
    assert composite["gridded"] and composite["rgb"][-1][-1] == [255, 0, 0]


def test_growing_run_raw_export_and_cache_restart(workstation):
    _, call, ws = workstation
    uid = "fixture-a"
    field = "camera"
    node = ws.catalog[uid]["arc20"][field]
    values = node.values
    live = dict(uid=uid, stream="arc20", field=field, live=True, follow=True)
    assert call("frame", **live)["index"] == 2
    node.values = np.concatenate([values, values[-1:] + 10])
    assert call("frame", **live)["index"] == 3
    call("reduce", uids=[uid], geometry="transmission", settings={})
    finish(call)
    before = call("products", uid=uid)["curves"]
    ws.results.clear()
    assert call("products", uid=uid)["curves"] == before
    node.reads.clear()
    zipped = call(
        "export",
        uids=[uid],
        stream="arc20",
        formats=["h5", "raw", "png_2d", "csv_scalars"],
    )
    assert node.reads == [slice(0, 4)]  # dtype/shape discovery didn't read frame zero
    with ZipFile(io.BytesIO(zipped)) as archive:
        assert any(p.endswith("map_2d.png") for p in archive.namelist())
        path = next(n for n in archive.namelist() if n.endswith(".h5"))
        with h5py.File(io.BytesIO(archive.read(path))) as f:
            np.testing.assert_allclose(
                f["raw_images/camera"][...], node.values, equal_nan=True
            )
            np.testing.assert_allclose(
                f["transmission/merged_iq/I"][...], before["I"]["y"]
            )


def test_cancel_reject_overlap_and_retry(workstation, monkeypatch):
    import threading
    import science

    client, call, ws = workstation
    entered = threading.Event()
    release = threading.Event()
    original = science.reduce_smi_combined

    def delayed(**params):
        entered.set()
        release.wait(5)
        return original(**params)

    monkeypatch.setattr(science, "reduce_smi_combined", delayed)
    args = dict(uids=["fixture-a"], geometry="transmission", settings={})
    call("reduce", **args)
    assert entered.wait(2)
    try:
        assert (
            client.post(
                "/api/reduce", headers={"Authorization": "Bearer offline"}, json=args
            ).status_code
            == 400
        )
        call("cancel")
    finally:
        release.set()
    end = time.monotonic() + 3
    while call("job")["state"] == "running" and time.monotonic() < end:
        time.sleep(0.01)
    assert call("job")["state"] == "cancelled" and not ws.results
    call("reduce", **args)
    assert finish(call) == ["fixture-a"]


def test_device_login_lifecycle(workstation, monkeypatch):
    from types import SimpleNamespace
    from smi_browser import auth

    _, call, ws = workstation
    ws.catalog = None
    closed = []
    remembered = []
    login = SimpleNamespace(
        verification_uri="https://example.invalid/",
        user_code="fixture-code",
        close=lambda: closed.append(True),
    )
    monkeypatch.setattr(auth, "begin_login", lambda _: login)
    monkeypatch.setattr(
        auth, "poll_login", lambda *_: ({"private": "fixture-only"}, "operator")
    )
    monkeypatch.setattr(
        auth, "remember_login", lambda _, tokens: remembered.append(tokens)
    )
    monkeypatch.setattr(auth, "tiled_logout", lambda _: remembered.clear())
    assert call("login") == {"url": login.verification_uri, "code": login.user_code}
    assert finish(call) == "operator" and closed and remembered
    call("logout")
    assert not remembered and call("job")["state"] == "idle"


def test_live_subscription_cleanup(monkeypatch):
    import asyncio
    import json
    import live

    seen = []

    class Subscription:
        def __init__(self, catalog, **callbacks):
            self.callbacks = callbacks

        def start(self):
            seen.append("start")

        def watch_run(self, uid, run):
            self.callbacks["on_frame_extended"](uid, "camera", 4)

        def stop(self):
            seen.append("stop")

    monkeypatch.setattr(live, "LiveStreamManager", Subscription)

    async def walk():
        stream = live.events({}, "fixture-a", {})
        assert json.loads(await anext(stream)) == {"frame": ["fixture-a", "camera", 4]}
        await stream.aclose()

    asyncio.run(walk())
    assert seen == ["start", "stop"]


def test_proposal_preview_and_write(workstation, monkeypatch, tmp_path):
    from smi_browser import nsls2api

    client, call, ws = workstation
    uid = "fixture-a"
    run = ws.catalog[uid]
    run.metadata["start"].update(data_session="pass-123", project_name="film")
    monkeypatch.setattr(
        nsls2api,
        "fetch_proposal_directories",
        lambda *_: [dict(path=str(tmp_path), cycle="fixture", beamline="SMI")],
    )
    args = dict(uids=[uid], formats=["csv_scalars"])
    from types import SimpleNamespace

    monkeypatch.setattr(
        "science.pwd.getpwuid", lambda _: SimpleNamespace(pw_name="proposal-user")
    )
    preview = call("export-preview", **args)
    target = preview["directory"]
    assert (
        target == str(tmp_path / "projects/film/analysis")
        and not (tmp_path / "projects").exists()
    )
    result = call(
        "export", **args, directory=target, confirmation=preview["confirmation"]
    )
    from pathlib import Path

    assert list(Path(result["directory"]).rglob("*.csv"))

    # A confirmation is single-use, bound to file choices, and cannot be reused
    # to export under another identity or another proposal/cycle.
    def rejected(action, **data):
        response = client.post(
            "/api/" + action, json=data, headers={"Authorization": "Bearer offline"}
        )
        assert response.status_code == 400, response.text
        return response.json()["detail"]

    rejected("export", **args, directory=target, confirmation=preview["confirmation"])
    preview = call("export-preview", **args)
    rejected(
        "export",
        uids=[uid],
        formats=["h5"],
        directory=target,
        confirmation=preview["confirmation"],
    )
    before = list(Path(target).iterdir())
    monkeypatch.setattr(
        "science.pwd.getpwuid", lambda _: SimpleNamespace(pw_name="xf12id")
    )
    assert "xf12id" in rejected(
        "export", **args, directory=target, confirmation=preview["confirmation"]
    )
    rejected("export-preview", **args)
    monkeypatch.setattr(
        "science.pwd.getpwuid", lambda _: SimpleNamespace(pw_name="proposal-user")
    )
    with monkeypatch.context() as patch:
        patch.setattr("science.os.access", lambda *a, **kw: False)
        assert "filesystem access" in rejected("export-preview", **args)
    with monkeypatch.context() as patch:
        patch.setattr(
            nsls2api,
            "fetch_proposal_directories",
            lambda *_: [dict(path=str(tmp_path), cycle="other", beamline="SMI")],
        )
        rejected("export-preview", **args)
    assert list(Path(target).iterdir()) == before
    preview = call("export-preview", **args)
    call(
        "reduce",
        **args,
        geometry="transmission",
        settings={},
        directory=target,
        confirmation=preview["confirmation"],
    )
    job = finish(call)
    assert (
        job["done"] == [uid]
        and not job["failures"]
        and list(Path(job["directory"]).rglob("*.csv"))
    )
    run.metadata["start"]["project_name"] = "../../elsewhere"
    assert (
        client.post(
            "/api/export-preview",
            json={"uids": [uid]},
            headers={"Authorization": "Bearer offline"},
        ).status_code
        == 400
    )


def test_backend_and_post_reduction_analysis(workstation, monkeypatch):
    _, call, ws = workstation
    ids = ["fixture-a", "fixture-b"]
    standard_reduce = ws.backend.reduce

    def flaky(uid, *args):
        if uid == ids[1]:
            raise ValueError("Missing detector")
        return standard_reduce(uid, *args)

    monkeypatch.setattr(ws.backend, "reduce", flaky)
    call("reduce", uids=ids, geometry="transmission", settings={})
    report = finish(call)
    assert report["done"] == ids[:1] and report["failures"] == {
        ids[1]: "Missing detector"
    }
    call(
        "reduce",
        uids=ids[:1],
        geometry="transmission",
        settings={},
        skip_processed=True,
    )
    assert finish(call)["skipped"] == ids[:1]
    uid = ids[0]
    frames = call("frame-curves", uid=uid)
    assert frames["total"] == 3 and frames["axes"]["frame"] == [0, 1, 2]
    np.testing.assert_allclose(
        frames["intensities"][2], np.asarray(frames["intensities"][0]) * 3
    )
    cuts = [dict(kind="h", center=0, width=5, name="slice")]
    peaks = [dict(name="ring", q_min=0.91, q_max=1.19)]
    call("analyze", uid=uid, line_cuts=cuts, peak_fits=peaks)
    assert finish(call) == uid
    result = call("products", uid=uid)["derived"]
    assert "slice" in result and result["peak fits"]["coords"]["peak"]["data"] == [
        "ring"
    ]
    ws.results.clear()
    assert call("products", uid=uid)["derived"]["peak fits"]["coords"]["peak"][
        "data"
    ] == ["ring"]


def test_catalog_hierarchy(workstation, monkeypatch):
    from types import SimpleNamespace
    import science

    _, call, _ = workstation
    assert call("cycles")["current"] == "fixture"
    monkeypatch.setattr(
        science.nsls2api,
        "build_cycle_proposal_list",
        lambda cycle, **kw: [
            SimpleNamespace(display_label=cycle, data_session="pass-123")
        ],
    )
    assert call("proposals", cycle="fixture", all=True)[0]["session"] == "pass-123"

    def distinct(cat, *, key, unified_filters, **kw):
        assert list(map(tuple, unified_filters)) == [
            ("exact", "data_session", "pass-123"),
            ("exact", "cycle", "fixture"),
        ]
        return [dict(value="film", count=2)]

    monkeypatch.setattr(science.tb, "distinct_values", distinct)
    assert call("projects", session="pass-123", cycle="fixture") == [
        dict(value="film", count=2)
    ]
