from types import SimpleNamespace
import sys

import pytest

from acquire import readbacks
from acquire.camera import AppConfig


@pytest.mark.parametrize("bad_foil, expected", [(False, 50.0), (True, None)])
def test_attenuation_uses_feedback_not_setpoints(monkeypatch, bad_foil, expected):
    camera = SimpleNamespace(
        config=AppConfig.model_validate({"epics": {"camera_prefix": "test:"}}), display_size=None
    )

    def batch(pvs, **kwargs):
        values = {pv: "Not Open" for pv in pvs}
        values["XF:12ID:m65.RBV"] = "8.0"
        values["XF:12IDA-PPS:2{PSh}Pos-Sts"] = "Open"
        values["XF:12IDC-OP:2{Fltr:1-3}Pos-Sts"] = "Open"
        if bad_foil:
            values["XF:12IDC-OP:2{Fltr:2-12}Pos-Sts"] = None
        return [values[pv] for pv in pvs]

    def factor(foils, energy):
        assert foils == ["1_3"] and 14000 < energy < 15000
        return 50.0

    monkeypatch.setattr(readbacks.ca, "use_initial_context", lambda: None)
    monkeypatch.setattr(readbacks, "caget_many", batch)
    tables = SimpleNamespace(ENERGY_MIN_EV=2000, ENERGY_MAX_EV=25000, attenuation_factor=factor)
    monkeypatch.setitem(
        sys.modules, "smi_beamline.devices", SimpleNamespace(attenuator_data=tables)
    )
    status = readbacks.microscope_status(camera)
    assert status["shutter"] == "Open" and status["attenuation"] == expected
