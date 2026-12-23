"""Acquire resources hosted by the authenticated local-browser application."""

import asyncio
from contextlib import ExitStack
from functools import partial
from io import BytesIO
import math
import os
from pathlib import Path
import time

from fastapi import HTTPException
from fastapi.responses import Response
from tornado.httpclient import HTTPClientError

from .bookmark_view import BookmarkView, validate_request
from .commissioning import Commissioning, Refused, Rejected
from .queue_controls import QueueControls
from .readbacks import microscope_status
from .workstation import LiveCamera, QueueMonitor, ReviewedXY, live_transport


class Acquisition:
    def __init__(self, backend, options):
        self.backend = backend
        self.options = options
        self.add_batch = None
        self.cleanup = ExitStack()
        self.camera = self.bookmarks = None
        self.camera_timeout = None
        self.cleanup.callback(self.close_camera)
        self.review = (
            ReviewedXY(options["click_move_max_um"])
            if options.get("click_move_max_um")
            else None
        )
        self.state_lock = asyncio.Lock()
        self.frame_lock = asyncio.Lock()
        self.telemetry_lock = asyncio.Lock()
        self.telemetry = None
        self.telemetry_time = -math.inf
        self.frame_time = self.state_time = -math.inf
        self.state_interval = 0.8
        self.frame = self.exposure = None
        self.exposure_time = 0.0

    @classmethod
    def live(cls, uri, key, options):
        get, immediate, post, close = live_transport(uri, key)
        backend = QueueMonitor(get)
        try:
            backend.controls = Commissioning(
                backend.read,
                immediate,
                exposure=options.get("exposure_device"),
                axis=options.get("jog_axis"),
                step=options.get("jog_step"),
                units=options.get("jog_units"),
                piezo_jogs=options.get("piezo_jogs"),
                huber_jogs=options.get("huber_jogs"),
                angular_step=options.get("angular_step_deg"),
            )
            if options.get("queue_controls"):
                backend.queue_controls = QueueControls(backend.read, post, backend.controls)
            service = cls(backend, options)
            service.add_batch = partial(post, "queue/item/add/batch")
        except Exception:
            close()
            raise
        service.cleanup.callback(close)
        return service

    def get_camera(self):
        if self.camera is None:
            path = Path(
                self.options.get("live_camera_config")
                or os.environ.get("BEAM_IMAGE_CONFIG")
                or Path.home() / "smi-acquire/config/microscope.local.yaml"
            ).expanduser()
            if not path.is_file():
                raise HTTPException(
                    503, "Select a microscope YAML with local-browser --live-camera-config PATH."
                )
            self.camera = LiveCamera(path)
        if self.camera_timeout:
            self.camera_timeout.cancel()
        self.camera_timeout = asyncio.get_running_loop().call_later(30, self.close_camera)
        return self.camera

    def close_camera(self):
        if self.camera_timeout:
            self.camera_timeout.cancel()
            self.camera_timeout = None
        if self.camera is not None:
            self.camera.close()
            self.camera = self.frame = self.exposure = None
            self.frame_time = -math.inf
            if self.review:
                self.review.current = None

    async def get(self, resource, params):
        backend, ctrl = self.backend, self.backend.controls
        if resource == "microscope-status":
            async with self.telemetry_lock:
                if time.monotonic() - self.telemetry_time >= 1:
                    self.telemetry = await asyncio.to_thread(microscope_status, self.get_camera())
                    self.telemetry_time = time.monotonic()
                return self.telemetry
        if resource == "state":
            async with self.state_lock:
                if time.monotonic() - self.state_time >= self.state_interval:
                    await backend.refresh()
                    self.state_interval = (
                        min(30.0, self.state_interval * 2) if backend.state["errors"] else 0.8
                    )
                    if self.camera is not None and time.monotonic() - self.frame_time < 5:
                        try:
                            self.exposure = await asyncio.to_thread(self.camera.exposure_readback)
                            if not math.isfinite(self.exposure):
                                self.exposure = None
                            self.exposure_time = time.monotonic()
                        except (TimeoutError, RuntimeError, TypeError, ValueError):
                            self.exposure = None
                    self.state_time = time.monotonic()
                rbv = self.exposure if time.monotonic() - self.exposure_time < 4 else None
                return dict(
                    backend.state,
                    capabilities=ctrl.caps,
                    command=ctrl.command,
                    exposure_rbv=rbv,
                    confirmation=ctrl.exposure_confirmation(rbv, self.exposure_time),
                    click_move_enabled=self.review is not None,
                    bookmarks_enabled=bool(self.options.get("bookmarks")),
                    bookmark_goto_max_um=self.options.get("bookmark_goto_max_um"),
                    queue_enabled=bool(backend.queue_controls),
                    queue_message=backend.queue_controls.message if backend.queue_controls else "",
                )
        if resource == "bookmarks":  # browsing is read-only; edits/recall still require opt-in
            if self.bookmarks is None:
                self.bookmarks, close = BookmarkView.live()
                self.cleanup.callback(close)
            return await asyncio.to_thread(
                self.bookmarks.page, params.get("holder"), int(params.get("offset", 0))
            )
        if resource == "frame":
            async with self.frame_lock:
                if time.monotonic() - self.frame_time >= 0.25:
                    camera = self.get_camera()

                    def encode():
                        img = camera.image()
                        if img is not None:
                            out = BytesIO()
                            img.save(out, format="JPEG", quality=80)
                            return out.getvalue()

                    self.frame = await asyncio.to_thread(encode)
                    self.frame_time = time.monotonic()
                if not self.frame:
                    raise HTTPException(503, "Waiting for a fresh camera frame.")
                return Response(
                    self.frame, media_type="image/jpeg", headers={"Cache-Control": "no-store"}
                )
        if resource in ("click-preview", "scan-center"):
            camera = self.get_camera()
            size = int(params["width"]), int(params["height"])
            result = await asyncio.to_thread(
                camera.preview, params["stack"], float(params["x"]), float(params["y"]), *size
            )
            if resource == "scan-center":
                if result["stack"] != "piezo" or result["units"] not in ("µm", "μm", "um"):
                    raise ValueError(
                        "Scan placement requires the piezo calibration in micrometres."
                    )
                x, y = await asyncio.to_thread(camera.read_xy)
                return {"xy": [x + result["dx"], y + result["dy"]]}
            if self.review:
                await self.review.offer(camera, result, size)
            return result
        if resource == "piezo-xy" and self.review:
            return {"xy": await asyncio.to_thread(self.get_camera().read_xy)}
        raise HTTPException(404, "Acquire resource unavailable.")

    async def post(self, resource, body):
        backend, ctrl = self.backend, self.backend.controls
        if resource == "queue-samples":
            cap = self.options.get("bookmark_goto_max_um")
            if not self.options.get("bookmarks") or not cap or self.add_batch is None:
                raise Refused("Bounded bookmark recall is not enabled.")
            items = body.get("items")
            if (
                not isinstance(items, list)
                or not 2 <= len(items) <= 2 * BookmarkView.PAGE
                or len(items) % 2
            ):
                raise Refused("Expected one recall and measurement for each selected sample.")
            for recall, measurement in zip(items[::2], items[1::2]):
                if (
                    not isinstance(recall, dict)
                    or set(recall) != {"name", "args", "item_type"}
                    or recall["item_type"] != "plan"
                    or recall["name"] != "load_sample"
                    or not isinstance(recall["args"], list)
                    or len(recall["args"]) != 4
                    or recall["args"][3] != cap
                ):
                    raise Refused("Recall must use the configured per-axis travel limit.")
                holder, sample, updated, _ = recall["args"]
                validate_request(
                    dict(op="goto", holder_id=holder, sample_id=sample, updated=updated)
                )
                if (
                    not isinstance(measurement, dict)
                    or measurement.get("item_type") != "plan"
                    or measurement.get("name") not in ("scan", "grid_scan", "count")
                ):
                    raise Refused("Expected a line scan, grid scan or count after recall.")
            status = await backend.read("status")
            if (status.get("plan_queue_mode") or {}).get("ignore_failures") is not False:
                raise Refused("Sample scans require a queue that stops on failed recall.")
            return await self.add_batch({"items": items, "pos": "back"})
        if resource == "queue-action" and backend.queue_controls:
            return {"message": await backend.queue_controls.run(body["action"], body["expected"])}
        if resource == "click-move" and self.review:
            if set(body) != {"move_id"}:
                raise ValueError("Submit only the current preview ID")
            return await self.review.commit(self.get_camera(), ctrl, body["move_id"])
        if resource == "bookmark" and self.options.get("bookmarks"):
            spec = validate_request(body)
            if spec["op"] == "goto":
                cap = self.options.get("bookmark_goto_max_um")
                if not cap:
                    raise Refused("Bookmark motion was not enabled at launch")
                return await ctrl.submit_named(
                    "load_sample",
                    [spec["holder_id"], spec["sample_id"], spec["updated"], cap],
                    value="goto piezo XYZ",
                )
            return await ctrl.submit_named("edit_sample_bookmark", [spec], value=spec["op"])
        if resource in ("jog", "exposure"):
            rbv = self.exposure if time.monotonic() - self.exposure_time < 4 else None
            return await ctrl.submit(
                resource, body["value"], jog_device=body.get("device"), exposure_rbv=rbv
            )
        raise HTTPException(405, "Acquire action not enabled.")


def acquire_error(exc):
    if isinstance(exc, (Refused, Rejected, ValueError)):
        return HTTPException(409, str(exc)[:500])
    if isinstance(exc, (KeyError, TypeError, OverflowError)):
        return HTTPException(400, "Invalid or missing Acquire parameter.")
    if isinstance(exc, HTTPClientError):
        return HTTPException(
            503, f"QueueServer HTTP {exc.code}; check the worker and queue history."
        )
    return HTTPException(
        503, "Acquisition resource unavailable; check configuration, readbacks and queue history."
    )
