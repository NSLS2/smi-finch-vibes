
# SMI Finch Vibes

This frontend is a private application consuming `@blueskyproject/finch@0.1.13`
from npm, with React and React DOM 18.3.1. Its own package version is not the
installed Finch version.

```bash
npm ci
npm run dev
npm run build:app
```

The app uses the published Finch configuration provider, layout, Tiled finder,
heatmap and plotting components. The local Plot Maker remains an SMI customization:
it retains the `VITE_XAS_SCATTER_X` / `VITE_XAS_SCATTER_Y` defaults, server ordering
and `smi/migration` paths, but uses Finch's new `TiledAPI` client. Existing `VITE_*`
service configuration is still passed to Finch.

Finch's stylesheet is loaded in a separate CSS layer so the application's Tailwind 4
utilities can override it. The older copied components and their Tiled 0.0.30
dependency remain for compatibility and tests; the app's Finch dependency uses
Tiled viewer 0.0.34. They are not a second published Finch package.

To update Finch in future, update the npm dependency and lockfile, rather than
changing this application's version or copying upstream source files. Keep React
18 until compatibility with React 19 has been confirmed.

## Tiled browser login compatibility

The Tiled viewer bundled with Finch 0.1.13 opens `auth_endpoint` for external
login. NSLS-II's provider named `pam` is external Microsoft authentication:
its `auth_endpoint` is a device-code POST endpoint, not a browser login URL.

[The temporary Vite plugin](vite/tiledBrowserAuth.ts) prefers the advertised
`authorize_endpoint`, falling back to `auth_endpoint` for older servers. It
patches the compiled viewer during production builds and tests, failing loudly
if an expected expression no longer matches. It does not patch Vite's dev
server or require a runtime proxy. Review it whenever updating the dependency,
and remove the corresponding workarounds once upstream fixes are published.

The same guarded plugin fixes the viewer's navigation regression with
`initialPath`: paths built from node ancestors and pagination links are already
absolute. Navigation, table and array previews explicitly use absolute path mode
instead of prepending `smi/migration` again. Root listing remains relative.
The table preview parser also accepts RFC 7464 record separators, while keeping
support for newline-delimited JSON.

Both Data and Heatmap supply `/tiled-callback.html` on the app's origin as
`oidcRedirectUrl`. The static callback loads no scripts or external resources.
Tiled must return access and refresh tokens in its callback query for the
existing viewer to finish login; an authorization code alone is not enough.
The viewer reads the tokens from the same-origin popup and closes it.
No client secret belongs in this frontend.

Plot Maker and Heatmap share a session-aware Finch transport scoped to the
configured Tiled base URL. It reads the viewer's saved session at request time,
including login/logout changes, and lets Finch refresh an expired access token
on HTTP 401 and retry once. Concurrent failures share one refresh request.
Explicit API keys retain precedence; URL overrides without an API key are
explicitly anonymous and cannot inherit or refresh the viewer session.
The guarded Vite plugin also patches Finch 0.1.13's refresh race: a response
cannot restore or clear credentials after logout/account switching, and an
old request cannot retry under a changed session. Requests carry an opaque
session generation tied to the saved refresh-token identity, which Finch
0.1.13 preserves during access-token renewal. A late 401 from the same session
retries once with the current access token without another refresh; logout
and account changes still reject the old request. Pending refreshes also
preserve credentials already renewed by another client instead of overwriting
or clearing them.
Remove this patch once the upstream client provides equivalent protection.
The app's shared session boundary cancels pending queries, clears its Tiled
cache, and remounts pages on logout, account changes, or viewer API-key changes.
This also clears local run lists, scan selections, and displayed plots.
Token-storage notifications from the guarded plugin cover changes in the
current tab; browser storage events cover other tabs. Access-token renewal
with the same refresh token does not clear data or reset selections.
Primary tables are discovered under both `run/primary/internal` and the current
`run/streams/primary/internal` layout.

The Heatmap page uses Finch's authenticated metadata and array APIs, not raw
fetches of the absolute links advertised by Tiled. Selected node paths are
resolved against the configured base URL, including a local proxy during
testing. Select a numeric detector array such as `streams/primary/pil2M_image`,
not the `internal` table. Frame controls select the leading dimensions of
image stacks; previews use the client's downsampling with a 1 MB raw-data
budget and JSON values instead of assuming every detector uses 32-bit integers.

After deploying, verify PAM login from both pages, popup closure, and access
to protected SMI data. The automated login tests mock the identity provider;
they do not verify the live Microsoft/Tiled configuration. Token refresh is
covered using simulated expiry and refresh responses.

### Production deployment

The frontend image workflow builds the `prod` Containerfile stage with
`VITE_TILED_API_URL=https://tiled.nsls2.bnl.gov/api/v1`. The Ansible Finch role
already supplies this same build argument when building locally.
Vite embeds this value at build time; setting it on a running container does
not change the static app.

The deployed app connects directly to Tiled over HTTPS. The production image
includes the patched JavaScript and `tiled-callback.html`; its callback uses
the deployed app's own origin. No localhost URL or development proxy is needed.
Tiled must allow the deployed app's origin for cross-origin API requests.
Validate login with the production image, not `npm run dev`, which intentionally
does not apply these compatibility patches.

## Original Finch library usage reference

  ![finch_icon](https://github.com/user-attachments/assets/bf17cfe1-5df5-4fcd-8c4d-3a99982ce2fe)  
  
A React component library for Bluesky beamlines. 

To view components in your browser and see documentation check out our growing [interactive library.](https://blueskyproject.io/finch)


#  Installation

> **New project?** Scaffold a Vite + React 18 + TypeScript app first:
> ```bash
> npm create vite@8 my-app -- --template react-ts
> cd my-app
> npm install react@^18 react-dom@^18
> npm install -D @types/react@^18 @types/react-dom@^18
> ```
> The Vite template defaults to React 19; these commands switch it to React 18. Then follow the steps below.

Once you have your own React app setup, install finch in the root project directory with:
```
npm install @blueskyproject/finch
```

You will also need the following peer dependencies if not already installed:
```
npm install react@^18 react-dom@^18 react-router@^7 @tanstack/react-query
```

Note Finch only supports React V16-18.

## App Setup

Finch components rely on three providers that must wrap your app:

1. **`QueryClientProvider`** — from `@tanstack/react-query`, required for data fetching hooks used by QServer and other components.
2. **`BrowserRouter`** — from `react-router`, required for routing-based components like `HubAppLayout`.
3. **`FinchConfigProvider`** — from `@blueskyproject/finch`, configures backend service URLs and API keys used throughout the library.

```tsx
// main.tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FinchConfigProvider } from '@blueskyproject/finch';
import '@blueskyproject/finch/style.css'; //<--Import this file once at the top level
import App from './App';

const queryClient = new QueryClient();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <QueryClientProvider client={queryClient}>
        <FinchConfigProvider config={{
          tiledApiUrl: 'http://localhost:8000/api/v1',
          tiledApiKey: 'your-tiled-key',
          ophydApiUrl: 'http://localhost:8001/api/v1',
          qServerApiUrl: 'http://localhost:60610/api',
          qServerApiKey: 'your-api-key',
        }}>
          <App />
        </FinchConfigProvider>
      </QueryClientProvider>
    </BrowserRouter>
  </StrictMode>
);
```
You will only need to import `'@blueskyproject/finch/style.css'` once, in your entry point.

All `FinchConfig` fields are optional — only provide the URLs for the services your app uses:

| Field | Description | Default |
|---|---| -- |
| `qServerApiUrl` | URL of the Bluesky Queue Server HTTP API | http://localhost:60610/api |
| `qServerApiKey` | API key for Queue Server authentication | test |
| `tiledApiUrl` | URL of the Tiled data API | http://localhost:8000/api/v1 |
| `tiledApiKey` | API key for Tiled authentication | `undefined` |
| `ophydApiUrl` | URL of the Ophyd WebSocket server | http://localhost:8001/api/v1 |
| `finchApiUrl` | URL of an optional Finch backend API | |

Prefer to use env variables?

```javascript
        <FinchConfigProvider config={{
          tiledApiUrl: import.meta.env.VITE_TILED_API_URL,
          tiledApiKey: import.meta.env.VITE_API_TILED_API_KEY,
          ophydApiUrl: import.meta.env.VITE_OPHYD_API_URL,
          qServerApiUrl: import.meta.env.VITE_QSERVER_API_URL,
          qServerApiKey: import.meta.env.VITE_QSERVER_API_KEY,
        }}>
```

Put your env variables in a `.env` file in the project root, or set them in your terminal.
```
VITE_TILED_API_URL=http://localhost:8000/api/v1
VITE_OPHYD_API_URL=http://localhost:8001/api/v1
VITE_QSERVER_API_URL=http://localhost:60610/api

VITE_QSERVER_API_KEY=test
VITE_API_TILED_API_KEY=a-really-long-key
```

## App.tsx — Using HubAppLayout with Pages

`HubAppLayout` provides a full app shell with a sidebar, header, and routed content area. Define your pages as components and pass them as a `routes` array.

Icons are optional but recommended for the sidebar. [Phosphor Icons](https://phosphoricons.com/) are recommended for consistency with other Finch components.
`TiledFinder` is also available as an alias for `TiledLookup`, using this fork's existing Tiled viewer and props.
```
npm install @phosphor-icons/react
```

```tsx
// App.tsx
import { HubAppLayout, RouteItem } from '@blueskyproject/finch';
import { HouseIcon, GaugeIcon, ChartLineIcon } from '@phosphor-icons/react';
import { TiledLookup } from '@blueskyproject/finch';
import { BeamEnergyPV, Hexapod, Histogram, Bento } from '@blueskyproject/finch';

// Example pages, typically imported from src/pages
function HomePage() {
  return <div>Welcome to my beamline app!</div>;
}

function ControlsPage() {
  return (
    <div>
      <h2>Device Controls</h2>
      <Bento>

        <BeamEnergyPV pv="fake mirror" demo={true} />
        <Hexapod prefix="fake hexapod" demo={true} />
        <Histogram arrayPV="fake array" acquirePV="fake acquire" demo={true} />
    </Bento>
    </div>
  );
}

function DataPage() {
  return (
    <div className="flex flex-col w-full h-full">
      <p>Data visualization goes here.</p> 
      <TiledLookup backgroundClassName='text-slate-700'/>
    </div>
  );
}

function App() {
  const routes: RouteItem[] = [
    {
      path: '/',
      label: 'Home',
      element: <HomePage />,
      icon: <HouseIcon size={32} />,
      isBackgroundTransparent: true,
    },
    {
      path: '/controls',
      label: 'Controls',
      element: <ControlsPage />,
      icon: <GaugeIcon size={32} />,
      isBackgroundTransparent: true,
    },
    {
      path: '/data',
      label: 'Data',
      element: <DataPage />,
      icon: <ChartLineIcon size={32} />,
      isBackgroundTransparent: true,
    },
  ];

  return (
    <HubAppLayout
      routes={routes}
      headerTitle="My Beamline App"
    />
  );
}

export default App;
```

Each route entry supports:
- `path` — the URL path (e.g. `"/controls"`)
- `label` — text shown in the sidebar navigation
- `element` — the React component to render for that route
- `icon` — optional React element shown next to the label in the sidebar
- `isBackgroundTransparent` — when `true`, renders the page with a transparent background and white text as a default (good for separate components on the same page)
- `classNameContainer` — additional CSS classes for the page container


## Alternative Installation - Clone This Repo
Instead of installing Finch into your existing React app, you can install this repository directly and get access to preconfigured layouts and pages.
```bash
git clone https://github.com/bluesky/finch.git
cd finch
npm install
npm run dev
```
The app should be running at [http://localhost:5173/](http://localhost:5173/)

# Requirements
Some components in this library require network access to the Bluesky Queue Server, Tiled, and Ophyd-Websocket. The components are designed to work out of the box with the default ports for each service. 

Specific paths/ports can be set at runtime with environment variables, or alternatively passed in as props to components that need them.

For detailed backend setup instructions, see our [Backend Setup documentation](https://blueskyproject.io/finch/?path=/docs/documentation-backendsetup--docs).

## Related Projects
- [Queue Server](https://github.com/bluesky/bluesky-queueserver)
- [Tiled](https://github.com/bluesky/tiled)
- [Ophyd WebSocket](https://github.com/bluesky/ophyd-websocket)

## Contributing
See [CONTRIBUTING.md](CONTRIBUTING.md) for development and publishing guidelines.
