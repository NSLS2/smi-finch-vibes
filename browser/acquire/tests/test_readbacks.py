from types import SimpleNamespace
import sys
from threading import Lock
from unittest.mock import Mock

import pytest

from acquire import readbacks
from acquire.camera import AppConfig, CameraStream


def test_oav_route_only_corrects_restart_value_and_discards_old_frame():
    stream = CameraStream.__new__(CameraStream)
    route = Mock()
    stream.signals = {'route': route}
    stream.route_lock, stream.lock = Lock(), Lock()
    stream.latest, stream.repair_requested = object(), False
    route.get.side_effect = ['TRANS1', 'OTHER', 'PSA', 'PSA', 'PSA', 'PSA', 'TRANS1']
    stream.check_route(repair=True)
    assert stream.latest is not None
    with pytest.raises(ValueError, match='OTHER'):
        stream.check_route(repair=True)
    with pytest.raises(ValueError, match='PSA'):
        stream.check_route()  # preview never writes
    route.put.assert_not_called()
    with pytest.raises(ValueError, match='PSA'):
        stream.check_route(repair=True)  # put accepted but value not confirmed
    with pytest.raises(ValueError, match='PSA'):
        stream.check_route(repair=True)  # no repeated puts
    stream.check_route(repair=True)
    route.put.assert_called_once_with('TRANS1', wait=True, timeout=2, connection_timeout=1)
    assert stream.latest is None and not stream.repair_requested
    stream.latest = object()
    route.get.side_effect = ['PSA', 'TRANS1']  # next camera restart
    stream.check_route(repair=True)
    assert stream.latest is None and route.put.call_count == 2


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
