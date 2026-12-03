# SMI Browser Finch

Single-user SMI workstation for searching Tiled, inspecting frames, reducing
transmission/GI scans and exporting results. All eight analysis pages are React
views. Finch provides the header; Plotly renders locally. FastAPI serves the
application and calls the existing Python data and reduction libraries. No
Panel server, embedded classic view, Bokeh document or external plot CDN.

## Launch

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

## Working with scans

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
   **Collection** to label, pin or overlay I(q). **Export**
   offers a ZIP download or a preview followed by an explicit write to a new
   folder in the resolved proposal/project analysis directory. Raw detector data
   is opt-in with HDF5. Download and workstation export use the same writer.

### Who can write proposal files?

Launch Finch **as your personal OS account with write access to the proposal
folder**. Tiled sign-in grants catalog access only; it cannot change the user,
group memberships or ACLs of the running process. Finch refuses proposal writes
as `xf12id`, or when it cannot identify the OS account. See the facility's
[proposal directory permissions](https://docs.nsls2.bnl.gov/docs/explanations/concepts/storage.html#proposal-directories).

The preview shows the selected scans, formats, naming pattern and destination.
Confirm once to publish into a fresh folder. **Process → Configure reduction
with proposal export** applies that confirmation to one batch and exports its
successful reductions. A preview is single-use, expires after ten minutes, and
does not create directories. ZIP download remains separate from publishing to
proposal storage. There is no `tiled/processed` writer yet.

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
