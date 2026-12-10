# Native workstation acceptance examples

`smi-browser-finch` no longer executes `smi_app.py`. The frontend talks to its
own authenticated loopback API. Python still uses the scientific implementations
in `smi-browser` and `smi-tiled`. The old browser remains independently runnable.

| Workflow | Native implementation | Offline exercise |
| --- | --- | --- |
| Unlock, sign-in, logout | Per-launch local password, cached Tiled identity, cancellable device login | Firefox unlock, forbidden API call without key, mocked provider challenge/commit/logout |
| Search and compare | Stacked filters, cycle/proposal/project, paged results, ordered multi-selection; collapsible catalog and inspector | Search synthetic catalog, open run, compare metadata from two UIDs, toggle sidebars |
| Primary and baseline | Stream-specific scalar table, restored acquisition order, virtual and ROI columns, plots, overlays, Gaussian/knife-edge fits, before/after and multi-run diff | Shuffled scalar rows, known Gaussian center/FWHM, different baseline values, missing stop documents |
| Explore, Grid, live | Frame cursor, linked scalar plot, paged frame grid, color/log controls, rectangular ROI statistics, editable mask polygons and line profile; Tiled subscription with polling fallback | Only requested frame fetched; cold/warm reads, isolated per-arc ROI counts/sums, raw-to-display polygon round-trip, line values, detector growth and subscription cleanup |
| Process | Transmission/GI, per-frame and merged views, q scaling, cuts, peaks and RGB maps, calibration offsets, batch progress and cancellation | Both **real smi-tiled reducers** run on small raw arrays behind a fixture loader. API I(q) and GI map values agree with direct reducer calls at `rtol=1e-10`; additional ring/peak fixtures check fit center, q-offset and composite color |
| Cache and jobs | Existing HDF5 scan cache; single active scientific job with bounded batch selection | Restore I(q) after clearing resident results, reject concurrent reductions, cancel and retry |
| Collection and export | Label, pin, overlay, batch export, HDF5, PNG, CSV, explicit proposal destination preview/write | Firefox pins and compares; tests reopen ZIP/HDF5, compare raw per-arc arrays and I(q), and write a fresh folder under a temporary proposal root |

## Reproduce

- `bash build.sh && pixi run --locked test` runs the native workflow suite.
  `tests/test_browser.py` drives Firefox through every page, from unlock and
  search to Process, Collection and Export. It skips only if Firefox is absent.
- `tests/test_workflows.py` checks API behavior and output values. The analytic
  ring fixture isolates calibration and peak fitting from raw data loading.
- `tests/test_raw_reduction.py` exercises transmission and GI from pixels to
  results. Only the Tiled/loader input is substituted; the integrators, native
  job, cache writer and result serialization are real.

## Scope of comparison

The [functional parity backlog](BACKLOG.md) tracks second-pass work by user task.
The newer Finch paths cover hierarchical discovery, analysis of already-reduced
data, frame and multi-scan I(q) cursor comparisons, and explicit batch publication.
`tests/test_workflows.py` also checks mixed-success batch processing, interactive
re-analysis, and refusal of changed, replayed, wrong-cycle or unauthorized
proposal exports. These filesystem checks use temporary directories and simulated
account/permission lookups.

Offline coverage is by workflow, not a claim that every legacy interaction is
identical. Named geometry and correction controls and an advanced JSON editor
feed the same reduction recipe. The frame preview is sampled (at most 512 × 384 spatial
samples), and the restored classic-format reduction cache does not contain all
live detector intermediate stacks or line-cut objects. Reprocess for those
products. Proposal writes create a new folder rather than overwriting existing
analysis. Live refresh uses polling when subscriptions are unavailable or a
non-primary stream is selected.

Operator acceptance on an actual proposal remains open: complete Microsoft
login, inspect a growing acquisition, and compare representative transmission
and per-arc GI outputs, export paths and interactive latency on the workstation.
Tests here used no live facility data and wrote no proposal files.
