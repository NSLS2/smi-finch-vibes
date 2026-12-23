# Upstream refresh — 2026-10-29

Source snapshots were retrieved from public GitHub commit archives and applied to
the working tree on `chore/refresh-finch-upstream-2026-10-29`.
The starting local commit was `e248fa5684b7da94e91ff468ea03e50a7d416854`.

| Source | Imported revision | Scope |
|---|---|---|
| [NSLS2/smi-finch-vibes](https://github.com/NSLS2/smi-finch-vibes/tree/0389ab1234082474919a794a588c3f178ba10e37) | `0389ab1234082474919a794a588c3f178ba10e37` (2026-10-25) | Latest SMI catalog scoping and Python lockfile baseline. |
| [bluesky/finch](https://github.com/bluesky/finch/tree/35fafc9af01c7b3d71d1ee7298df79f73217a5e7) | `35fafc9af01c7b3d71d1ee7298df79f73217a5e7` (2026-10-16) | Components, APIs, ESM packaging, simulators, stories, tests and supporting assets under `frontend/`. |

Archive SHA-256 values:

- SMI: `d9b789e8096c827ae1a7b48e67769cc75c29abfb77f084bef69d53fcdf580082`
- Finch: `0c2ad74cc9a4ec05788b4289f2bf735f96708db49e4aeaf25d1b4de6f298d65f`

## Version interpretation

Finch's source manifest still says `0.1.11-alpha.3`, but this commit includes later
changes. The npm `alpha` tag pointed to `31b33f4e24ada683b14408f860a9f98b6a5ccd77`;
the npm `latest` tag was `0.1.10` at
`1794ee8afaf9d2e706ba2685904e79438797213b`. Both were published on 2026-09-30.
Use the source SHA to identify this workspace's actual Finch implementation.

The source import replaced 72 existing files and added 451 before the local
adaptations below. Sixteen obsolete files were removed as part of the upstream
layout/API reorganization. Counts describe the import, not a completed application.

## SMI adaptations

- The SMI app entry, existing data pages, branding assets, container build and
  static-app Vite configuration are integrated with the new `FinchAppLayout`.
- `src/app/config.ts` centralizes the catalog prefix. The heatmap selector accepts
  `initialPath` and `reverseSort`, carrying the SMI upstream scoping through props.
- `package.json` identifies a private `smi-finch-vibes` workspace. Dependencies are
  refreshed within upstream's compatible ranges and locked in `package-lock.json`.
  Upstream's npm/Storybook publishing commands and Husky installer are omitted.
- Upstream `.github/`, `.husky/`, and `Repo Instructions.txt` are not vendored;
  the repository has its own workflow and contributor entry points.
- Both Vite builds retain the SMI proxy/TLS configuration. Public Vite settings are
  preserved individually; loading a TLS key is limited to a serve command. Local
  server defaults point to loopback/local backends.
- The app passes service URLs through Finch configuration and uses Tiled's runtime
  sign-in UI. Full configuration logging was removed from `FinchConfigProvider`.
- SMI shell styling uses BNL color/font tokens. The data widgets remain upstream
  components, ready for the scoped migration described in the research note.
- A missing `startPath` memo dependency in the upstream multi-run plot hook was
  corrected. Plotly titles use the object form accepted by the refreshed type
  definitions, and obsolete lint suppressions were removed. Library behavior
  otherwise follows the imported source.
- The fixture environment supports both Linux architectures, Python 3.12 and
  Tiled 0.2.20. The example-copy key comes from the environment and an empty UID
  selection is rejected. The local Tiled configuration enables streaming.

## Verification

Environment: Linux x86-64, Node `24.21.0`, npm `11.19.0`, Pixi `0.83.0`.
The refreshed lockfile resolves React `18.3.1`, React Router `7.18.5`, TanStack Query
`5.105.0`, Tiled viewer `0.0.34`, Vite `6.4.5`, Vitest `4.1.12`, Storybook `8.6.19`,
and Axios `1.21.0` within the supported dependency families.

| Check | Result |
|---|---|
| `npm ci --ignore-scripts` | Passed with the refreshed lockfile. |
| `npm run test:run` | **86 suites / 1,353 tests passed**; live-server file excluded. |
| Plotly compatibility follow-up | Both affected suites passed, 20 tests. |
| `npm run lint` | Passed, zero errors/warnings. |
| `npm run build:app` | Passed, including TypeScript checking. |
| `npm run build` | Passed; every declared package export target exists. |
| `npm run build-storybook -- --quiet` | Passed with telemetry disabled. |
| `pixi lock` | Resolved Linux x86-64 and aarch64, Tiled 0.2.20. |
| `pixi install --locked` | Passed on Linux x86-64. |
| Tiled config / copy-helper check | The installed Tiled parser accepts the local config; an empty UID selection stops before connecting. |
| `git diff --check` | Passed. |

The refreshed Plotly type definitions required title objects; the first build
identified that mismatch and the corrected build/tests passed. The library CSS
filename is explicitly kept consistent with the export map after renaming the
private workspace.

The SMI app's minified JS bundle is about **6.01 MB (1.83 MB gzip)** in this build.
Vite reports large-chunk warnings, and the upstream Storybook toolchain reports
its own eval/deprecation warnings. JSDOM reports its unavailable canvas context in
one passing mocked harness. These results establish build/test compatibility,
not browser rendering performance, scientific data/geometry parity, or deployed
backend compatibility. The next checks are in `docs/FINCH-RESEARCH.md`.
