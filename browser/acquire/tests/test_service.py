from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from bluesky import RunEngine
from fastapi.testclient import TestClient
from ophyd import Signal
from smi_plans import SampleStore

from acquire import worker_bookmarks
from acquire.service import Acquisition
from beamline_server import application


def test_worker_bookmark_capture_uses_worker_readbacks(monkeypatch):
    records = {}
    monkeypatch.setattr(worker_bookmarks, "redis_client", nullcontext)
    monkeypatch.setattr(
        worker_bookmarks, "redis_transaction", lambda client, keys, edit: edit(SampleStore(records))
    )

    def axes(names):
        return SimpleNamespace(
            **{key: Signal(name=key, value=i + 1.0) for i, key in enumerate(names.split())}
        )

    edit = worker_bookmarks.bookmark_plan(axes("x y z th ch"), axes("x y z theta phi chi"))
    engine = RunEngine({}, call_returns_result=True)
    holder = engine(edit({"op": "holder", "name": "bar"})).plan_result["holder_id"]
    sid = engine(edit({"op": "capture", "holder_id": holder, "name": "film"})).plan_result[
        "sample_id"
    ]
    sample = SampleStore(records).get_sample(sid)
    assert sample.nominal.frame == "lab" and sample.nominal.piezo_z == 3.0
    assert sample.nominal.stage_phi == 5.0 and sample.md["capture_piezo_chi"] == 5.0


def test_protected_acquire_routes_send_named_plans_and_require_review():
    app = application("offline")
    backend = Mock()
    send = backend.controls.submit_named = AsyncMock(return_value={"state": "accepted"})
    service = Acquisition(backend, {"bookmarks": True, "click_move_max_um": 10})
    camera = Mock()
    camera.preview.side_effect = lambda stack, x, y, w, h: dict(
        stack=stack, x=x, y=y, chi=0.0, dx=1.0, dy=-2.0, units="um"
    )
    camera.read_xy.return_value = [100.0, 200.0]
    service.camera = camera
    app.state.acquisition = service
    headers = {"Authorization": "Bearer offline"}
    with TestClient(app) as client:
        url = "/api/acquire/bookmark"
        spec = {"op": "holder", "name": "bar"}
        assert client.post(url, json=spec).status_code == 403
        assert client.post(url, json=spec, headers=headers).status_code == 200
        send.assert_awaited_once_with("edit_sample_bookmark", [spec], value="holder")
        goto = dict(op="goto", holder_id="h", sample_id="s", updated=4.0)
        assert client.post(url, json=goto, headers=headers).status_code == 409
        service.options["bookmark_goto_max_um"] = 5.0
        assert client.post(url, json=goto, headers=headers).status_code == 200
        send.assert_awaited_with("load_sample", ["h", "s", 4.0, 5.0], value="goto piezo XYZ")
        reply = client.get(
            "/api/acquire/click-preview?stack=piezo&x=5&y=4&width=20&height=20", headers=headers
        )
        assert reply.status_code == 200 and send.await_count == 2
        move = {"move_id": reply.json()["move_id"]}
        assert client.post("/api/acquire/click-move", json=move, headers=headers).status_code == 200
        send.assert_awaited_with(
            "move_piezo_xy", [100.0, 200.0, 1.0, -2.0], value="ΔX +1.0000, ΔY -2.0000 µm"
        )
        assert client.post("/api/acquire/click-move", json=move, headers=headers).status_code == 409
        assert send.await_count == 3


def test_sample_batch_checks_cap_and_queue_mode_before_adding():
    app = application("offline")
    backend = Mock()
    backend.read = AsyncMock(return_value={"plan_queue_mode": {"ignore_failures": True}})
    service = Acquisition(backend, {"bookmarks": True, "bookmark_goto_max_um": 5.0})
    service.add_batch = AsyncMock(return_value={"success": True})
    app.state.acquisition = service
    items = [
        dict(name="load_sample", item_type="plan", args=["h", "s", 1.0, 5.0]),
        dict(name="count", item_type="plan", args=[["pil2M"]], kwargs={"num": 1}),
    ]
    with TestClient(app) as client:

        def submit():
            return client.post(
                "/api/acquire/queue-samples",
                headers={"Authorization": "Bearer offline"},
                json={"items": items},
            )

        assert submit().status_code == 409
        backend.read.return_value = {"plan_queue_mode": {"ignore_failures": False}}
        items[0]["args"][3] = 100.0
        assert submit().status_code == 409
        service.add_batch.assert_not_awaited()
        items[0]["args"][3] = 5.0
        assert submit().status_code == 200
        service.add_batch.assert_awaited_once_with({"items": items, "pos": "back"})
