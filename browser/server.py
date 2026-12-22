"""Single-user loopback API. All scientific state and Tiled credentials stay in Python."""

import hmac
import os
import threading
from collections import OrderedDict
from contextlib import contextmanager
from time import monotonic
from concurrent.futures import CancelledError
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import ZipFile

from fastapi import FastAPI, Body, Depends, Header, HTTPException
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    StreamingResponse,
)
from starlette.background import BackgroundTask
from smi_browser import auth, nsls2api
from smi_browser.models.roi import roi_slices
from smi_browser.config import RECENT_CYCLES, DEFAULT_CYCLE
from reduction_backend import SmiTiledBackend
from smi_browser.data.masks import (
    default_mask_path_for,
    classify_detector_field,
    normalized_mask_to_xs_ys,
    xs_ys_to_normalized_mask,
)
from smi_tiled.defaults import load_mask_polygons

import science as sci
import published
import derived_logbook

ROOT = Path(__file__).resolve().parent
PAGESIZE = 25


class Workstation:
    def __init__(self, backend=None):
        self.backend = backend or SmiTiledBackend()
        self.preview = None
        self.history = set()
        self.catalog = None
        self.browse_runs = OrderedDict()
        self.results = {}
        self.workflow_result = None
        self.lock = threading.RLock()
        self.cancel = threading.Event()
        self.job = {"state": "idle"}

    def cat(self):
        if self.catalog is None:
            self.catalog = sci.tb.connect()
        return self.catalog

    def browse(self, uid, fresh=False):
        if not fresh and uid in self.browse_runs:
            self.browse_runs.move_to_end(uid)
            return self.browse_runs[uid]
        run = self.cat()[uid]
        browse = sci.BrowseRun(run)
        self.browse_runs.pop(uid, None)
        if (run.metadata.get("stop") or {}).get("exit_status") and not fresh:
            if len(self.browse_runs) >= 32:
                self.browse_runs.popitem(last=False)
            self.browse_runs[uid] = browse
        return browse

    def reset(self):
        self.browse_runs.clear()
        if self.catalog is not None:
            self.catalog.context.close()
        self.catalog = None
        self.results.clear()
        self.workflow_result = None
        self.preview = None
        self.history.clear()

    def restore(self, uid):
        if uid not in self.results:
            self.cat()[uid]  # verify current catalog access before serving stored data
            result, params = self.backend.restore(uid)
            if result is not None:
                self.keep(uid, result, params)
        return self.results.get(uid)

    def keep(self, uid, result, params):
        self.results.pop(uid, None)
        if len(self.results) >= 32:
            self.results.pop(next(iter(self.results)))
        self.results[uid] = (result, params)

    def start(self, label, work):
        if self.job["state"] == "running":
            raise ValueError("Finish or cancel the current job first")
        self.cancel = threading.Event()
        self.started = monotonic()
        self.job = {"state": "running", "label": label, "stages": []}

        def progress(stage, current, total):
            if self.cancel.is_set():
                raise CancelledError()
            with self.lock:
                if stage != self.job.get('stage'):
                    stages = self.job['stages']
                    stages.append(dict(stage=stage, seconds=round(monotonic() - self.started, 1)))
                    del stages[:-32]
                self.job.update(stage=stage, current=current, total=total)

        def run():
            try:
                value = work(progress)
                outcome = dict(state="complete", result=value)
            except CancelledError:
                outcome = dict(state="cancelled")
            except Exception as exc:
                outcome = dict(state="failed", error=public_error(exc))
            with self.lock:
                self.job.update(**outcome, elapsed=round(monotonic() - self.started, 1))

        threading.Thread(target=run, daemon=True, name="smi-analysis").start()
        return self.job.copy()

    def dispatch(self, action, data):
        if action == 'derived-logbook':
            return derived_logbook.browse(self.cat(), data.get('path', []), data.get('page', 0))
        if action in ('workflow', 'workflow-preview', 'workflow-download', 'workflow-profile'):
            return self.workflow_action(action, data)
        if action in (
            "baselines",
            "metadata-list",
            "overlay",
            "scalar-overlay",
            "collection-summary",
            "map-comparison",
            "grid-context",
        ):
            return self.compare_runs(action, data)
        if action in (
            "session",
            "login",
            "logout",
            "cycles",
            "proposals",
            "projects",
            "search",
            "count",
            "suggest",
            "matches",
        ):
            return self.catalog_action(action, data)
        if action in ("reduce", "export", "collection-export", "export-preview"):
            return self.batch_action(action, data)
        if action == "job":
            if self.job['state'] == 'running':
                return dict(self.job, elapsed=round(monotonic() - self.started, 1), cancelling=self.cancel.is_set())
            return self.job.copy()
        if action == "clear-history":
            if self.job["state"] == "running":
                raise ValueError("Wait for the current job before clearing history")
            self.history.clear()
            return {}
        if action in ("cache-info", "clear-cache"):
            from smi_browser.cache import cache_root, disk_cache_info, clear_disk_cache

            if action == "clear-cache":
                if self.job["state"] == "running" or data.get("confirm") is not True:
                    raise ValueError(
                        "Confirm cache clearing while the workstation is idle"
                    )
                if data.get("scope") == "geometry":
                    self.backend.clear_geometry_cache()
                elif data.get("scope") == "disk":
                    own = (
                        Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
                        / "smi-browser-finch"
                        / "scans"
                    )
                    if (
                        cache_root() != own
                        or cache_root().resolve() != own.resolve()
                        or own.is_symlink()
                    ):
                        raise ValueError(
                            "Clearing is only enabled for the Finch launcher cache"
                        )
                    cleared = clear_disk_cache()
                    self.results.clear()
                    self.history.clear()
                    if cleared["errors"]:
                        raise ValueError("Some cache entries could not be removed")
                else:
                    raise ValueError("Unknown cache scope")
            return dict(
                disk=disk_cache_info(), geometry=self.backend.geometry_cache_info()
            )
        if action == "cancel":
            self.cancel.set()
            return {}
        if action == 'result-profile':
            stored = self.restore(sci.key(data['uid']))
            if not stored:
                raise ValueError('Process this scan first')
            return self.backend.profile(stored[0], data)
        if action == "unlock":
            return {}
        if action == "fit":
            return sci.curve_fit_data(data["x"], data["y"], data["model"])
        if action == "fit-series":
            fits = {}
            for name, signal in data["signals"].items():
                try:
                    fits[name] = sci.curve_fit_data(data["x"], signal, data["model"])
                except (ValueError, RuntimeError) as exc:
                    fits[name] = dict(error=public_error(exc))
            return fits
        if action == "composite":
            from smi_browser.figures.peakmap_composite import (
                compose_rgb,
                auto_gain_factor,
            )
            import numpy as np

            x = np.asarray(data["x"], dtype=float)
            y = np.asarray(data["y"], dtype=float) if data.get("y") else None
            lo, hi = float(data.get("low", 2)), float(data.get("high", 99))
            if not 0 <= lo < hi <= 100:
                raise ValueError("Enter increasing percentiles between 0 and 100")
            channels = data["channels"]
            if data.get("normalize"):
                factor = auto_gain_factor(channels, x, y, lo, hi)
                channels = [dict(c, gain=c["gain"] * factor) for c in channels]
            comp = compose_rgb(channels, x, y, lo, hi)
            return dict(
                rgb=(np.clip(comp.rgb, 0, 1) * 255).astype("uint8"),
                x=comp.xs,
                y=comp.ys
                if comp.gridded
                else (
                    y[np.argsort(x)]
                    if y is not None and comp.xs.size == x.size
                    else np.zeros(comp.xs.size)
                ),
                gridded=comp.gridded,
            )
        if action in (
            'published-revisions', 'published-products', 'products', 'frame-curves',
            'analysis-axes', 'analyze', 'calibrate', 'metadata', 'live', 'baseline',
            'scalars', 'dynamic-mask', 'mask', 'mask-edit', 'profile', 'frame', 'roi', 'save-rois',
        ):
            return self.run_action(action, data)
        raise HTTPException(404, 'Unknown analysis action')

    def compare_runs(self, action, data):
        uids = selected_uids(data)
        out = {}
        for i, uid in enumerate(uids):
            if i:
                sci.sleep(0.1)
            if action == "grid-context":
                browse = self.browse(uid)
                run = browse.run
                stream = sci.key(data["stream"])
                if stream not in sci.tb.stream_names(run):
                    out[uid] = dict(count=0, labels=[])
                    continue
                label = data["label"]
                df, fields = sci.scalar_frame(run, stream, uid, browse)
                shape = fields.get(data["field"])
                out[uid] = dict(
                    count=shape[0] if shape else 0,
                    labels=df[label].values if label in df else [],
                )
            elif action == "collection-summary":
                run = self.cat()[uid]
                start = run.metadata.get("start", {})
                stored = self.restore(uid)
                out[uid] = {
                    k: v for k, v in start.items() if isinstance(v, (str, float, int))
                }
                out[uid]["detectors"] = ", ".join(start.get("detectors") or [])
                if stored:
                    result, params = stored
                    out[uid]["geometry"] = params.get("geometry", "")
                    axes = self.backend.axes(result, run, uid)
                    out[uid].update(
                        {f"scalar:{k}": v for k, v in axes.median().items()}
                    )
                for row in sci.baseline(run):
                    if row["source"] == "baseline" and isinstance(
                        row["before"], (str, float, int)
                    ):
                        out[uid]["baseline:" + row["field"]] = row["before"]
            elif action == "map-comparison":
                stored = self.restore(uid)
                if stored:
                    out[uid] = self.backend.map_preview(stored[0])
            elif action == "overlay":
                result = self.restore(uid)
                curve = self.backend.curve(result[0]) if result else None
                if curve is not None:
                    if data.get("summary_axes"):
                        axes = self.backend.axes(result[0], self.cat()[uid], uid)
                        curve["axes"] = axes.median().to_dict()
                    out[uid] = curve
            elif action == "metadata-list":
                out[uid] = dict(self.browse(uid).run.metadata)
            elif action == "scalar-overlay":
                browse = self.browse(uid)
                df, _ = sci.scalar_frame(
                    browse.run, sci.key(data["stream"]), uid, browse
                )
                if data["x"] in df and data["y"] in df:
                    out[uid] = dict(x=df[data["x"]].values, y=df[data["y"]].values)
                    for field in data.get("extra", []):
                        if field in df:
                            out[f"{uid} · {field}"] = dict(
                                x=df[data["x"]].values, y=df[field].values
                            )
            else:
                out[uid] = sci.baseline(self.browse(uid).run)
        return out

    def workflow_action(self, action, data):
        uids = selected_uids(data)
        technique = data['technique']
        if action == 'workflow':
            settings = data.get('settings', {})

            def work(progress):
                runs = []
                for i, uid in enumerate(uids):
                    progress('Resolving scans', i, len(uids))
                    with self.lock:
                        run = self.browse(uid).run
                        if not (run.metadata.get('start') or {}).get('uid'):
                            raise ValueError(
                                f'Cannot reduce {uid}: Tiled run metadata is missing start.uid.'
                            )
                        runs.append(run)
                progress('Reducing ' + technique.upper(), 0, None)
                ds = self.backend.workflow(runs, technique, settings, self.cat(), progress)
                with self.lock:
                    progress('Preparing products', 1, 1)
                    self.workflow_result = (uids, technique, settings, ds, uuid4().hex)
                return {'technique': technique, 'scans': len(uids), 'dimensions': dict(ds.sizes), 'products': list(ds.data_vars)}

            job = self.start('Technique reduction', work)
            self.workflow_result = None
            return job
        if not self.workflow_result or self.workflow_result[:2] != (uids, technique):
            if action == 'workflow-preview':
                return None
            raise ValueError('Process this selection first')
        _, _, settings, ds, version = self.workflow_result
        if action == 'workflow-preview':
            return dict(self.backend.workflow_preview(ds, technique, data.get('name'), int(data.get('index', 0))),
                        settings=settings, version=version)
        if version != data.get('version'):
            raise ValueError('Results changed; refresh before downloading')
        if action == 'workflow-profile':
            return self.backend.workflow_profile(ds, technique, data)
        folder = TemporaryDirectory()
        path = Path(folder.name) / 'dataset.npz'
        try:
            self.backend.workflow_export(ds, path)
            return FileResponse(path, filename='dataset.npz', background=BackgroundTask(folder.cleanup))
        except Exception:
            folder.cleanup()
            raise

    def catalog_action(self, action, data):
        if action == "session":
            return {
                **self.backend.configuration(),
                "user": auth.tiled_whoami(sci.tb.TILED_URI),
            }
        if action == "login":
            if self.job["state"] == "running":
                raise ValueError("A job is already running")
            login = auth.begin_login(sci.tb.TILED_URI)

            def finish(_):
                try:
                    tokens, user = auth.poll_login(login, self.cancel)
                    with self.lock:
                        if self.cancel.is_set():
                            raise CancelledError()
                        auth.remember_login(login, tokens)
                        self.reset()
                    return user
                finally:
                    login.close()

            self.start("Sign in", finish)
            return dict(url=login.verification_uri, code=login.user_code)
        if action == "logout":
            if self.job["state"] == "running":
                raise ValueError("Cancel the active job before logging out")
            self.reset()
            auth.tiled_logout(sci.tb.TILED_URI)
            self.job = {"state": "idle"}
            return {}
        if action == "cycles":
            reachable = nsls2api.api_reachable()
            cycles = nsls2api.fetch_cycles() if reachable else []
            current = nsls2api.fetch_current_cycle() if cycles else DEFAULT_CYCLE
            options = sorted(
                set(cycles or RECENT_CYCLES) - {"commissioning"}, reverse=True
            ) + ["commissioning"]
            return dict(
                options=options,
                current=current if current in options else options[0],
                facility=bool(cycles),
            )
        if action == "proposals":
            user = auth.tiled_whoami(sci.tb.TILED_URI)
            if not user:
                raise ValueError("Sign in to list proposals")
            cycle = data.get("cycle") or None
            if not data.get("facility", True):
                proposals = nsls2api.proposals_from_tiled(self.cat(), cycle)
            elif data.get("all") and cycle:
                proposals = nsls2api.build_cycle_proposal_list(cycle, max_workers=2)
            else:
                proposals = nsls2api.build_proposal_list(user, cycle)
            return [
                dict(label=p.display_label, session=p.data_session) for p in proposals
            ]
        if action == "projects":
            return (
                sci.tb.distinct_values(
                    self.cat(),
                    key="project_name",
                    unified_filters=[
                        ("exact", "data_session", sci.key(data["session"])),
                        *(
                            [("exact", "cycle", sci.key(data["cycle"]))]
                            if data.get("cycle")
                            else []
                        ),
                    ],
                    counts=True,
                    size_limit=0,
                )
                or []
            )
        if action in ("search", "count", "suggest", "matches"):
            filters = data.get("filters", [])
            if len(filters) > 24 or any(
                len(f) != 3
                or f[0] not in ("like", "exact", "contains", "anywhere")
                or not all(isinstance(v, str) for v in f)
                for f in filters
            ):
                raise ValueError("Invalid search filters")
            if action == "count":
                return sci.tb.count_fast(self.cat(), filters)
            if action == "suggest":
                values = sci.tb.distinct_values(
                    self.cat(),
                    key=sci.key(data["field"]),
                    unified_filters=filters,
                    counts=True,
                )
                if values is None:
                    raise ValueError("Narrow the search before requesting values")
                return values
            if action == "matches":
                return sci.tb.fetch_uids_fast(
                    self.cat(), filters, max_uids=max(1, min(32, int(data["limit"])))
                )
            page = max(0, int(data.get("page", 0)))
            rows, total = sci.tb.fetch_page_fast(
                self.cat(), filters, offset=page * PAGESIZE, limit=PAGESIZE
            )
            return dict(rows=rows, total=total)

    def batch_action(self, action, data):
        uids = selected_uids(data)
        if action == "export-preview":
            options = export_options(data)
            _, target = sci.proposal_location(self.cat(), uids, options["subdirectory"])
            token = uuid4().hex
            self.preview = (token, monotonic() + 600, uids, options, target)
            return dict(
                directory=str(target),
                confirmation=token,
                uids=uids,
                pattern="smi-<unique id>",
            )
        destination = None
        if data.get("directory") or data.get("confirmation"):
            options = export_options(data)
            if bool(options["combined"]) != (action == "collection-export"):
                raise ValueError("Preview the chosen export type again")
            _, destination = sci.proposal_location(
                self.cat(), uids, options["subdirectory"]
            )
            preview = self.preview
            if (
                not preview
                or preview[0] != data.get("confirmation")
                or preview[1] < monotonic()
                or preview[2:] != (uids, options, destination)
                or str(destination) != data.get("directory")
            ):
                raise ValueError(
                    "Preview these scans, formats and destination again before writing"
                )
            self.preview = None
        if action == "reduce":

            def reduce_all(progress):
                done, failures, skipped = [], {}, []
                for i, uid in enumerate(uids):
                    if i and self.cancel.wait(0.1):
                        raise CancelledError()
                    progress(f"Scan {i + 1}/{len(uids)}", 0, 1)
                    if (
                        data.get("skip_processed") and uid in self.history
                    ) or uid in data.get("exclude", []):
                        skipped.append(uid)
                        continue
                    try:
                        result = self.backend.reduce(
                            uid, data["geometry"], data["settings"], progress
                        )
                    except CancelledError:
                        raise
                    except Exception as exc:
                        failures[uid] = public_error(exc)
                        if len(uids) == 1:
                            raise
                        continue
                    with self.lock:
                        if self.cancel.is_set():
                            raise CancelledError()
                        params = dict(data["settings"], geometry=data["geometry"])
                        self.backend.save(uid, result, params)
                        self.keep(uid, result, params)
                        self.history.add(uid)
                        done.append(uid)
                if destination and done:
                    progress("Exporting completed scans", 0, len(done))
                    try:
                        written = self.export_files("export", data, done, destination)
                    except Exception as exc:
                        written = {"export_error": public_error(exc)}
                    return dict(
                        done=done,
                        failures=failures,
                        skipped=skipped,
                        stage=data.get("stage", False),
                        **written,
                    )
                if skipped or failures or "stage" in data:
                    return dict(
                        done=done,
                        failures=failures,
                        skipped=skipped,
                        stage=data.get("stage", False),
                    )
                return done

            return self.start("Reduction", reduce_all)
        if self.job["state"] == "running":
            raise ValueError("Wait for the active job before exporting")
        return self.export_files(action, data, uids, destination)

    def export_files(self, action, data, uids, destination):
        folder = TemporaryDirectory(prefix="smi-browser-export-")
        path = Path(folder.name) / "smi-scans.zip"
        try:
            results = {
                uid: pair for uid in uids if (pair := self.restore(uid)) is not None
            }
            self.backend.export(
                path,
                self.cat(),
                uids,
                sci.key(data.get("stream", "primary")),
                results,
                set(data["formats"]),
                action == "collection-export",
                data.get("labels"),
                settings=data.get("output", {}),
            )
            if destination:
                base, target = sci.proposal_location(
                    self.cat(), uids, data.get("subdirectory", "")
                )
                if target != destination:
                    raise ValueError("Destination changed; preview it again")
                name = "smi-" + uuid4().hex
                with open_export_directory(base, target) as parent:
                    with TemporaryDirectory(dir=parent, prefix=".finch-export-") as tmp:
                        with ZipFile(path) as archive:
                            archive.extractall(tmp)
                        Path(tmp).rename(parent / name)
                folder.cleanup()
                return {"directory": str(target / name)}
        except Exception:
            folder.cleanup()
            raise
        return FileResponse(
            path, filename=path.name, background=BackgroundTask(folder.cleanup)
        )

    def run_action(self, action, data):
        uid = sci.key(data["uid"])
        if action == 'published-revisions':
            return published.revisions(self.cat(), uid)
        if action == 'published-products':
            return published.products(self.cat(), uid, data['group'], data['revision'], data.get('frame'))
        if action == "products":
            if not self.restore(uid):
                raise ValueError("Process this scan first")
            result, params = self.results[uid]
            return dict(
                **self.backend.products(result, data.get("frame")),
                parameters=params,
            )
        if action in ("frame-curves", "analysis-axes", "analyze"):
            stored = self.restore(uid)
            if not stored:
                raise ValueError("Process the scan first")
            result, params = stored
            if action in ("frame-curves", "analysis-axes"):
                axes = self.backend.axes(result, self.cat()[uid], uid)
                if action == "analysis-axes":
                    return dict(columns=axes.to_dict("list"))
                return self.backend.frame_curves(
                    result, axes, max(0, int(data.get("offset", 0))), 32
                )
            settings = {k: data[k] for k in ("line_cuts", "peak_fits") if k in data}

            def analyze(progress):
                updated = self.backend.analyze(
                    uid, result, settings, self.cancel, progress
                )
                with self.lock:
                    if self.cancel.is_set():
                        raise CancelledError()
                    if "peak_fits" in settings:
                        self.backend.save_fits(uid, updated)
                    self.keep(uid, updated, {**params, **settings})
                return uid

            return self.start("Analyze reduced data", analyze)
        if action == "calibrate":
            if not self.restore(uid):
                raise ValueError("Process this scan first")
            return self.backend.calibrate(self.results[uid][0], **data["settings"])
        if action == "metadata":
            # A new selection or explicit Refresh revalidates the run and its structure.
            self.browse_runs.pop(uid, None)
        browse = self.browse(uid, fresh=action == "live" or bool(data.get("live")))
        run = browse.run
        if action == "live":
            from live import events

            return StreamingResponse(
                events(self.cat(), uid, run),
                media_type="application/x-ndjson",
                headers={"Cache-Control": "no-store"},
            )
        stream = sci.key(data.get("stream", "primary"))
        if action == "metadata":
            return dict(metadata=dict(run.metadata), streams=sci.tb.stream_names(run))
        if action == "baseline":
            return sci.baseline(run)
        if action == "scalars":
            frame, images = sci.scalar_frame(run, stream, uid, browse)
            return dict(
                columns=frame.to_dict("list"),
                images=images,
                rois={
                    k: v["rois"]
                    for k, v in sci.ScanCache(uid).read_rois(stream).items()
                },
            )
        field = sci.key(data["field"])
        if action == "dynamic-mask":
            from smi_tiled import mask_for_frame

            detector = classify_detector_field(field)
            if not detector or stream != "primary":
                raise ValueError(
                    "Calculated mask preview needs a primary SAXS or WAXS detector"
                )
            shape = sci.node_shape(browse.detector(stream, field))
            index = int(data["index"])
            if not 0 <= index < shape[0]:
                raise ValueError("Frame outside this stream")
            mask = mask_for_frame(
                run,
                index,
                detector,
                raw_shape=tuple(shape[-2:]),
                orient_for_display=True,
            )
            return sci.image_data(mask)
        if action in ("mask", "mask-edit"):
            detector = classify_detector_field(field)
            if not detector:
                raise ValueError("This field is not an SMI SAXS or WAXS detector")
            shape = sci.node_shape(browse.detector(stream, field))[-2:]
            if action == "mask-edit":
                polygons = data["polygons"]
                mask = xs_ys_to_normalized_mask(
                    [p["x"] for p in polygons],
                    [p["y"] for p in polygons],
                    [p["name"] for p in polygons],
                    [p["kind"] for p in polygons],
                    field,
                    shape,
                )
            else:
                mask = data.get("mask") or load_mask_polygons(
                    default_mask_path_for(detector)
                )
            xs, ys, names, kinds = normalized_mask_to_xs_ys(mask, field, shape)
            return dict(
                detector=detector,
                mask=mask,
                polygons=[
                    dict(x=x, y=y, name=n, kind=k)
                    for x, y, n, k in zip(xs, ys, names, kinds)
                ],
            )
        if action == "profile":
            from scipy.ndimage import map_coordinates
            import numpy as np

            _, read = sci.reader(
                run, uid, stream, field, node=browse.detector(stream, field)
            )
            a = read(int(data["index"]))
            x0, y0, x1, y1 = map(float, data["line"])
            width = int(data.get("width", 1))
            length = np.hypot(x1 - x0, y1 - y0)
            if not np.isfinite(length) or length <= 0 or not 1 <= width <= 100:
                raise ValueError("Specify a nonzero line and width 1–100")
            x = np.linspace(x0, x1, 200) - 0.5
            y = np.linspace(y0, y1, 200) - 0.5
            offsets = np.arange(width)[:, None] - (width - 1) / 2
            intensity = map_coordinates(
                a.astype(float),
                [y + offsets * (x1 - x0) / length, x - offsets * (y1 - y0) / length],
                order=1,
                mode="nearest",
            )
            return dict(x=np.linspace(0, length, 200), y=np.nanmean(intensity, axis=0))
        if action == "frame":
            n, read = sci.reader(
                run,
                uid,
                stream,
                field,
                live=data.get("live", False),
                node=browse.detector(stream, field),
            )
            index = n - 1 if data.get("follow") else int(data["index"])
            frame = read(index)
            display = sci.image_data(frame)
            if frame.ndim == 2 and data.get("statistics"):
                import numpy as np

                finite = frame[np.isfinite(frame)]
                if finite.size:
                    counts, edges = np.histogram(finite, bins=80)
                    positive = finite[finite > 0]
                    display.update(
                        limits=[finite.min(), finite.max()],
                        positive_min=positive.min() if positive.size else None,
                        histogram=dict(x=(edges[:-1] + edges[1:]) / 2, y=counts),
                    )
            return dict(**display, index=index, count=n)
        if action == "roi":
            node = browse.detector(stream, field)
            return self.start(
                "ROI statistics",
                lambda progress: sci.roi_job(
                    run,
                    uid,
                    stream,
                    field,
                    data["rois"],
                    self.cancel,
                    progress,
                    node=node,
                ),
            )
        if action == "save-rois":
            if self.job["state"] == "running":
                raise ValueError("Wait for the active job before replacing definitions")
            _, read = sci.reader(
                run, uid, stream, field, node=browse.detector(stream, field)
            )
            shape = read(0).shape
            if len(shape) != 2:
                raise ValueError("Select a monochrome detector")
            roi_slices(data["rois"], shape)
            sci.ScanCache(uid).write_rois(stream, field, data["rois"], shape, {})
            return {}
        raise ValueError("Unknown action")


def export_options(data):
    return {
        k: data.get(k, default)
        for k, default in [
            ("formats", ["h5"]),
            ("labels", None),
            ("stream", "primary"),
            ("subdirectory", ""),
            ("output", {}),
            ("combined", False),
        ]
    }


@contextmanager
def open_export_directory(base, path):
    """Walk the verified absolute path without following replaced symlinks."""
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_PATH
    fd = os.open(base, flags)
    try:
        for component in path.relative_to(base).parts:
            try:
                child = os.open(component, flags, dir_fd=fd)
            except FileNotFoundError:
                try:
                    os.mkdir(component, dir_fd=fd)
                except FileExistsError:
                    pass
                child = os.open(component, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield Path(f"/proc/self/fd/{fd}")
    finally:
        os.close(fd)


def selected_uids(data):
    uids = list(dict.fromkeys(sci.key(uid) for uid in data["uids"]))
    if not 1 <= len(uids) <= 32:
        raise ValueError("Select 1–32 scans")
    return uids


def public_error(exc):
    if isinstance(exc, PermissionError):
        return "The OS account running Finch lacks filesystem permission for this operation. Tiled sign-in cannot change it."
    if isinstance(exc, (ValueError, KeyError, TypeError, IndexError, auth.LoginError)):
        return str(exc)[:300]
    return f"{type(exc).__name__}: operation failed; check the selected data and Tiled session."


def application(password, ws=None):
    """Analysis-only entry point, independent of the launcher's credentials."""
    return create_app(password, ws or Workstation(), assets_dir=ROOT / 'dist-analysis')


def create_app(password, ws, *, assets_dir, beamline_routes=None, lifespan=None):
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    def authorize(authorization: str = Header(default="")):
        if not hmac.compare_digest(
            authorization.encode(), f"Bearer {password}".encode()
        ):
            raise HTTPException(
                403, "Reopen the workstation and enter its local password"
            )

    if beamline_routes is not None:
        app.include_router(beamline_routes, dependencies=[Depends(authorize)])

    @app.post("/api/{action}", dependencies=[Depends(authorize)])
    def api(action: str, data: dict = Body(...)):
        try:
            with ws.lock:
                value = ws.dispatch(action, data)
                if isinstance(value, (FileResponse, StreamingResponse)):
                    return value
                return JSONResponse(
                    sci.plain(value), headers={"Cache-Control": "no-store"}
                )
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(400, public_error(exc)) from None

    @app.get("/{page:path}")
    def assets(page: str):
        if page in ("", "browser", "browser/"):
            return HTMLResponse((ROOT / "index.html").read_text())
        if beamline_routes is not None and page == 'qserver':
            return HTMLResponse((ROOT / 'qserver.html').read_text())
        if page == 'workspace.js':
            return FileResponse(assets_dir / page, headers={'Cache-Control': 'no-store'})
        if page in ('plotly.min.js', 'finch.css') or (beamline_routes is not None and page in ('qserver.js', 'qserver.css')):
            return FileResponse(assets_dir / page)
        if page == "workspace.css":
            return FileResponse(ROOT / page)
        raise HTTPException(404)

    return app


def serve(factory):
    import sys
    import uvicorn

    uvicorn.run(
        factory(os.environ.pop("SMI_LOCAL_PASSWORD")),
        host="127.0.0.1",
        port=int(sys.argv[1]),
        access_log=False,
    )


if __name__ == '__main__':
    serve(application)
