"""Exercise the workstation data boundary without a service, PV, or workstation key."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from acquire.workstation import QueueMonitor, live_transport
from simulator import Simulator


def test_monitor_caches_queue_and_history_revisions():
    calls = []
    responses = {
        "status": {
            "manager_state": "idle",
            "plan_queue_uid": "q1",
            "plan_history_uid": "h1",
            "items_in_queue": 1,
        },
        "queue/get": {"items": [{"item_uid": "pending", "name": "scan"}], "plan_queue_uid": "q1"},
        "history/get": {
            "items": [{"item_uid": "ran", "result": {"exit_status": "failed"}}],
            "plan_history_uid": "h1",
        },
        "console_output": {"text": "worker output"},
    }

    async def get(path):
        calls.append(path)
        if path not in responses:
            raise OSError("disconnected")
        return responses[path]

    monitor = QueueMonitor(get)
    asyncio.run(monitor.refresh())
    assert monitor.state["history"][0]["outcome"] == "failed"
    assert monitor.state["queue"][0]["uid"] == "pending"
    calls.clear()
    asyncio.run(monitor.refresh())
    assert calls == ["status"]
    assert monitor.state["connected"]
    del responses["status"]
    asyncio.run(monitor.refresh())
    assert not monitor.state["connected"]


def test_simulated_plans_affect_readbacks_images_and_history():
    sim = Simulator()
    before = sim.image().tobytes()
    asyncio.run(sim.controls.submit("jog", 0.1))
    after_move = sim.image().tobytes()
    asyncio.run(sim.controls.submit("exposure", 0.2, exposure_rbv=0.1))
    assert sim.x.get() == 0.1 and sim.exposure.get() == 0.2
    assert before != after_move != sim.image().tobytes()
    assert [i["name"] for i in sim.state["history"]] == ["mv", "mvr"]
    assert len({i["uid"] for i in sim.state["history"]}) == 2


def test_reject_cleartext_upstream_before_using_key():
    with pytest.raises(ValueError):
        live_transport("http://localhost", "unused")


def test_click_preview_uses_legacy_display_pixels_and_stack_chi():
    import numpy as np
    from acquire.camera import AppConfig
    from acquire.workstation import LiveCamera

    cam = LiveCamera.__new__(LiveCamera)
    cam.config = AppConfig.model_validate(
        dict(
            epics={"camera_prefix": "TEST:", "motors": {}},
            ui={"display_max_dim": 1280, "motor_units": "um"},
            beam={"center_px": [525, 333]},
            calibration={
                "matrix": [[-0.138, -0.0044], [0.0043, -0.1384]],
                "huber_matrix": [[-138, -4.9], [4.2, -138.5]],
            },
        )
    )
    cam.stream = Mock()
    cam.stream.grab_rgb.return_value = np.zeros((2472, 3296, 3), dtype=np.uint8)
    cam.pva = False
    assert cam.image().size == (1099, 824)
    cam.read_chi = lambda stack: 90 if stack == "piezo" else 0
    piezo = cam.preview("piezo", 535, 333, 1099, 824)
    assert (piezo["dx"], piezo["dy"]) == pytest.approx((2.249175, -72.392055))
    huber = cam.preview("huber", 535, 333, 1099, 824)
    assert huber["units"] == "mm" and (huber["dx"], huber["dy"]) == pytest.approx(
        (0.07238583, 0.00219509), abs=1e-8
    )
    with pytest.raises(ValueError, match="dimensions"):
        cam.preview("piezo", 535, 333, 824, 618)


def test_piezo_panel_selects_one_motor_and_checks_its_own_step():
    from acquire.commissioning import Refused

    async def exercise():
        sim = Simulator(piezo_jogs=True, angular_step=0.025)
        caps = await sim.controls.discover()
        assert len(caps["jogs"]) == 5
        for jog in caps["jogs"]:
            name = jog["device"]
            step = 0.025 if name.endswith(("_th", "_chi")) else 500.0
            assert jog["step"] == step
            before = {k: m.get() for k, m in sim.motors.items()}
            result = await sim.controls.submit("jog", -step, jog_device=name)
            assert result["outcome"] == "completed"
            assert {k: m.get() for k, m in sim.motors.items()} == {
                **before,
                name: before[name] - step,
            }
        for device in ("sample_piezo_th", "sample_piezo_chi", "stage_x", None):
            with pytest.raises(Refused):
                await sim.controls.submit("jog", 100.0, jog_device=device)
        defaults = Simulator(piezo_jogs=True)
        for invalid in (0, 10001, float('nan')):
            with pytest.raises(Refused):
                await defaults.controls.submit('jog', invalid, jog_device='sample_piezo_z')
        await defaults.controls.submit("jog", 100, jog_device="sample_piezo_z")
        await defaults.controls.submit("jog", -0.1, jog_device="sample_piezo_th")
        assert defaults.motors["sample_piezo_z"].get() == 100
        assert defaults.motors["sample_piezo_th"].get() == -0.1
        await defaults.controls.submit("jog", 0.1, jog_device="sample_piezo_chi")
        assert defaults.motors["sample_piezo_chi"].get() == 0.1
        assert defaults.motors["sample_piezo_th"].get() == -0.1

    asyncio.run(exercise())


def test_live_submission_uses_only_immediate_endpoint_and_preserves_metadata(monkeypatch):
    client = Mock()
    client.fetch = AsyncMock(
        return_value=SimpleNamespace(body=b'{"success":true,"item":{"item_uid":"received"}}')
    )
    monkeypatch.setattr("acquire.workstation.AsyncHTTPClient", lambda **kw: client)
    _, immediate, _, close = live_transport("https://example.invalid", "fixture-key")
    item = dict(
        item_type="plan",
        name="mv",
        args=["camera.exposure", 0.1],
        meta={"smi_acquire_command": "fixture"},
    )
    assert asyncio.run(immediate(item))["item"]["item_uid"] == "received"
    req = client.fetch.await_args.args[0]
    assert req.url == "https://example.invalid/api/queue/item/execute"
    assert req.method == "POST" and json.loads(req.body) == {"item": item}
    assert req.headers["Authorization"] == "ApiKey fixture-key" and not req.follow_redirects
    close()
