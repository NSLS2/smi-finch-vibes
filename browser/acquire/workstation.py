"""Workstation monitor with explicitly bound immediate QueueServer controls."""

import asyncio
import json
import math
import time
from urllib.parse import urlsplit
from uuid import uuid4

from PIL import Image
from tornado.httpclient import AsyncHTTPClient, HTTPRequest, HTTPClientError

from .commissioning import Refused, Rejected, idle_blocker
from .queue_controls import available


def summarize(item):
    result = item.get("result") or {}
    return {
        "uid": item.get("item_uid"),
        "name": item.get("name"),
        "outcome": result.get("exit_status"),
        "message": result.get("msg", "")[:2000],
    }


def read_error(exc):
    return f"HTTP {exc.code}" if isinstance(exc, HTTPClientError) else type(exc).__name__


class QueueMonitor:
    """One monitor per workstation process; browser tabs share cached snapshots."""

    def __init__(self, get, controls=None):
        self.get = get
        self.controls = controls
        self.queue_controls = None
        self.state = {
            "mode": "live monitor",
            "connected": False,
            "queue": [],
            "history": [],
            "errors": {},
        }
        self.versions = {}
        self.unavailable = {}

    async def read(self, path):
        if path in self.unavailable:
            raise HTTPClientError(self.unavailable[path])
        try:
            return await self.get(path)
        except HTTPClientError as exc:
            if 400 <= exc.code < 500 and exc.code != 429:
                # Retrying a denied/missing endpoint does not repair credentials or versions.
                self.unavailable[path] = exc.code
            raise

    async def refresh(self):
        state = self.state
        errors = {}
        try:
            status = await self.read("status")
        except (OSError, HTTPClientError, ValueError) as exc:
            state.update(connected=False, idle=False, errors={"status": read_error(exc)})
            return
        blocker = idle_blocker(status)
        state.update(
            queue_actions=available(status),
            stop_pending=status.get("queue_stop_pending"),
            pause_pending=status.get("pause_pending"),
        )
        state.update(
            connected=True,
            worker_open=status.get("worker_environment_exists"),
            autostart=status.get("queue_autostart_enabled"),
            ignore_failures=(status.get("plan_queue_mode") or {}).get("ignore_failures"),
            idle=blocker is None,
            idle_blocker=blocker,
            manager=status.get("manager_state"),
            re=status.get("re_state"),
            environment=status.get("worker_environment_state"),
            count=status.get("items_in_queue"),
            updated=time.time(),
        )
        revision = (status.get("plans_allowed_uid"), status.get("devices_allowed_uid"))
        if self.controls and (self.controls.caps is None or self.versions.get("caps") != revision):
            try:
                await self.controls.discover()
                self.versions["caps"] = revision
            except (OSError, HTTPClientError, KeyError, ValueError) as exc:
                self.controls.caps = None
                errors["capabilities"] = read_error(exc)
        for name, path, version in [
            ("queue", "queue/get", "plan_queue_uid"),
            ("history", "history/get", "plan_history_uid"),
        ]:
            uid = status.get(version)
            if uid and self.versions.get(name) == uid:
                continue
            try:
                data = await self.read(path)
                items = data["items"]
                if name == "history" and self.controls:
                    self.controls.reconcile(items)
                state[name] = [
                    summarize(i)
                    for i in (items[:100] if name == "queue" else reversed(items[-100:]))
                ]
                if name == "queue":
                    running = data.get("running_item") or {}
                    # Bind buttons to the list actually displayed, not a newer status poll.
                    state.update(
                        running=running.get("name"),
                        running_uid=running.get("item_uid"),
                        queue_revision=data.get(version),
                    )
                self.versions[name] = data.get(version)
            except (OSError, HTTPClientError, KeyError, ValueError) as exc:
                errors[name] = read_error(exc)
        state["errors"] = errors


def live_transport(uri, key):
    parts = urlsplit(uri)
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.username
        or parts.password
        or parts.query
        or parts.fragment
        or not key
    ):
        raise ValueError("Configure an HTTPS QueueServer URI and workstation API key")
    root = uri.rstrip("/")
    if not root.endswith("/api"):
        root += "/api"
    client = AsyncHTTPClient(force_instance=True, max_buffer_size=8 * 1024 * 1024)

    async def request(path, body=None):
        request = HTTPRequest(
            f"{root}/{path}",
            headers={"Authorization": f"ApiKey {key}", "Content-Type": "application/json"},
            method="GET" if body is None else "POST",
            body=None if body is None else json.dumps(body),
            follow_redirects=False,
            connect_timeout=2,
            request_timeout=5,
        )
        response = await client.fetch(request)
        data = json.loads(response.body)
        if not isinstance(data, dict):
            raise ValueError("Malformed response")
        if data.get("success") is False:
            reason = str(data.get("msg") or "QueueServer rejected request")
            raise Rejected(reason.replace(key, "[redacted]")[:500])
        return data

    async def get(path):
        return await request(path)

    async def post(path, body):
        try:
            result = await request(path, body)
            if result.get("success") is not True:
                raise ValueError("Missing acknowledgement")
            return result
        except HTTPClientError as exc:
            if exc.code in {400, 401, 403, 404, 405, 422}:
                raise Rejected(f"HTTP {exc.code}: request rejected") from exc
            raise OSError("Manager response unavailable") from exc

    async def immediate(item):
        return await post("queue/item/execute", {"item": item})

    return get, immediate, post, client.close


class LiveCamera:
    def __init__(self, config):
        from .camera import CameraStream, load_config

        self.config = load_config(config)
        cfg = self.config.epics
        self.epics_cfg = cfg
        self.chi_signals = {}
        self.xy_signals = {}
        self.display_size = None
        self.stream = CameraStream(cfg)
        self.pva = cfg.image_protocol.lower() == "pva"

    def exposure_readback(self):
        return self.stream.exposure_readback()

    def close(self):
        self.stream.close()
        for signals in (self.chi_signals, self.xy_signals):
            for signal in signals.values():
                signal.destroy()

    def image(self):
        from .camera import stride_for_max_dim

        rgb = self.stream.grab_rgb()
        if rgb is None or (self.pva and time.monotonic() - self.stream.frame_stamp() > 5):
            self.display_size = None
            return None
        stride = stride_for_max_dim(rgb.shape[1], rgb.shape[0], self.config.ui.display_max_dim)
        image = Image.fromarray(rgb[::stride, ::stride])
        self.display_size = image.size
        return image

    def read_chi(self, stack):
        from ophyd import EpicsSignalRO

        motors = self.epics_cfg.piezo_motors if stack == "piezo" else self.epics_cfg.stage_motors
        if not motors.get("chi"):
            raise ValueError(f"No {stack} chi readback configured")
        if stack not in self.chi_signals:
            self.chi_signals[stack] = EpicsSignalRO(motors["chi"] + ".RBV", name=f"{stack}_chi")
        angle = float(
            self.chi_signals[stack].get(use_monitor=False, timeout=1, connection_timeout=1)
        )
        if not math.isfinite(angle):
            raise ValueError(f"Invalid {stack} chi readback")
        return angle

    def read_xy(self, stack="piezo"):
        from ophyd import EpicsSignalRO

        motors = self.epics_cfg.piezo_motors if stack == "piezo" else self.epics_cfg.stage_motors
        for a in ("x", "y"):
            if (stack, a) not in self.xy_signals:
                pv = motors.get(a)
                if not pv:
                    raise ValueError(f"No {stack} {a} readback configured")
                self.xy_signals[stack, a] = EpicsSignalRO(pv + ".RBV", name=f"{stack}_{a}")
        xy = [
            float(self.xy_signals[stack, a].get(use_monitor=False, timeout=1, connection_timeout=1))
            for a in ("x", "y")
        ]
        if not all(map(math.isfinite, xy)):
            raise ValueError(f"Invalid {stack} XY readback")
        return xy

    def preview(self, stack, x, y, width, height):
        from .camera import click_delta
        from numpy.linalg import LinAlgError

        if self.pva:
            self.stream.check_route()
        if self.display_size != (width, height) or (
            self.pva and time.monotonic() - self.stream.frame_stamp() > 5
        ):
            raise ValueError(
                "Image dimensions changed or frame unavailable; click the current frame"
            )
        if stack not in ("piezo", "huber") or not (0 <= x < width and 0 <= y < height):
            raise ValueError("Invalid stack or image coordinates")
        cfg = self.config
        field = "matrix" if stack == "piezo" else "huber_matrix"
        if getattr(cfg.calibration, field) is None or cfg.beam.center_px is None:
            raise ValueError("No saved calibration matrix or beam center in the selected YAML")
        center = cfg.beam.center_px
        if not (0 <= center[0] < width and 0 <= center[1] < height):
            raise ValueError("Configured beam center is outside this image")
        chi = self.read_chi("huber")
        if stack == "piezo":
            chi += self.read_chi("piezo")
        try:
            dx, dy = click_delta(getattr(cfg.calibration, field), (x, y), center, chi)
        except LinAlgError as exc:
            raise ValueError("Saved matrix is singular") from exc
        if not all(map(math.isfinite, (dx, dy))):
            raise ValueError("Invalid calibration result")
        return dict(
            stack=stack,
            x=x,
            y=y,
            center=center,
            chi=chi,
            dx=float(dx),
            dy=float(dy),
            units=cfg.ui.motor_units if stack == "piezo" else "mm",
        )


class ReviewedXY:
    """At most one current preview per launcher. Only the opaque ID comes back from the UI."""

    def __init__(self, limit):
        if not math.isfinite(limit) or not 0 < limit <= 10000:
            raise ValueError("--click-move-max-um must be in (0, 10000]")
        self.limit = limit
        self.current = None

    async def offer(self, camera, result, size):
        self.current = None
        stack = result['stack']
        if stack not in ('piezo', 'huber'):
            return
        huber = stack == 'huber'
        units = 'mm' if huber else 'µm'
        if result['units'] not in (('mm',) if huber else ('um', 'µm', 'μm')):
            result['move_note'] = f'Preview only: {stack} calibration must use {units}'
            return
        dx, dy = result["dx"], result["dy"]
        limit = self.limit / 1000 if huber else self.limit
        if max(abs(dx), abs(dy)) > limit:
            result["move_note"] = f"Preview exceeds the {limit:g} {units} per-axis limit"
            return
        x0, y0 = await asyncio.to_thread(camera.read_xy, stack)
        token = str(uuid4())
        self.current = (token, time.monotonic(), size, dict(result), [x0, y0, dx, dy])
        result.update(move_id=token, origin=[x0, y0], target=[x0 + dx, y0 + dy])

    async def commit(self, camera, controls, token):
        entry = self.current
        if not entry or token != entry[0]:
            raise Refused("Preview replaced or already used; click the current frame")
        self.current = None  # consume before any await; never replay on timeout
        _, stamp, size, p, args = entry
        if time.monotonic() - stamp > 30:
            raise Refused("Preview expired; click again")
        stack = p['stack']
        latest = await asyncio.to_thread(camera.preview, stack, p["x"], p["y"], *size)
        if not math.isclose(latest["chi"], p["chi"], abs_tol=0.001, rel_tol=0):
            raise Refused("Chi changed since preview; click again")
        return await controls.submit_named(
            f"move_{stack}_xy", args, value=f"ΔX {args[2]:+.4f}, ΔY {args[3]:+.4f} {'mm' if stack == 'huber' else 'µm'}"
        )
