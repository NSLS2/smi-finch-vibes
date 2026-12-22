"""Reduction adapter used by the workstation (selected at construction time).

A backend owns its result type, persistence and projection into Finch's curves,
maps and derived datasets. Only the default adapter uses smi-tiled conventions.
"""

import science
import techniques
import pandas as pd
from copy import copy
from concurrent.futures import CancelledError
from smi_tiled.derived.linecuts import LineCutSpec, apply_line_cuts
from smi_tiled.derived.peakfit import PeakDef, apply_peak_fits
from smi_browser.models.cached_result import build_cached_result
from smi_browser.calibrants import load_calibrants
from smi_tiled.defaults import LOADER_DEFAULTS
from smi_tiled.integrator import geometry_cache_info, clear_geometry_cache


class SmiTiledBackend:
    name = "smi-tiled"

    reduce = staticmethod(science.reduction)
    workflow = staticmethod(techniques.reduce)
    workflow_preview = staticmethod(techniques.preview)
    workflow_profile = staticmethod(techniques.workflow_profile)
    profile = staticmethod(science.result_profile)
    @staticmethod
    def workflow_export(ds, path):
        from smi_tiled import export_dataset
        export_dataset(ds, path)

    save = staticmethod(science.cache_result)
    calibrate = staticmethod(science.calibrate)
    export = staticmethod(science.export_zip)
    geometry_cache_info = staticmethod(geometry_cache_info)
    clear_geometry_cache = staticmethod(clear_geometry_cache)

    def configuration(self):
        return dict(
            backend=self.name,
            defaults={
                "saxs_beam_delta_px": [
                    LOADER_DEFAULTS.saxs_row_delta_px,
                    LOADER_DEFAULTS.saxs_col_delta_px,
                ],
                "waxs_beam_delta_px": [
                    LOADER_DEFAULTS.waxs_row_delta_px,
                    LOADER_DEFAULTS.waxs_col_delta_px,
                ],
                "saxs_distance_delta_mm": LOADER_DEFAULTS.saxs_distance_delta_mm,
            },
            standards={k: v.options() for k, v in load_calibrants().items()},
        )

    def restore(self, uid):
        return build_cached_result(science.ScanCache(uid))

    def save_fits(self, uid, result):
        cache = science.ScanCache(uid)
        cache.clear_peakfit()
        cache.write_peakfit_dataset(result.peak_fits)

    def products(self, result, frame):
        return dict(
            **science.products(result, frame), resolved=science.from_result(result)
        )

    def map_preview(self, result):
        if hasattr(result, "summed"):
            return dict(science.image_data(result.summed.T, result.qxy_grid, result.qz_grid), name='qxy / qz')
        ds = result.merged_qchi
        if ds is not None:
            return dict(science.image_data(
                ds.intensity.transpose("chi", "q"), ds.q.values, ds.chi.values
            ), name='q / chi')

    def curve(self, result):
        iq = getattr(result, "merged_iq", None)
        if iq is not None:
            return dict(x=iq.q.values, y=iq.I.values)

    def axes(self, result, run, uid):
        stack = getattr(result, "per_frame_iq", None)
        if stack is None:
            return pd.DataFrame()
        n = stack.sizes["frame"]
        bundled = {
            k: v.values for k, v in stack.data_vars.items() if v.dims == ("frame",)
        }
        axes = science.derive_virtual_columns(pd.DataFrame(bundled, index=range(n)))
        streams = set(science.tb.stream_names(run)) - {"baseline"}
        if streams == {"primary"}:
            frame, _ = science.scalar_frame(run, "primary", uid)
            if len(frame) == n:
                for k in frame:
                    if k not in axes:
                        axes[k] = frame[k]
        if "frame" not in axes:
            axes["frame"] = stack.frame.values
        return axes.select_dtypes(include="number")

    def frame_curves(self, result, axes, offset, limit):
        stack = getattr(result, "per_frame_iq", None)
        if stack is None or "I" not in stack:
            raise ValueError("This result has no per-frame radial curves")
        total = stack.sizes["frame"]
        page = stack.isel(frame=slice(offset, offset + limit))
        return dict(
            total=total,
            q=page.q.values,
            intensities=page.I.transpose("frame", "q").values,
            axes=axes.iloc[offset : offset + limit].to_dict("list"),
        )

    def analyze(self, uid, result, settings, cancel, progress):
        updated = copy(result)
        if "peak_fits" in settings:
            if getattr(result, "per_frame_iq", None) is None:
                raise ValueError("Peak fitting requires per-frame I(q)")
            peaks = [PeakDef(**p) for p in settings["peak_fits"]]
            if (
                not peaks
                or len({p.name for p in peaks}) != len(peaks)
                or any(p.q_max <= p.q_min for p in peaks)
            ):
                raise ValueError("Supply distinct peak names and increasing q bounds")
            apply_peak_fits(
                updated,
                peaks,
                cancel=cancel,
                progress=lambda i, n: progress("Peak fits", i, n),
            )
        if "line_cuts" in settings:
            cuts = [LineCutSpec(**c) for c in settings["line_cuts"]]
            object.__setattr__(updated, "line_cuts", None)
            apply_line_cuts(updated, cuts)
            if cuts and len(updated.line_cuts or {}) != len(cuts):
                raise ValueError(
                    "Some cuts have duplicate names or no corresponding map"
                )
        if cancel.is_set():
            raise CancelledError()
        return updated
