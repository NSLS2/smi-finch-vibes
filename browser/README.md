# SMI Browser Finch

Single-user SMI workstation for searching Tiled, inspecting frames, reducing
transmission/GI scans and exporting results. All eight analysis pages are React
views. Finch provides the header; Plotly renders locally. FastAPI serves the
application and calls the existing Python data and reduction libraries. No
Panel server, embedded classic view, Bokeh document or external plot CDN.

## Launch

From the repository root, choose the entry point:

- `pixi run local-analysis`: catalog, logbook, reductions, published-result reads,
  ZIP downloads, and confirmed proposal-directory exports. This builds a separate
  analysis frontend and serves no acquisition, QueueServer, or Tiled publishing
  operations, even when beamline credentials are present. For proposal exports,
  run it as your personal OS account on a host with the proposal mount.
- `pixi run local-browser`: the beamline workstation, including the same analysis
  views plus Acquire, QueueServer, and Tiled publishing. This keeps the existing
  launch command and hardware options.

Both are currently single-user Linux launchers and use the sibling source trees
described below. The split does not yet provide standalone cross-platform installs.

```sh
cd ~/git/smi/smi-finch-vibes
pixi run local-browser
```

Open <http://127.0.0.1:5017/browser> and enter the **workstation password**
printed on your terminal. Use **Microsoft sign-in** for Tiled if your usual
cached Tiled session has expired. **Lock workstation** clears the local browser
key; **Tiled logout** explicitly clears the user's cached Tiled session. Stop
the process with Ctrl-C. `--port` changes the loopback port.

The root task prepares dependencies and builds the frontend as needed. Use a
Linux x86-64 workstation with Pixi and Node/npm (Node 24 LTS or 22.12+).
To build and test manually, run these from `browser/`:

```sh
# From browser/, build this repository's Finch component library first.
(cd ../frontend && npm ci --ignore-scripts && npm run build)
pixi install --locked
bash build.sh
pixi run --locked test
```

The Linux Pixi lock does not contain Panel or Bokeh. The launcher uses local
source modules from `../../smi-browser` (`SMI_BROWSER_SOURCE` can override this)
and `../../smi-tiled/src`. Place these two checkouts beside `smi-finch-vibes`.
Neither sibling is launched. `build.sh` uses the lockfile-installed `node_modules`
and built library in `../frontend` (`FINCH_FRONTEND` can override this).

## Acquire

Open **Workspace → Acquire** in the same `pixi run local-browser` session.
This React tab uses the browser's FastAPI process, local password and existing
`QSERVER_HTTP_SERVER_URI` / `QSERVER_HTTP_SERVER_API_KEY`. No Panel app,
second port, separate acquisition interpreter or Tiled sign-in is involved.

- **Experiment:** choose an allowed worker plan. For `acquire_from_spec`, enter
  the sample label, geometry, detectors and exposure in seconds. Append energy,
  incidence, motor or temperature sweeps by entering their points; the ordered
  axes and optional fields such as `md` or `align` are also editable as JSON.
  A sample label alone does not move the stage. Other worker plans accept
  JSON positional and keyword arguments. Review the actual plan item and confirm
  **Add acquisition to queue**. A returned UID is a queue receipt. The shared
  queue's existing autostart setting determines whether processing starts.
- **Camera:** displays direct CA/PVA frames and exposure readback. The tab reads
  `--live-camera-config PATH`, then `BEAM_IMAGE_CONFIG`, then the installed
  `~/smi-acquire/config/microscope.local.yaml`. That last path is only a YAML
  file; Finch can use a copy elsewhere without the legacy application installed.
  The beam outline, XY/Z readbacks, marked positions and paths use display-pixel
  calibration. In **Move**, click for a preview; with reviewed piezo moves
  enabled, click again within 20 display pixels of that mark to confirm, or use
  the Move button. A different click replaces the preview; Esc cancels it.
  The Huber stack is preview-only. The lighting slider controls **camera
  exposure** on a logarithmic scale and sends one `mv` on release.
- **Microscope scan tools:** choose **Line X**, **Line Y**, or **Grid**. Click
  the image for an absolute piezo center, use the current XY, or check records
  from the Redis sample list. Enter the span and point count, inspect the
  overlay, and confirm the queue items. Grid order is outer Y, inner X; only
  the drawing is downsampled. **Sample points** queues a count per checked
  sample. For saved samples Finch submits a batch of `load_sample` plus
  measurement pairs. It requires the recorded mount, versioned lab positions,
  a configured recall cap, and a queue that stops on failure. Markers for
  other holders are references only. The overlays show piezo XY at the current
  stack orientation; they do not reposition the Huber or establish a mount.
- **Camera status strip:** green is ready, blue is running, red is a closed
  worker; disconnected, locked or paused states are labelled separately.
  The photon-shutter graphic reads its actual `Pos-Sts`; **Queue shopen** and
  **Queue shclose** append ordinary plans, independent of the graphic. The
  attenuation factor is calculated from the 24 foil position enums, measured
  Bragg angle and the profile's calibrated SMI tables. Missing readbacks or
  tables show **Unknown**. `SMI_PROFILE_SOURCE` can override the default
  `~/.ipython/profile_collection` location of those tables (no startup run).
- **Bookmarks:** the camera and bookmark pages can read the existing shared
  magazine, holders and samples. `--bookmarks` enables edits via QueueServer, including
  verified physical-mount records, sample capture and metadata edits. See
  [worker registration](acquire/README.md) for the new `edit_sample_bookmark`
  plan. Without it the records remain browsable. Selecting a record never moves
  hardware; recall uses `load_sample` with its version and travel cap.
- **RunEngine:** displays capabilities, pending items and completion history.
  `--queue-controls` enables start, stop after current, cancel stop, pause,
  resume and reviewed idle-worker reload. The **QueueServer** tile provides
  the existing live console, history editor and autostart control.

Hardware writes use named worker plans. To enable the **commissioned** camera
exposure and piezo jog bindings in the same launcher, for example:

```sh
pixi run local-browser --exposure-device oav_acquire_time --piezo-jogs --bookmarks --queue-controls
```

`--click-move-max-um` and `--bookmark-goto-max-um` take operator-selected
per-axis travel limits and are off by default. `pixi run local-browser --help`
lists the single-axis jog and step options. A submitted immediate command is
tracked separately from its eventual history result. If the acknowledgement is
lost, check history; Finch does not retry the write.

This ports the workstation handoff and adds queued experiment composition.
The legacy guided project/interview editor, proposal workflow, script export,
full microscope calibration/region editors and local dry-run workflow are not
part of this slice. No live operation uses a local RunEngine.

## Live QueueServer controls

Select **Workspace → QueueServer** after unlocking the workstation. No Tiled
sign-in or selected scan is required. The tile shows the manager, queued and
running plans and history on the left. Switch between **Add Item**, **Console
output** and **Settings** on the right without losing a draft. The toolbar beside
the manager and worker status has **Open worker environment** and **Close worker
environment**. Close is enabled for an idle worker. Click **Confirm open** or
**Confirm close** in the toolbar; Finch shows when the manager accepts the
request and when its status confirms the change. **Queue autostart** shows the
manager's current setting. Turn it on to process queued items automatically,
including items submitted by other clients. Turning it off does not stop a
running plan. The console checks for output
every two seconds and follows the newest line. Uncheck **Follow latest** to
read older output while polling continues. Use **Add Item** to prepare a plan;
adding it to the queue and executing it immediately are separate actions. The
confirmation shows the requested operation. Opening the tile only reads state.

The Python service uses the launcher account's `QSERVER_HTTP_SERVER_API_KEY`.
It connects to `https://xf12id2-smi-qs1.nsls2.bnl.gov` by default; set
`QSERVER_HTTP_SERVER_URI` before launch to use another HTTPS QueueServer.
The QueueServer key stays on the server. Locking the workstation or leaving
the tile stops the view; it does not stop a plan already running.

## Working with scans

**Workspace → Derived logbook** browses `smi/derived` newest first using the
same Tiled reader as the scan catalog. It works without selecting a scan.
Click a task or product to read all its recorded metadata (including parameters
and results when present); click a stored variable to inspect its values.
Scroll the compact entry list to load older records automatically, or choose
**Load more entries**. Child lists and large array values have page controls.
Use the `smi/derived` breadcrumb to return to your place, or **Refresh data**
to start again at the newest entries.

1. Start in **Tiled catalog** and browse **cycle → proposal → project → scans**. Each level shows matching
   scans and the choices beneath it. The initial cycle is the current facility
   cycle, or the remembered choice in this browser session. **Search**
   refines that scope; **Find on this page** filters just the current 25 rows.
   **Select newest matching scans** takes a bounded selection across pages.
   Click a scan to select it; check additional scans for comparison. On analysis
   pages, hover over **Scans** below the workspace tiles to preview the same results,
   or click it to keep the picker open. Escape or **Close** dismisses it.
2. **Metadata**, **Primary** and **Baseline / Config** show the selected data.
   The first selected UID is primary. Choose the stream explicitly for per-arc
   data. In **Explore**, click a scalar point to move the detector cursor.
   Detector previews are decimated in display coordinates; ROI statistics and
   line profiles use the original pixel values. Draw rectangles with Plotly's
   toolbar, name them, then compute. A draft doesn't replace a cached ROI until
   you save definitions or compute. **Grid** pages through frames.
3. **Process** runs the smi-tiled reducer for the **whole UID**, using its own
   stream/geometry resolution. The scalar/Explore stream selector does not
   override this. Set geometry and bin counts; use the parameter editor for
   masks, line cuts, peak definitions and advanced kwargs. Batch processing uses
   the same settings for all selected UIDs. Cancellation stops at the next
   progress checkpoint. Earlier completed scans remain available.
4. Draw analysis bands on reduced maps to extract cuts or fit peaks without
   repeating integration. **Compare I(q) curves** lets you sample reference and
   probe q values, normalize at the reference and offset curves into a waterfall.
   Frame and scan comparisons use the same controls. Add reduced scans to
   **Collection** to label, pin or overlay I(q).
5. **Export → Publish to Tiled** shows the `smi/processed/<source_uid>` destinations.
   Confirm to publish a new revision for each selected scan. Process alone
   never publishes. Export requires a full transmission reduction in memory
   and the local SMI writing key; disk-cache previews and GI results do not
   contain the same set of products. Tiled reads use your login, and the writer
   copies the migration run's access tags. Collection file exports are separate.
6. **Published reductions** shows how many publications your login can see for
   the first selected UID, including proposal-grouped results. Open it for the
   latest revision, or choose an earlier one by timestamp and revision ID.
   Leave Frame blank for merged curves and maps; select a frame for detector
   maps and radial profiles. Browsing does not replace your local Process result.

### Who can write proposal files?

Launch Finch **as your personal OS account with write access to the proposal
folder**. Tiled sign-in grants catalog access only; it cannot change the user,
group memberships or ACLs of the running process. Finch refuses proposal writes
as `xf12id`, or when it cannot identify the OS account. See the facility's
[proposal directory permissions](https://docs.nsls2.bnl.gov/docs/explanations/concepts/storage.html#proposal-directories).

The collection file-export preview shows the selected scans, formats, naming
pattern and destination. Confirm once to write into a fresh folder. A preview
is single-use, expires after ten minutes, and does not create directories.

Frames, ROI products and the cacheable subset of reduction results are stored
in `${XDG_CACHE_HOME:-$HOME/.cache}/smi-browser-finch/scans/`. Full in-memory
results and collections belong to the current workstation session. See the
[acceptance examples and remaining differences](MIGRATION.md).

For completed scans, Finch retains up to 32 run handles per workstation login,
including the active stream's detector handles. Live and unfinished scans resolve
fresh structure. On flat composite streams the bulk scalar-table read is deferred
until a cache miss. Detector requests use a physical tuple path where supported
and apply the frame slice before converting to NumPy. See the [SMI Tiled access
guide](../../smi-tiled/docs/source/reference/scan-loading-performance.md#efficient-tiled-access).
`tests/test_browse_access.py` checks metadata routes, pixel bytes, and exact
frame values using the installed Tiled client and an offline HTTP transport.

The [second-pass backlog](BACKLOG.md) tracks remaining differences against the
[original functional specification](../../smi-knowledge/SMI-BROWSER-FUNCTIONAL-SPEC.md).
`Workstation(backend=...)` selects the reduction adapter in Python.
`reduction_backend.SmiTiledBackend` is the current implementation; it owns
reduction, result projection, calibration, derived analysis, cache restoration
and export of scientific products. The request cannot select an import path.
