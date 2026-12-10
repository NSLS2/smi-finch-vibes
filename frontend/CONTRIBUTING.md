# Developing SMI Finch Vibes

Use Node 24 LTS and the checked-in npm lockfile. From this directory:

```sh
npm ci --ignore-scripts
npm run check
npm run lint
npm run test:run
npm run build:app
npm run build
```

`npm run storybook` provides the interactive upstream reference. Build its static
version with `npm run build-storybook`. Choose simulated examples for work without
backends; default component stories may use configured service URLs.

## Ownership

The [source manifest](../UPSTREAM.md) identifies the imported Finch revision and
the SMI adaptations. Keep new SMI pages and domain integration in `src/app/` or a
clearly named SMI feature. Generic reusable improvements can be proposed to
[upstream Finch](https://github.com/bluesky/finch).

Preserve upstream's BSD-3-Clause notices. This package is private; npm and
upstream Storybook publication are handled in their owning projects.

## Verification

Run the affected tests after a change and the full offline suite after a source
or dependency refresh. `test:run` uses two workers and excludes the live-server
test file. Fixtures and injected transports should model meaningful contracts,
including failure, reconnect, path selection and array interpretation.

The Python fixture environment is managed at the repository root with Pixi.
Hardware plans, device writes, and shared-service data access are separate tasks
from source development. App settings prefixed `VITE_` are public browser values.

Follow the repository's applicable Git/commit policy and run its checks before
committing. Record the relevant upstream source pins when updating vendored code.
