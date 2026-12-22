# SMI Finch Vibes

Development workspace for migrating SMI's acquisition and data-browser interfaces
to React and [Finch](https://github.com/bluesky/finch).

The frontend contains a pinned Finch source snapshot with SMI's app shell and data
pages. Read [upstream provenance](UPSTREAM.md) for the exact revisions and local
adaptations, and [the Finch investigation](docs/FINCH-RESEARCH.md) for architecture,
integration gaps, and the proposed first migration slice.

## SMI Browser workstation

The [browser workstation](browser/README.md) searches the SMI catalog, displays
and compares scans, runs reductions, and exports results. Its React frontend
uses this repository's Finch components; its Python service uses the separate
`smi-browser` and `smi-tiled` checkouts. With those checkouts beside this one,
run `pixi run local-browser` from the repository root. This builds the browser
and launches it on loopback using its own locked Pixi environment. See the
[workstation guide](browser/README.md#launch) for prerequisites and options.

For an analysis-only session use `pixi run local-analysis`. Its backend serves
no beamline control or Tiled publishing operations. It supports browser downloads
and proposal exports under the launching user's filesystem permissions.

The `local-browser` launcher includes [Control workspace tools](browser/README.md#acquire)
for building QueueServer items, monitoring the on-axis camera and working with
shared samples. It does not start the legacy `smi-acquire` Panel service.

## Frontend development

Use Node 24 LTS (Node 22.12+ is also supported) and npm. From `frontend/`:

```sh
npm ci --ignore-scripts
cp .env-example .env
npm run dev
```

The development app is at `http://127.0.0.1:5173`. The example configuration points
to a local Tiled server. `VITE_TILED_INITIAL_PATH` is empty for locally copied runs;
set it to `smi/migration` when configuring the SMI catalog. Use the Tiled widget's
sign-in interface. `VITE_*` settings are public build-time values.

Available commands in `frontend/`:

| Command | Result |
|---|---|
| `npm run check` | Type-check the application and library sources. |
| `npm run lint` | Check source and Storybook lint rules. |
| `npm run test:run` | Run the offline suites with two workers. |
| `npm run build:app` | Build the SMI application into `dist-app/`. |
| `npm run build` | Build the vendored ESM component library into `dist/`. |
| `npm run storybook` | Browse upstream examples locally on port 6006. |
| `npm run build-storybook` | Build the interactive documentation. |

The offline command excludes `*.live.test.ts`; the ordinary unit suites use
simulators and mocked transports. Some Storybook examples use configured backends,
so choose the explicitly simulated stories for backend-free exploration.

## Optional local Tiled examples

The example Pixi environment supports Linux x86-64 and aarch64. The manifests
allow Tiled 0.2.23 and newer; the lockfiles select the tested versions.
Set `TILED_SINGLE_USER_API_KEY` in your environment using your normal credential
handling before starting the local server or copying examples; both use the same
value. From the repository root:

```sh
pixi install --locked
pixi run serve
```

`config.yml` uses local SQLite/DuckDB storage and an in-memory streaming cache.
It accepts the localhost and loopback development origins. In a separate terminal,
the existing copy helper accepts explicitly selected run UIDs:

```sh
pixi run fetch-examples RUN_UID
```

This command reads the selected runs from the SMI service and writes their data to
the local catalog. A normal authenticated Tiled session is required. Large runs
can contain substantial image stacks; the helper copies the selected runs in full.

## Source layout

- `frontend/src/app/`: SMI shell, pages and catalog configuration.
- `frontend/src/api/`: Finch Tiled, QueueServer and Ophyd transports/hooks.
- `frontend/src/components/`, `frontend/src/features/`: Finch components.
- `frontend/src/lib/ophyd-sim/`, `frontend/src/lib/qserver-sim/`: browser simulators.
- `frontend/src/stories/`, `frontend/.storybook/`: interactive upstream reference.
- `frontend/src/testing/`: offline tests and separately selected live tests.
- `frontend/Containerfile`: application container targets.

The frontend remains a prototype. SMI experiment composition, reduction,
calibration, and sample persistence integration are described in the research note.
Finch's BSD-3-Clause notices are retained in `frontend/LICENSE`.
