"""Small deterministic inputs for the API and headless workstation walkthrough."""

from types import SimpleNamespace
import numpy as np
import pandas as pd
import xarray as xr

import science as sci
from server import Workstation, application
from smi_browser import auth
from smi_tiled.integrator import CombinedReductionResult, GIReductionResult
from smi_tiled.derived.peakfit import apply_peak_fits
from smi_tiled.derived.linecuts import apply_line_cuts


class ArrayClient:
    structure_family = "array"

    def __init__(self, values):
        self.values = values
        self.reads = []

    def structure(self):
        return SimpleNamespace(shape=self.values.shape)

    def __getitem__(self, index):
        self.reads.append(index)
        return self.values[index]

    @property
    def dtype(self):
        return self.values.dtype

    def read(self, slice=None):
        assert slice is not None, "Browser requested the whole detector stack"
        return self[slice]


class DataFrameClient:
    structure_family = "table"

    def __init__(self, frame):
        self.frame = frame

    def read(self):
        return self.frame.copy()


class Field:
    def __init__(self, values):
        self.values = np.asarray(values)
        self.shape = self.values.shape
        self.dtype = self.values.dtype

    def read(self, slice=None):
        return self.values if slice is None else self.values[slice]


def xrr_data():
    alpha = np.arange(12) / 10
    attenuation = np.repeat([100., 1.], 6)
    raw = np.exp(-alpha) / attenuation / np.repeat([1.6, 1.], 6)
    return {'incident_angle': Field(alpha), 'pil2M_stats1_total': Field(raw),
            'attenuation_attenuation_factor': Field(attenuation),
            'energy_energy': Field(np.full(12, 11000.))}


class Stream(dict):
    @property
    def base(self):
        return self


class Run(dict):
    def __init__(self, uid, i):
        data = np.arange(3 * 12 * 16, dtype=float).reshape(3, 12, 16)
        data[0, 0, 0] = np.nan
        scalars = DataFrameClient(
            pd.DataFrame(
                {
                    "seq_num": [3, 1, 2],
                    "motor": [0.2, 0, 0.1],
                    "signal": [9.0, 1.0, 4.0],
                }
            )
        )
        super().__init__(
            primary=Stream(internal=scalars, camera=ArrayClient(data)),
            arc20=Stream(internal=scalars, camera=ArrayClient(data + 100)),
            baseline=Stream(
                internal=DataFrameClient(
                    pd.DataFrame({"temperature": [300 + i, 301 + i]})
                )
            ),
        )
        self.metadata = {
            "start": {
                "uid": uid,
                "sample_name": f"Standard {i}",
                "scan_id": i,
                "cycle": "fixture",
                "data_session": "pass-123",
                "project_name": "film" if i == 1 else "powder",
            }
        }


def synthetic_result(uid, *, geometry="transmission", **params):
    progress = params.pop("progress")
    progress("offline fixture", 1, 1)
    if geometry == "grazing":
        grid = np.arange(12).reshape(3, 4)
        return GIReductionResult(
            uid,
            "film",
            "theta",
            np.arange(2),
            np.ones(2),
            "fixture",
            np.arange(3),
            np.arange(4),
            [grid, grid + 1],
            grid + 0.5,
        )
    q = np.linspace(0.75, 1.4, 150)
    chi = np.linspace(-180, 180, 45)
    center = 1.076256 + 0.012 * np.sin(np.deg2rad(chi))
    map2d = 2 + 50 * np.exp(-0.5 * ((q[:, None] - center[None, :]) / 0.028) ** 2)
    ds = xr.Dataset({"intensity": (("q", "chi"), map2d)}, coords={"q": q, "chi": chi})
    iq = xr.Dataset(
        {"I": ("q", map2d.mean(axis=1)), "counts": ("q", np.ones(len(q)))},
        coords={"q": q},
    )
    pf = xr.concat([iq, iq * 2, iq * 3], pd.Index([0, 1, 2], name="frame"))
    result = CombinedReductionResult(uid, {}, {}, None, ds, iq, pf)
    if params.get("peak_fits"):
        apply_peak_fits(result, params["peak_fits"])
    if params.get("line_cuts"):
        apply_line_cuts(result, params["line_cuts"])
    return result


def fixture_app(patch, password, factory=application):
    ws = Workstation()
    class Derived(dict):
        structure_family = 'container'
        specs = []
        metadata = {'task_name': 'fixture task', 'record_type': 'task',
                    'attrs': {'driver_name': 'fixture driver', 'parameters': {'plan_name': 'count'},
                              'run_time_seconds': 0, 'result': {'message': 'nested fixture result'}}}

        def sort(self, order):
            assert order == ('', -1)
            return self

        def items(self):
            return list(super().items())

    entry = Derived()
    entries = Derived({f'fixture-entry-{i}': entry for i in range(105)})

    class ScanCatalog(dict):
        parent = {('derived',): entries, **{('derived', name): entry for name in entries}}

    ws.catalog = ScanCatalog({k: Run(k, i) for i, k in enumerate(("fixture-a", "fixture-b"), 1)})
    patch.setattr(auth, "tiled_whoami", lambda _: "offline-operator")
    patch.setattr(sci.nsls2api, "api_reachable", lambda: True)
    patch.setattr(sci.nsls2api, "fetch_cycles", lambda: ["fixture"])
    patch.setattr(sci.nsls2api, "fetch_current_cycle", lambda: "fixture")
    patch.setattr(
        sci.nsls2api,
        "build_proposal_list",
        lambda *_: [
            SimpleNamespace(display_label="Fixture proposal", data_session="pass-123")
        ],
    )
    patch.setattr(
        sci.tb,
        "distinct_values",
        lambda *a, **kw: [dict(value="film", count=1), dict(value="powder", count=1)],
    )

    def search(cat, filters, offset, limit):
        rows = [
            dict(
                **r.metadata["start"],
                plan_name="scan",
                n_steps=3,
                exit_status="success",
            )
            for r in reversed(cat.values())
        ]
        for _, _, v in filters:
            rows = [r for r in rows if v in str(r)]
        return rows[offset : offset + limit], len(rows)

    patch.setattr(sci.tb, "fetch_page_fast", search)
    patch.setattr(sci, "reduce_smi_combined", synthetic_result)
    patch.setattr(
        sci, "reduce_smi_gi", lambda **kw: synthetic_result(geometry="grazing", **kw)
    )
    return factory(password, ws), ws
