"""Read microscope frames and maintain the calibrated SMI OAV PVA input."""

import math
from pathlib import Path
from threading import Lock
import time
from typing import Literal

import numpy as np
from ophyd import EpicsSignal, EpicsSignalRO
from pydantic import BaseModel, Field
import yaml


class EpicsConfig(BaseModel):
    camera_prefix: str
    cam_suffix: str = "cam1:"
    image_protocol: Literal["ca", "pva"] = "ca"
    image_pv: str = "image1:ArrayData"
    bit_depth: int | None = Field(default=None, ge=1, le=32)
    motors: dict[str, str] = Field(default_factory=dict)
    piezo_motors: dict[str, str] = Field(default_factory=dict)
    stage_motors: dict[str, str] = Field(default_factory=dict)


class Beam(BaseModel):
    center_px: tuple[float, float] | None = None
    width_px: float | None = None
    height_px: float | None = None


class Calibration(BaseModel):
    matrix: tuple[tuple[float, float], tuple[float, float]] | None = None
    huber_matrix: tuple[tuple[float, float], tuple[float, float]] | None = None


class Display(BaseModel):
    display_max_dim: int = Field(default=1280, gt=0)
    motor_units: str = "mm"
    max_grid_points: int = Field(default=100000, gt=0)


class AppConfig(BaseModel):
    epics: EpicsConfig
    beam: Beam = Field(default_factory=Beam)
    calibration: Calibration = Field(default_factory=Calibration)
    ui: Display = Field(default_factory=Display)


def load_config(path):
    return AppConfig.model_validate(yaml.safe_load(Path(path).read_text()))


def stride_for_max_dim(width, height, maximum):
    return max(1, math.ceil(max(width, height) / maximum))


def click_delta(matrix, pixel, center, chi):
    delta = np.linalg.solve(matrix, np.subtract(center, pixel))
    angle = math.radians(-chi)
    c, s = math.cos(angle), math.sin(angle)
    return np.array([[c, -s], [s, c]]) @ delta


def rgb8(array, depth):
    a = np.asarray(array)
    if a.dtype.kind not in "ui" or a.ndim not in (2, 3):
        raise ValueError("Unsupported camera frame")
    if a.dtype != np.uint8:
        a = (a >> max(0, (depth or a.dtype.itemsize * 8) - 8)).astype(np.uint8)
    if a.ndim == 2:
        return np.repeat(a[:, :, None], 3, axis=2)
    for channel_axis in (2, 0, 1):
        if a.shape[channel_axis] == 3:
            return np.ascontiguousarray(np.moveaxis(a, channel_axis, -1))
    raise ValueError("Invalid camera color dimensions")


class CameraStream:
    def __init__(self, cfg):
        self.cfg = cfg
        self.lock = Lock()
        self.latest, self.stamp = None, 0.0
        self.signals = {}
        self.ctx = self.subscription = None
        self.route_lock = Lock()
        self.repair_requested = False
        prefix = cfg.camera_prefix
        self.signal("exposure", prefix + cfg.cam_suffix + "AcquireTime_RBV")
        if cfg.image_protocol == "pva":
            from p4p.client.thread import Context

            if prefix == "XF:12IDC-BI{Cam:SAM}":
                self.signals['route'] = EpicsSignal(prefix + 'Pva1:NDArrayPort', name='oav_pva_input', string=True)
            self.ctx = Context("pva")
            self.subscription = self.ctx.monitor(
                prefix + cfg.image_pv, self.receive, notify_disconnect=True
            )
        else:
            image = prefix + cfg.image_pv
            plugin = image.rsplit(":", 1)[0] + ":"
            self.signal("data", image)
            self.signal("mode", prefix + cfg.cam_suffix + "ColorMode_RBV", string=True)
            for i in range(3):
                self.signal(f"dim{i}", plugin + f"ArraySize{i}_RBV")

    def signal(self, name, pv, **kwargs):
        self.signals[name] = EpicsSignalRO(pv, name=name, auto_monitor=False, **kwargs)

    def get(self, name):
        return self.signals[name].get(use_monitor=False, timeout=1, connection_timeout=1)

    def exposure_readback(self):
        return float(self.get("exposure"))

    def check_route(self, *, repair=False):
        if 'route' not in self.signals:
            return
        with self.route_lock:
            source = self.get('route')
            if source == 'TRANS1':
                self.repair_requested = False
                return
            with self.lock:
                self.latest = None
            if source == 'PSA' and repair and not self.repair_requested:
                self.repair_requested = True
                self.signals['route'].put('TRANS1', wait=True, timeout=2, connection_timeout=1)
                if self.get('route') == 'TRANS1':
                    with self.lock:
                        self.latest = None  # wait for a new image on the corrected route
                    self.repair_requested = False
                    return
            raise ValueError(f'OAV Pva1:NDArrayPort is {source!r}; expected TRANS1. Check camera routing.')

    def receive(self, value):
        frame = None
        if isinstance(value, np.ndarray) and value.size:
            try:
                frame = rgb8(value, self.cfg.bit_depth)
            except ValueError:
                pass  # Discard malformed frames rather than reusing a stale image.
        with self.lock:
            self.latest, self.stamp = frame, time.monotonic()

    def frame_stamp(self):
        with self.lock:
            return self.stamp

    def grab_rgb(self):
        if self.ctx is not None:
            self.check_route(repair=True)
            with self.lock:
                return self.latest
        dims = [int(self.get(f"dim{i}")) for i in range(3)]
        mode = self.get("mode")
        shape = tuple(reversed(dims[:2] if mode == "Mono" else dims))
        array = np.asarray(self.get("data")).reshape(shape)
        if mode in ("RGB1", "RGB2", "RGB3"):
            array = np.moveaxis(array, {"RGB1": 2, "RGB2": 1, "RGB3": 0}[mode], -1)
        return rgb8(array, self.cfg.bit_depth)

    def close(self):
        if self.subscription is not None:
            self.subscription.close()
        if self.ctx is not None:
            self.ctx.close()
        for signal in self.signals.values():
            signal.destroy()
