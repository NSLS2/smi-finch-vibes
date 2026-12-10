"""Read-only SMI microscope telemetry, independent of the worker's command history."""

import math
from time import time

from epics import ca, caget_many


def number(raw):
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def microscope_status(camera):
    cfg = camera.config
    # Actual position enums, not command PVs. Foil 'Open' means inserted at SMI.
    pvs = {"shutter": "XF:12IDA-PPS:2{PSh}Pos-Sts", "bragg": "XF:12ID:m65.RBV"}
    labels = [f"{bank}_{foil}" for bank in (1, 2) for foil in range(1, 13)]
    for label in labels:
        pvs[label] = "XF:12IDC-OP:2{Fltr:" + label.replace("_", "-") + "}Pos-Sts"
    for name, motors in [
        ("piezo", cfg.epics.piezo_motors or cfg.epics.motors),
        ("stage", cfg.epics.stage_motors),
    ]:
        for axis in ("x", "y", "z", "chi"):
            if axis in motors:
                pvs[f"{name}_{axis}"] = motors[axis] + ".RBV"
    # FastAPI dispatches this read through a thread pool. Use the same CA
    # context across polls so the threads reuse the established channels.
    ca.use_initial_context()
    readings = dict(
        zip(
            pvs,
            caget_many(
                list(pvs.values()), as_string=True, count=1, connection_timeout=0.7, timeout=0.15
            ),
            strict=True,
        )
    )
    pose = {
        name: number(raw) for name, raw in readings.items() if name.startswith(("piezo_", "stage_"))
    }
    bragg = number(readings["bragg"])
    factor = None
    if (
        bragg is not None
        and 0 < bragg < 90
        and all(readings[k] in ("Open", "Not Open") for k in labels)
    ):
        # Same inverse Bragg law and measured foil tables as the live SMI profile.
        energy = 12398.42 / (2 * 3.1293 * math.sin(math.radians(bragg)))
        try:
            from smi_beamline.devices import attenuator_data as tables
        except ImportError:
            pass  # The worker profile's calibration is not installed on this workstation.
        else:
            if tables.ENERGY_MIN_EV <= energy <= tables.ENERGY_MAX_EV:
                factor = number(
                    tables.attenuation_factor([k for k in labels if readings[k] == "Open"], energy)
                )
    return dict(
        shutter=readings["shutter"] or "Unknown",
        attenuation=factor,
        pose=pose,
        center=cfg.beam.center_px,
        beam_size=[cfg.beam.width_px, cfg.beam.height_px],
        matrix=cfg.calibration.matrix,
        units=cfg.ui.motor_units,
        size=camera.display_size,
        max_points=cfg.ui.max_grid_points,
        timestamp=time(),
    )
