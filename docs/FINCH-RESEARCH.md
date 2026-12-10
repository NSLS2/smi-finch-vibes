# Finch investigation for the SMI interfaces

2026-10-29 · Source-backed architectural assessment and migration proposal.
Revisions and local verification are in [UPSTREAM.md](../UPSTREAM.md).

## Assessment

**Finch is a strong candidate for a shared React interface for `smi-browser` and
`smi-acquire`.** Its useful foundation is the combination of beamline components,
Tiled clients, QueueServer clients, and testable transports. SMI's experiment and
analysis rules can be exposed through Python APIs while the interactive interface
is rewritten in React.

The recommendation is to reuse Finch at the component and client layers, retain
the Python scientific/acquisition libraries as the domain implementation, and
prove one complete data-view workflow before widening the port. This is a design
recommendation, not an already implemented SMI service architecture.

## What Finch supplies

Finch is a browser-side React/TypeScript component library with a reference app
and Storybook. The inspected stack uses React 18, React Router 7, TanStack Query 5,
Vite, Tailwind 3/Radix UI, Plotly, and canvas-based camera displays. It is
BSD-3-Clause licensed.

The normal extension mechanism is React composition: app-specific pages,
component props/callbacks, hooks, and injectable clients. A typical application
uses `BrowserRouter`, `QueryClientProvider`, and `FinchConfigProvider`.
Current source exports `FinchAppLayout`; `HubAppLayout` remains a deprecated alias.
The layout supports static sidebar routes and URL-addressable page tabs.
Run UID selection needs app-owned routing/state rather than placing a literal
`/runs/:uid` template in its static sidebar configuration.

| Area | Useful Finch foundation | SMI-specific integration |
|---|---|---|
| App shell | Navigation, headers, page tabs, layout and form components | Shared project/sample/run selection and SMI pages. |
| Data discovery | `TiledLookup` wraps `@blueskyproject/tiled`; initial path, pagination, selection callbacks and authentication options | Proposal/cycle filters, metadata conventions and per-stream selection. |
| Data access | Current `TiledAPI` clients/hooks support metadata, filtered searches, distinct values, arrays, tables, cancellation and cache invalidation | Correct field/stream/frame identity, bounded data fetching and domain interpretation. |
| Plots and images | Scatter/heatmap components, data selectors and camera canvases | Linked frame cursors, detector orientation, ROIs, masks and quantitative values. |
| Acquisition | Queue/history/RunEngine UI, allowed-plan forms, QueueServer HTTP and socket clients | `ExperimentSpec`, holder/sample identity, preparation and plan-generation semantics. |
| Devices | Ophyd PV/device hooks, controller widgets and camera transports | SMI device mapping, camera-to-stage transforms, bookmarks and command coordination. |
| Development | Storybook, mocked clients, `ophyd-sim` and `qserver-sim` | Deterministic SMI fixtures and tests against the Python domain contracts. |

Some simulator/provider examples import `@/lib/...` and `@/api/...`: these are
source-tree aliases. Check the actual package export map before using those
examples from a separate npm-consuming application.

## Backend connections

Finch's backend guide identifies three independent service interfaces:

1. **Tiled HTTP**, plus Tiled WebSockets in the current source snapshot, for data.
2. **bluesky-httpserver** in front of QueueServer for queued execution and state.
3. **ophyd-websocket** for PV/device subscriptions and camera frames.

Finch does not run Python reduction or Bluesky generators in the browser. The
proposed SMI split is:

```text
SMI React pages + Finch
  ├─ Tiled client ─────────────── data, metadata, selected-frame reads
  ├─ SMI Python API (proposed) ── smi-acquire core / smi-tiled / sample stores
  ├─ QueueServer HTTP client ──── worker-side smi-plans + profile devices
  └─ device/camera transport ──── a configured SMI backend
```

The Python API is an integration seam to implement, not a service found in this
prototype. Existing sample/list persistence belongs behind that seam.

### `smi-acquire`

The strongest reuse boundary is its JSON-safe `Project` / `ExperimentSpec` model,
with named device references and ordered axes, plus the existing Python code
generator and dry-run machinery. Port the sample spine, recipe editors and camera
interaction into React; initially send specifications to the same Python core for
script generation and validation.

Preserve stable sample IDs, reviewed order, holder/list materialization, nominal
and refined positions, metadata, and relative-grid meaning. The latest local
bookmark refinement is more current than the older design prose.
The separate QueueServer adapter still needs semantic parity: having a Finch
queue widget does not complete the `QueueServerExecutor` implementation or make
its flat payload identical to the app specification.

Sources: `../../smi-acquire/README.md`, `src/smi_acquire/spec.py`, `project.py`,
`codegen.py`, `dryrun.py`, and `execute.py` in that repository. The inspected
checkout had local modifications over `40957e9585ea58a99680673b53048e312ccb66c7`;
that SHA alone does not pin those working-file changes. Canonical ownership and
queue distinctions are [AW-08](../../smi-knowledge/knowledge/swaxs-acquisition-workflow.md#aw-08)
and [AW-11](../../smi-knowledge/knowledge/swaxs-acquisition-workflow.md#aw-11).

### `smi-browser`

Reuse `smi-tiled` for transmission/GI reduction, geometry and calibrant handling.
The React app should request those operations/results through a Python boundary,
including progress, cancellation, cache identity and processing provenance.

The current browser's useful requirements include metadata/baseline views,
linked scalar/image exploration, stream-aware caching, multiple ROIs with derived
scalar columns, masks, reduction and I(q) comparisons. Finch supplies much of the
interaction machinery; these scientific semantics still need a deliberate port.

Sources: `../../smi-browser/README.md`, `docs/browser_sso.md`, and
`.opencode/skills/smi-data-views/SKILL.md` in that repository. Its checkout had local
modifications over `b7dd4d09616f9869bb86806095254b4877114fbd`.
Use the existing [stream/consumer distinctions](../../smi-knowledge/knowledge/data-geometry-provenance.md#dp-04)
when choosing fixtures and assessing parity.

## Compatibility findings that affect the first port

### Releases and source are substantially different

The original SMI checkout contained a copied Finch 0.1.8 tree. At lookup time npm
`latest` was 0.1.10; npm `alpha` was 0.1.11-alpha.3. Current `main` carries the same
alpha version string but has later API work, including the 2026-10-16 Tiled socket
addition. The workspace now incorporates that explicitly pinned `main` snapshot.

Current source uses modular ESM output, external dependencies and TanStack Query
as a peer. The stable release uses the older bundled ES/UMD layout and has Query
as a direct dependency. Upstream issue 56 reports the associated provider-context
problem. React 19 is still documented as unsupported (issue 26), despite the
permissive peer range. React 18 is the verified starting point here.

### Generic image widgets need a scientific data adapter

`frontend/src/components/PlotlyHeatmapTiled.tsx`, including current upstream,
decodes little-endian int32 values unconditionally, handles only 2D/3D layouts,
constructs a `block` parameter from the frame number on `links.full`, and performs
plain fetches outside the current authenticated Tiled client.

That implementation is not a general dtype/chunk/frame contract. A production
SMI viewer should use metadata-aware array requests, explicit frame slicing, and
the appropriate authenticated client. Validate float/integer data, multi-frame
chunks, extra leading dimensions, non-primary streams, ordering and orientation.

The newer `arraySlicing.ts` API supports stack indices and a byte-budget-based
display stride. Its default budget is 1,000,000 bytes, and it can fall back to an
unstrided read when structure lookup fails. A preview budget is not a hard bound
or a quantitative ROI/reduction data guarantee. Carry the sampling transform into
display coordinates and compute science on the intended original data.

### High-level run plots contain layout assumptions

The current multi-run scatter hook searches a run's `primary` stream and constructs
`primary/internal`. These are convenience assumptions to test against the selected
SMI catalog layout, not a universal BlueskyRun schema. Lower-level Tiled hooks
offer the flexibility needed for stream-aware SMI views.

### Authentication is a real integration task

The Tiled viewer documents API-key, bearer and OIDC support, but browser login
requires a supported server callback/return configuration. The browser repository's
2026-10-01 SSO note records a device-code workflow and limitations of the observed
server redirect. A React rewrite by itself does not establish code-free Microsoft
SSO. Finch's own Tiled client and the embedded viewer also have separate client
instances; configure both through their supported interfaces.

The SMI app now supplies public service URLs and uses runtime sign-in. The upstream
provider's whole-config logging was removed in this workspace.

### Queue transport and device transport have different responsibilities

The current QueueServer client documents server-version-dependent GET-body
limitations for browser task-status/result queries. Its stated live reference is
RE Manager 0.0.19. In that configuration, script upload/function execution cannot
be followed by ordinary browser task-result polling; check the actual server
contract or use the proposed Python adapter before choosing that path.

`ophyd-websocket` describes itself as experimental and does not support
`ophyd-async`. Its camera stream is normalized JPEG, suited to live camera display.
It specifically recommends saved detector data for large X-ray images. SMI's
on-axis camera and quantitative Pilatus frames therefore need different treatment.
Its documentation also distinguishes REST queue-busy checks from socket commands;
the SMI interaction coordinator must preserve the existing execution semantics.

### Streaming and simulation have explicit limits

Current Finch Tiled subscriptions require a configured Tiled streaming cache and
are per-node. A run-container subscription does not automatically receive every
nested table or detector update. Array messages can carry entire payloads; a
notification is not necessarily a small transfer. HTTP remains the recovery/source
of truth for existing data and missed updates. The fixture config enables a local
memory cache; compatibility with a deployed service is still an integration check.

Finch's queue simulator models UI state transitions, not actual Bluesky plan
execution or scientific data. The separate device/PV/camera transport seams must
each be configured in a fully simulated screen. Use the Python dry-run/contract
tests to assess generated-plan semantics.

## Performance: what to measure

Current upstream has useful mechanisms: modular packaging, query caching,
cancellation, metadata-first column lookup, single-frame/strided reads and
callback-driven sockets. These are promising design features, not an SMI benchmark.

Measure initial JS transfer, time to first run list, cold/warm frame latency,
network bytes, browser memory after sustained frame scrubbing, dropped/stale
responses, and request count with multiple panels open. Test the actual detector
shape/dtype and catalog cardinality. Separate camera frame rate from diffraction
image loading and reduction throughput. The initial refreshed app build still
reported a large Plotly-containing bundle; route splitting and render profiling are
appropriate follow-ups when building the first SMI page.

## Recommended first migration slice

1. Build a **run browser → scalar plot + linked detector frame** page from the
   refreshed clients, using bounded offline fixtures first.
2. Exercise empty/error/auth-expiry states, arbitrary stream selection, frame
   ordering, dtype and image orientation. Record latency/bytes/memory alongside
   correctness rather than optimizing only perceived smoothness.
3. Add the Python reduction boundary and compare results/provenance with the
   existing browser on the same selected inputs.
4. Port the `Project`/`ExperimentSpec` editor and generation preview, retaining the
   existing Python rules. Then integrate the sample camera/bookmarks and reconcile
   the separate queue payload/execution path.

An initial HTTP API can be small: catalog-independent project/spec validation and
script generation, plus explicit reduction jobs. A broad backend framework or a
new scientific data model is not needed to test this split.

## Primary references and research scope

- [Finch README and setup](https://github.com/bluesky/finch/blob/35fafc9af01c7b3d71d1ee7298df79f73217a5e7/README.md)
- [Interactive component library](https://blueskyproject.io/finch/)
- [Backend setup](https://github.com/bluesky/finch/blob/35fafc9af01c7b3d71d1ee7298df79f73217a5e7/src/stories/BackendSetup.md)
- [Tiled API, slicing and streaming](https://github.com/bluesky/finch/blob/35fafc9af01c7b3d71d1ee7298df79f73217a5e7/src/api/tiled/README.md)
- [QueueServer API and browser limitations](https://github.com/bluesky/finch/blob/35fafc9af01c7b3d71d1ee7298df79f73217a5e7/src/api/qServer/README.md)
- [Ophyd simulator](https://github.com/bluesky/finch/blob/35fafc9af01c7b3d71d1ee7298df79f73217a5e7/src/lib/ophyd-sim/README.md)
- [QueueServer simulator](https://github.com/bluesky/finch/blob/35fafc9af01c7b3d71d1ee7298df79f73217a5e7/src/lib/qserver-sim/README.md)
- [Tiled viewer](https://github.com/bluesky/tiled-viewer-react/blob/024ada795a3e2753453a78b0297b6c0a31d2803d/README.md)
- [Ophyd WebSocket](https://github.com/bluesky/ophyd-websocket/blob/513b67b04bfac510082ff57d791f6f80c0bc141a/README.md)
- [React compatibility issue](https://github.com/bluesky/finch/issues/26),
  [Query provider issue](https://github.com/bluesky/finch/issues/56),
  [proposed histogram/mask widgets](https://github.com/bluesky/finch/pull/69)

Issue/PR state was observed on 2026-10-29; the histogram/mask PR was open, so those
widgets were not counted as merged features. Repository docs' live-test claims are
attributed upstream reports. This session inspected sources and performed local
software checks, without querying SMI data or starting operational services.
The NSLS-II docs lookup failed because no token was mounted; facility guidance
should be rechecked after host authentication is available.
