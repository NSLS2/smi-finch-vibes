"""Data operations shared by the native workstation and its offline examples."""

from collections.abc import Mapping
from dataclasses import asdict
import math
import os
import pwd
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from time import sleep
from zipfile import ZipFile, ZIP_DEFLATED

import numpy as np
import pandas as pd
import tiled_browser as tb
from smi_browser.cache import ScanCache, get_or_fetch_image_frame, get_or_fetch_scalars
from smi_browser.data.frames import orient_frame
from smi_browser.data.scalars import derive_virtual_columns, scalars_to_dataframe
from smi_browser.models.roi import compute_roi_scalars, merge_roi_scalars
from smi_browser.calibrate import (
    fit_ring_peaks,
    fit_beam_offset_qspace,
    q_offset_to_pixel_delta,
    fit_multi_ring,
    q_offset_to_pixel_delta_multi,
)
from smi_browser.calibrants import load_calibrants
from smi_browser.export import export_scan, export_collection, parse_name_parts
from smi_browser import nsls2api
from smi_tiled import reduce_smi_combined, reduce_smi_gi
from smi_tiled.derived.linecuts import LineCutSpec
from smi_tiled.derived.peakfit import PeakDef
from smi_browser.models.cached_result import reduction_params_to_attrs
from smi_browser.models.reduction_params import from_result


def plain(value):
    if isinstance(value, Mapping):
        return {str(k): plain(v) for k, v in value.items()}
    if isinstance(value, (np.ndarray, np.generic)):
        return plain(value.tolist())
    if isinstance(value, (tuple, list)):
        return [plain(v) for v in value]
    if isinstance(value, bytes):
        return value.decode(errors="replace")
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if value is None or isinstance(value, (int, float, str, bool)):
        return value
    return str(value)


def key(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"[\w:+-][\w.:+ -]{0,255}", value
    ):
        raise ValueError("Invalid catalog key")
    return value


def image_data(array, x=None, y=None):
    """Bound display payload only. Scientific calculations use full-resolution arrays."""
    a = np.asarray(array)
    rgb = a.ndim == 3 and a.shape[-1] in (3, 4) and min(a.shape[:2]) > 8
    if (a.ndim != 2 and not rgb) or not a.size:
        raise ValueError("Expected a nonempty monochrome image")
    height, width = a.shape[:2]
    ys, xs = max(1, math.ceil(height / 384)), max(1, math.ceil(width / 512))
    return dict(
        z=a[::ys, ::xs],
        x=(np.arange(width) + 0.5 if x is None else x)[::xs],
        y=(np.arange(height) + 0.5 if y is None else y)[::ys],
        shape=a.shape,
        rgb=rgb,
    )


def detector_node(run, stream, field):
    # Physical array paths can be resolved without opening the stream and
    # constructing its flattened column mapping. Older virtual layouts need
    # the stream client to resolve the field instead.
    try:
        return run[stream, field]
    except (KeyError, TypeError):
        node = run[stream]
        try:
            return node[field]
        except KeyError:
            return node["data"][field]


def node_shape(node):
    shape = getattr(node, "shape", None)
    return tuple(node.structure().shape if shape is None else shape)


class BrowseRun:
    """Only handles/structure for one run and its most recently used stream."""

    def __init__(self, run):
        self.run = run
        self.stream = None
        self.arrays = {}
        self.table = None
        self.discovered = False

    def use_stream(self, stream):
        if self.stream != stream:
            self.stream = stream
            self.arrays = {}
            self.table = None
            self.discovered = False

    def discover(self, stream):
        self.use_stream(stream)
        if self.discovered:
            return
        try:
            base = getattr(self.run[stream], "base", None)
        except KeyError:
            base = None
        if base is not None:
            arrays, tables = {}, []
            for name, child in base.items():
                family = getattr(child, "structure_family", None)
                if family == "table":
                    tables.append(child)
                elif family == "array" and len(node_shape(child)) >= 3:
                    arrays[name] = child
                else:
                    break  # nonstandard composite; retain the existing stream reader
            else:
                if len(tables) == 1:
                    self.table = tables[0]
                    self.arrays.update(arrays)
        self.discovered = True

    def detector(self, stream, field):
        self.use_stream(stream)
        if field not in self.arrays:
            self.arrays[field] = detector_node(self.run, stream, field)
        return self.arrays[field]


def scalar_frame(run, stream, uid, browse=None):
    browse = browse or BrowseRun(run)
    browse.discover(stream)
    info = tb.stream_info_for(run, stream) if browse.table is None else None

    def fetch():
        if browse.table is not None:
            return tb.fetch_scalars(run, stream, _dataset=browse.table.read())
        return (
            tb.fetch_scalars(run, stream, _dataset=info["dataset"])
            if info["dataset"] is not None
            else {}
        )

    # Never freeze a growing run's table in the on-disk read cache.
    complete = bool((run.metadata.get("stop") or {}).get("exit_status"))
    values = get_or_fetch_scalars(uid, stream, fetch) if complete else fetch()
    df = scalars_to_dataframe(values)
    for name in df.select_dtypes(include="object"):
        df[name] = df[name].map(
            lambda v: v.decode(errors="replace") if isinstance(v, bytes) else v
        )
    for col in ("seq_num", "time"):
        if col in df:
            order = pd.to_numeric(df[col], errors="coerce")
            if order.notna().all():
                df = df.iloc[np.argsort(order.to_numpy(), kind="stable")].reset_index(
                    drop=True
                )
                break
    df = merge_roi_scalars(derive_virtual_columns(df), ScanCache(uid).read_rois(stream))
    if "frame" not in df:
        df.insert(0, "frame", np.arange(len(df)))
    images = (
        {k: node_shape(node) for k, node in browse.arrays.items()}
        if info is None
        else {k: info["fields"][k] for k in info["images"]}
    )
    return df, images


def baseline(run):
    rows = []
    if "baseline" in tb.stream_names(run):
        for k, v in tb.fetch_scalars(run, "baseline").items():
            values = np.ravel(v)
            if values.size:
                rows.append(
                    dict(
                        source="baseline",
                        field=k,
                        before=values[0],
                        after=values[-1] if len(values) > 1 else None,
                    )
                )
    for k, v in tb.fetch_primary_config(run).items():
        rows.append(dict(source="config", field=k, before=v, after=None))
    return rows


def read_slice(node, selection):
    # Tiled ArrayClient.read(slice=...) encodes the slice in the HTTP request.
    # Never call read() and then index the returned NumPy/Dask stack.
    if hasattr(node, "read") and getattr(node, "structure_family", None) == "array":
        return np.asarray(node.read(slice=selection))
    selected = node[selection]
    return np.asarray(selected.read() if hasattr(selected, "read") else selected)


def reader(run, uid, stream, field, live=False, node=None):
    if node is None:
        node = detector_node(run, stream, field)
    shape = node_shape(node)
    if len(shape) < 3 or not shape[0]:
        raise ValueError("Detector has no frames")

    def fetch(index):
        if not 0 <= index < shape[0]:
            raise ValueError("Frame is outside this stream")

        def single(i):
            frame = read_slice(node, i)
            while frame.ndim > 2 and frame.shape[0] == 1:
                frame = frame[0]
            return frame

        raw = (
            single(index)
            if live or (len(shape) == 4 and shape[-1] in (3, 4))
            else get_or_fetch_image_frame(
                uid, field, index, stream=stream, n_frames=shape[0], fetch_one_fn=single
            )
        )
        if raw is None:
            raise ValueError("Frame is unavailable")
        while raw.ndim > 2 and not (
            raw.ndim == 3 and raw.shape[-1] in (3, 4) and min(raw.shape[:2]) > 8
        ):
            raw = raw[0]
        return orient_frame(raw, field)

    return shape[0], fetch


def roi_job(run, uid, stream, field, rois, cancel, progress, node=None):
    n, fetch = reader(run, uid, stream, field, node=node)
    shape = fetch(0).shape
    if len(shape) != 2:
        raise ValueError("Select a monochrome detector for ROI statistics")
    if not 1 <= len(rois) <= 64:
        raise ValueError("Specify 1–64 named rectangles")

    def update(i, total):
        progress("ROI frames", i, total)
        if i < total:
            cancel.wait(0.1)

    columns, failed = compute_roi_scalars(
        rois, shape, n, fetch, cancel=cancel, progress=update
    )
    ScanCache(uid).write_rois(stream, field, rois, shape, columns, failed)
    return {"frames": n, "failed": failed}


def reduction(uid, geometry, settings, progress):
    # Only analysis options are accepted: connection, cache paths, output stores,
    # progress and UID belong to the workstation, not the browser request.
    common = {
        "n_qxy",
        "n_qz",
        "theta_offset",
        "n_q",
        "n_chi",
        "solid_angle_correction",
        "saxs_beam_delta_px",
        "waxs_beam_delta_px",
        "saxs_distance_delta_mm",
        "incident_angle_deg",
        "dezinger_threshold",
        "dezinger_kernel",
        "pixel_splitting",
        "cache_geometry",
        "waxs_beam_col_per_arc_deg",
        "beamstop_max_abs_arc_deg",
        "saxs_mask",
        "waxs_mask",
        "saxs_kwargs",
        "waxs_kwargs",
        "waxs_cal_overrides",
        "saxs_q_cutoff",
        "saxs_agbh_ring_order",
        "saxs_q_margin_fraction",
        "line_cuts",
        "peak_fits",
        "backend_options",
    }
    unknown = settings.keys() - common
    if unknown:
        raise ValueError("Unsupported reduction options: " + ", ".join(sorted(unknown)))
    params = dict(settings)
    for k in (
        "saxs_mask",
        "waxs_mask",
        "saxs_kwargs",
        "waxs_kwargs",
        "waxs_cal_overrides",
        "backend_options",
    ):
        if k in params and not isinstance(params[k], dict):
            raise ValueError(f"{k} must be a JSON object")
    for k in ("n_q", "n_chi", "n_qxy", "n_qz"):
        if k in params and (type(params[k]) is not int or not 2 <= params[k] <= 8192):
            raise ValueError(f"{k} must be 2–8192")
    if "line_cuts" in params:
        params["line_cuts"] = [LineCutSpec(**s) for s in params["line_cuts"]]
    if "peak_fits" in params:
        params["peak_fits"] = [PeakDef(**s) for s in params["peak_fits"]]
    if geometry == "grazing":
        fn = reduce_smi_gi
    elif geometry == "transmission":
        fn = reduce_smi_combined
        params.setdefault("n_q", 3000)
    else:
        raise ValueError("Unknown geometry")
    return fn(
        uid=uid, tiled_uri=tb.TILED_URI, catalog=tb.CATALOG, progress=progress, **params
    )


def map_profile(array, x, y, data):
    """Sample source bins, not the decimated or log-transformed screen image."""
    from scipy.ndimage import map_coordinates

    width = int(data.get('width', 1))
    points = np.asarray(data['line'], dtype=float)
    if not 1 <= width <= 100 or points.shape != (4,) or not np.isfinite(points).all():
        raise ValueError('Choose two endpoints and a width of 1–100 bins')
    x, y = np.asarray(x, float), np.asarray(y, float)
    def indices(axis, ends):
        bins = np.arange(len(axis))
        if axis[0] > axis[-1]:
            axis, bins = axis[::-1], bins[::-1]
        if not np.isfinite(axis).all() or np.any(np.diff(axis) <= 0):
            raise ValueError('A line profile requires monotonic map coordinates')
        return np.interp(ends, axis, bins)

    x0, x1 = indices(x, points[::2])
    y0, y1 = indices(y, points[1::2])
    if data['tool'] in ('Horizontal', 'Vertical'):
        horizontal = data['tool'] == 'Horizontal'
        axis, cross, center = (x, y, y0) if horizontal else (y, x, x0)
        # An explicitly drawn band includes the source bin centers inside it.
        # A click instead selects a width in source bins, clipped at the edge.
        if data.get('band'):
            low, high = sorted(points[1::2] if horizontal else points[::2])
            bins = np.flatnonzero((cross >= low) & (cross <= high))
            if not bins.size:
                bins = [int(np.argmin(abs(cross - (low + high) / 2)))]
            first, stop = int(bins[0]), int(bins[-1]) + 1
        else:
            first = int(np.floor(center + .5)) - width // 2
            first, stop = max(0, first), min(len(cross), first + width)
        strip = array[first:stop, :] if horizontal else array[:, first:stop].T
        strip = np.asarray(strip, dtype=float)
        valid = np.isfinite(strip)
        count = valid.sum(axis=0)
        signal = np.where(valid, strip, 0).sum(axis=0)
        mean = np.divide(signal, count, out=np.full(len(axis), np.nan), where=count > 0)
        center = (cross[first] + cross[stop - 1]) / 2
        centers = np.full(len(axis), center)
        coords = (axis, centers) if horizontal else (centers, axis)
        return dict(x=axis, y=mean, coordinates=np.column_stack(coords),
                    bounds=[cross[first], cross[stop-1]], bins=stop-first)
    length = np.hypot(x1 - x0, y1 - y0)
    if length == 0:
        raise ValueError('Choose a nonzero line')
    n = min(16384, int(np.ceil(length)) + 1)
    cols, rows = np.linspace(x0, x1, n), np.linspace(y0, y1, n)
    offsets = np.arange(width)[:, None] - (width - 1) / 2
    coords = [rows + offsets * (x1 - x0) / length, cols - offsets * (y1 - y0) / length]
    # Ignore unsupported bins rather than treating them as zero or replicating edges.
    a = np.asarray(array, float)
    valid = np.isfinite(a)
    counts = map_coordinates(valid.astype(float), coords, order=1).sum(axis=0)
    values = map_coordinates(np.where(valid, a, 0), coords, order=1).sum(axis=0)
    mean = np.divide(values, counts, out=np.full(n, np.nan), where=counts > 0)
    xx = np.interp(cols, np.arange(len(x)), x)
    yy = np.interp(rows, np.arange(len(y)), y)
    return dict(x=np.linspace(0, length, n), y=mean, coordinates=np.column_stack([xx, yy]))


def result_maps(result, frame):
    if hasattr(result, 'summed'):
        image = result.summed if frame is None else result.frames[frame]
        yield 'qxy / qz', np.asarray(image).T, result.qxy_grid, result.qz_grid
    elif frame is None or not getattr(result, 'per_frame_qchi', None):
        ds = result.merged_qchi
        if ds is not None:
            yield 'q / chi', ds.intensity.transpose('chi', 'q'), ds.q.values, ds.chi.values
        stack = getattr(result, 'per_frame_iq', None)
        if stack is not None:
            yield 'q / frame', stack.I.transpose('frame', 'q'), stack.q.values, stack.frame.values
    else:
        for name, ds in (getattr(result, 'per_frame_qchi', None) or {}).items():
            da = ds.intensity.isel(frame=frame).transpose('chi', 'q')
            yield name, da, da.q.values, da.chi.values


def result_profile(result, data):
    for name, array, x, y in result_maps(result, data.get('frame')):
        if name == data['name']:
            return map_profile(array, x, y, data)
    raise ValueError('Map unavailable; refresh the result')


def products(result, frame=None):
    curves, maps = {}, {}
    for name, array, x, y in result_maps(result, frame):
        maps[name] = image_data(array, x, y)
    if not hasattr(result, 'summed'):
        iq = result.merged_iq if frame is None else result.per_frame_iq
        if iq is not None:
            if frame is not None:
                iq = iq.isel(frame=frame)
            for name in ("I", "saxs_I", "waxs_I"):
                if name in iq:
                    curves[name] = dict(x=iq.q.values, y=iq[name].values)
    extra = {}
    for name, ds in (getattr(result, "line_cuts", None) or {}).items():
        if "frame" in ds.dims:
            ds = (
                ds.mean("frame", keep_attrs=True)
                if frame is None
                else ds.isel(frame=frame)
            )
        extra[name] = ds.to_dict(data="list")
    peaks = getattr(result, "peak_fits", None)
    if peaks is not None:
        extra["peak fits"] = peaks.to_dict(data="list")
    stack = getattr(result, "per_frame_iq", None)
    lengths = [ds.sizes['frame'] for ds in (getattr(result, 'per_frame_qchi', None) or {}).values()]
    if stack is not None:
        lengths.append(stack.sizes['frame'])
    if hasattr(result, 'summed'):
        lengths.append(len(result.frames))
    return dict(curves=curves, maps=maps, derived=extra, frame_count=min(lengths, default=0),
                map_frames=bool(hasattr(result, 'summed') or getattr(result, 'per_frame_qchi', None)))


def curve_fit_data(x, y, kind):
    from scipy.optimize import curve_fit
    from scipy.special import erf

    x = np.asarray(x, dtype=float)
    y = np.asarray(y, dtype=float)
    finite = np.isfinite(x) & np.isfinite(y)
    x, y = x[finite], y[finite]
    if np.unique(x).size < 4 or np.ptp(y) == 0:
        raise ValueError("At least four distinct X values and varying Y are needed")
    order = np.argsort(x, kind="stable")
    x, y = x[order], y[order]
    if kind == "Gaussian":

        def model(x, a, c, s, b):
            return b + a * np.exp(-0.5 * ((x - c) / s) ** 2)

        initial = (np.ptp(y), x[np.argmax(y)], np.ptp(x) / 8, y.min())
    elif kind == "Knife edge":

        def model(x, a, c, s, b):
            return b + a * erf((x - c) / (np.sqrt(2) * s))

        mid = (y.max() + y.min()) / 2
        initial = ((y[-1] - y[0]) / 2, x[np.argmin(abs(y - mid))], np.ptp(x) / 10, mid)
    else:
        raise ValueError("Unknown fit model")
    params, _ = curve_fit(model, x, y, p0=initial, maxfev=5000)
    return dict(
        x=x,
        y=model(x, *params),
        center=params[1],
        fwhm=abs(params[2]) * np.sqrt(8 * np.log(2)),
    )


def calibrate(
    result,
    detector,
    standard,
    order,
    half_width,
    wavelength,
    distance,
    pixel,
    orders=None,
    chi_min=-180,
    chi_max=180,
    snr_threshold=3,
    bg_order=1,
    q_window=None,
):
    if detector not in ("saxs", "waxs") or getattr(result, detector, None) is None:
        raise ValueError("No transmission map for the requested detector")
    if not all(
        np.isfinite(v) and v > 0 for v in (wavelength, distance, pixel, half_width)
    ):
        raise ValueError("Supply positive finite fit width and geometry values")
    calibrant = load_calibrants()[standard]
    if (
        chi_min >= chi_max
        or snr_threshold <= 0
        or int(bg_order) != bg_order
        or not 0 <= bg_order <= 3
    ):
        raise ValueError("Check chi bounds, minimum SNR and background order (0–3)")
    fit_options = dict(
        chi_min=chi_min,
        chi_max=chi_max,
        snr_threshold=snr_threshold,
        bg_order=int(bg_order),
    )
    if orders and len(orders) > 1:
        fitted = fit_multi_ring(
            result.merged_qchi,
            orders=orders,
            expected_q={i: calibrant.q(i) for i in orders},
            q_half_width=half_width,
            **fit_options,
        )
        value = asdict(
            q_offset_to_pixel_delta_multi(
                fitted,
                wavelength_nm=wavelength,
                distance_mm=distance,
                pixel_mm=pixel,
                chi_convention=f"smi_{detector}",
            )
        )
        value.pop("peak_fits")
        value["observations"] = [
            dict(order=i, chi=p.chi_deg, q=p.q_peak, center=fitted.q0_per_ring[i])
            for i, p in fitted.peak_fits.items()
            if i in fitted.q0_per_ring
        ]
        return value
    if q_window:
        order = calibrant.nearest(sum(q_window) / 2)
    q = calibrant.q(order)
    q_min, q_max = q_window or (q - half_width, q + half_width)
    fitted = fit_ring_peaks(result.merged_qchi, q_min=q_min, q_max=q_max, **fit_options)
    if fitted.n_accepted < 8:
        raise ValueError("Fewer than eight chi slices passed the ring fit")
    fit = fit_beam_offset_qspace(fitted.chi_deg, fitted.q_peak, ring_q_expected=q)
    value = asdict(
        q_offset_to_pixel_delta(
            fit,
            wavelength_nm=wavelength,
            distance_mm=distance,
            pixel_mm=pixel,
            chi_convention=f"smi_{detector}",
        )
    )
    value["observations"] = [
        dict(order=order, chi=fitted.chi_deg, q=fitted.q_peak, center=fit.q0)
    ]
    return value


def cache_result(uid, result, params):
    """Write the numeric subsets supported by the classic ScanCache loader."""
    arrays = {}
    attrs = {**params, **reduction_params_to_attrs(from_result(result))}
    if hasattr(result, "summed"):
        for src, target in [
            ("frames", "frames"),
            ("summed", "summed"),
            ("qxy_grid", "qxy"),
            ("qz_grid", "qz"),
            ("scan_motor_values", "scan_motor_values"),
            ("alpha_i_deg", "alpha_i_deg"),
        ]:
            arrays["gi_" + target] = np.asarray(getattr(result, src))
        for name in ("scan_motor", "alpha_i_source", "sample_name"):
            attrs["gi_" + name] = getattr(result, name)
    else:
        for ds, prefix, keys in [
            (result.merged_iq, "iq", ("q", "I", "saxs_I", "waxs_I", "counts")),
            (result.merged_qchi, "qchi", ("q", "chi", "intensity")),
            (result.per_frame_iq, "pf_iq", ("q", "I", "saxs_I", "waxs_I")),
        ]:
            if ds is not None:
                arrays.update({f"{prefix}_{k}": ds[k].values for k in keys if k in ds})
    cache = ScanCache(uid)
    cache.write_reduction(arrays, attrs)
    if getattr(result, "peak_fits", None) is not None:
        cache.write_peakfit_dataset(result.peak_fits)


def proposal_location(catalog, uids, subdirectory=""):
    try:
        account = pwd.getpwuid(os.geteuid()).pw_name
    except KeyError:
        raise ValueError(
            "Cannot identify the OS account. Launch Finch as your personal proposal user."
        ) from None
    if account == "xf12id":
        raise ValueError(
            "Proposal export requires launching Finch as your personal OS account, not xf12id."
        )
    scope = set()
    for i, uid in enumerate(uids):
        if i:
            sleep(0.1)
        start = catalog[uid].metadata.get("start", {})
        scope.add(
            (
                start.get("data_session"),
                start.get("cycle"),
                start.get("project_name") or "",
            )
        )
    if len(scope) != 1:
        raise ValueError(
            "Select scans from a single proposal, cycle and project for a workstation export"
        )
    session, cycle, project = scope.pop()
    if not session or not cycle:
        raise ValueError("Run metadata lacks a proposal or cycle; use ZIP download")
    if not re.fullmatch(r"pass-\d+", session):
        raise ValueError("No valid proposal data session")
    entries = nsls2api.fetch_proposal_directories(session.removeprefix("pass-"))
    paths = {
        e["path"]
        for e in entries
        if str(e.get("beamline")).lower() == "smi"
        and e.get("cycle") == cycle
        and e.get("path")
    }
    if len(paths) != 1:
        raise ValueError(
            "No unique SMI proposal directory for this cycle; use ZIP download"
        )
    base = Path(paths.pop())
    if not base.is_absolute() or not base.is_dir():
        raise ValueError("Proposal directory is unavailable to this OS account")
    base = base.resolve(strict=True)
    if subdirectory:
        parts = [key(p) for p in subdirectory.split("/")]
    else:
        parts = ["projects", *([key(project)] if project else []), "analysis"]
    target = base.joinpath(*parts)
    parent = target
    while parent != base and not parent.exists():
        parent = parent.parent
    if (
        target.resolve() != target
        or not parent.is_dir()
        or not os.access(parent, os.W_OK | os.X_OK, effective_ids=True)
    ):
        raise ValueError(
            f"No writable proposal destination for OS account {account}. Tiled login does not grant filesystem access."
        )
    return base, target


def export_zip(
    destination,
    catalog,
    uids,
    stream,
    results,
    formats,
    collection=False,
    labels=None,
    *,
    settings=None,
):
    settings = settings or {}
    basename = settings.get("basename") or ("collection" if collection else "scan")
    # Only known substitutions and filename characters; no path components.
    literal = re.sub(r"\{(?:uid|uid_short|sample_name|scan_id)\}", "field", basename)
    if not re.fullmatch(r"[\w-][\w .-]{0,100}", literal):
        raise ValueError(
            "Use a filename with optional {uid}, {uid_short}, {sample_name}, {scan_id}"
        )
    frame_fields = settings.get("frame_fields", [])
    if not isinstance(frame_fields, list) or len(frame_fields) > 3:
        raise ValueError("Choose up to three frame labels")
    with TemporaryDirectory(dir=destination.parent) as staging:
        root = Path(staging)
        if collection:
            if any(uid not in results for uid in uids):
                raise ValueError(
                    "Reduce each collection member before a combined export"
                )
            pairs = [(uid, results[uid][0]) for uid in uids]
            if any(getattr(result, "merged_iq", None) is None for _, result in pairs):
                raise ValueError(
                    "A collection export requires a transmission I(q) for each scan"
                )
            if any(
                not np.array_equal(
                    result.merged_iq.q.values, pairs[0][1].merged_iq.q.values
                )
                for _, result in pairs[1:]
            ):
                raise ValueError(
                    "Combined export needs a common q grid. Export individual collection members instead."
                )
            if "h5" in formats:
                reference = pairs[0][1].merged_qchi
                if reference is None or any(
                    result.merged_qchi is None
                    or any(
                        not np.array_equal(result.merged_qchi[axis], reference[axis])
                        for axis in ("q", "chi")
                    )
                    for _, result in pairs[1:]
                ):
                    raise ValueError(
                        "Combined HDF5 requires maps on matching q and chi coordinates; export individual scans instead."
                    )
            records = []
            for idx, uid in enumerate(uids):
                if idx:
                    sleep(0.1)
                records.append(plain(dict(catalog[uid].metadata)))
            names = parse_name_parts(
                [str(md.get("start", {}).get("sample_name", "")) for md in records]
            )
            if settings.get("auto_names"):
                basename = names["suggested_basename"] or "collection"
                labels = [s or uid for s, uid in zip(names["suggested_labels"], uids)]
            labels = labels or uids
            if len(labels) != len(uids):
                raise ValueError("Provide one label per scan")
            safe_labels = [re.sub(r"[^\w.-]", "_", label) for label in labels]
            labels = [
                f"{label}_{uid}"
                if safe_labels.count(safe) > 1 or safe in (".", "..", "")
                else label
                for label, safe, uid in zip(labels, safe_labels, uids)
            ]
            export_collection(
                out_dir=root,
                results=pairs,
                scan_labels=labels,
                basename=basename,
                formats=formats,
                metadata_list=records,
                params_list=[results[k][1] for k in uids],
            )
        else:
            for index, uid in enumerate(uids):
                if index:
                    sleep(0.1)
                run = catalog[uid]
                browse = BrowseRun(run)
                df, images = scalar_frame(run, stream, uid, browse)
                result, params = results.get(uid, (None, {}))
                gi = hasattr(result, "summed")
                map_info = {}
                if gi:
                    map_info = dict(
                        x=result.qxy_grid,
                        y=result.qz_grid,
                        image=result.summed.T,
                        x_label="qxy (nm⁻¹)",
                        y_label="qz (nm⁻¹)",
                    )
                elif result is not None and result.merged_qchi is not None:
                    ds = result.merged_qchi
                    map_info = dict(
                        x=ds.q.values,
                        y=ds.chi.values,
                        image=ds.intensity.transpose("chi", "q").values,
                        x_label="q (nm⁻¹)",
                        y_label="chi (deg)",
                    )
                base_df = (
                    scalars_to_dataframe(tb.fetch_scalars(run, "baseline"))
                    if "baseline" in tb.stream_names(run)
                    else None
                )
                config = tb.fetch_primary_config(run)
                fits = (
                    [
                        {**p["attrs"], "results": p["arrays"]}
                        for p in ScanCache(uid).read_peakfit_full()
                    ]
                    if result is not None
                    else []
                )
                sources = {}
                if "raw" in formats:
                    if "h5" not in formats:
                        raise ValueError("Choose HDF5 to include raw images")
                    for field, shape in images.items():
                        node = browse.detector(stream, field)

                        def source(node=node, shape=shape):
                            n = shape[0]
                            dtype = getattr(node, "dtype", None)
                            first = (
                                read_slice(node, slice(0, 1)) if dtype is None else None
                            )
                            dtype = np.dtype(first.dtype if dtype is None else dtype)
                            # Target 16 MiB blocks, or a single frame when larger.
                            block = max(
                                1,
                                min(
                                    16,
                                    (16 << 20)
                                    // max(1, math.prod(shape[1:]) * dtype.itemsize),
                                ),
                            )

                            def batches():
                                if first is not None:
                                    yield first
                                for i in range(int(first is not None), n, block):
                                    if i:
                                        sleep(0.1)
                                    yield read_slice(node, slice(i, min(i + block, n)))

                            return n, tuple(shape[1:]), dtype, batches()

                        sources[field] = source
                written_dir, written_files = export_scan(
                    out_dir=root / uid,
                    uid=uid,
                    subdir_template="",
                    basename_template=basename,
                    frame_labels=(
                        df[[key(k) for k in frame_fields]]
                        .astype(str)
                        .agg(" | ".join, axis=1)
                        .tolist()
                        if frame_fields
                        else None
                    ),
                    h5_sections=set(settings["sections"])
                    if "sections" in settings
                    else None,
                    result=None if gi else result,
                    gi_result=result if gi else None,
                    params=params,
                    primary_df=df,
                    proc_2d_cache=map_info,
                    baseline_df=base_df,
                    config_df=pd.DataFrame([config]) if config else None,
                    raw_image_source=sources,
                    peak_fits=fits,
                    peak_param=settings.get("peak_param", "area"),
                    cuts=[
                        c
                        for c in params["line_cuts"]
                        if c.get("target", "merged_qchi")
                        == ("qxy_qz" if gi else "merged_qchi")
                    ]
                    if isinstance(params.get("line_cuts"), list)
                    else None,
                    raw_metadata=plain(dict(run.metadata)),
                    formats=formats,
                )
                for filename in written_files:
                    if filename.endswith(".h5"):
                        import h5py

                        with h5py.File(written_dir / filename, "r+") as h5:
                            h5.attrs["input_stream_for_exported_scalars_and_images"] = (
                                stream
                            )
                            if result is not None:
                                h5.attrs["reduction_scope"] = (
                                    "whole UID (reducer-resolved)"
                                )
        if not any(file.is_file() for file in root.rglob("*")):
            raise ValueError("No selected export products are available for these runs")
        with ZipFile(destination, "w", ZIP_DEFLATED) as archive:
            for file in root.rglob("*"):
                if file.is_file():
                    archive.write(file, file.relative_to(root))
