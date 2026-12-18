import type { Plugin } from 'vite';

function replaceExactly(code: string, pattern: RegExp, replacement: string, count: number) {
    if ([...code.matchAll(pattern)].length !== count) {
        throw new Error('Tiled compatibility workaround no longer matches. Review the installed Finch/viewer version.');
    }
    return code.replace(pattern, replacement);
}

function patchFinchSessionRefresh(code: string) {
    let patched = replaceExactly(code, /e\.__tiledRetried = !0, this\.refreshPromise/g, `
    const refreshSession = this.tokenStorage.read();
    if (e.headers.Authorization && e.headers.Authorization !== \`Bearer \${refreshSession?.accessToken}\`) throw t;
    e.__tiledRetried = !0, this.refreshPromise`, 1);
    patched = replaceExactly(patched, /return e\.headers\.Authorization = `Bearer \$\{s\}`, this\.client\(e\);/g, `
    if (this.tokenStorage.read()?.accessToken !== s ||
        this.tokenStorage.read()?.refreshToken !== refreshSession?.refreshToken) throw t;
    return e.headers.Authorization = \`Bearer \${s}\`, this.client(e);`, 1);
    patched = replaceExactly(patched, /const t = g\(this\.baseUrl\), e = this\.tokenStorage\.read\(\);/g, `
    const t = g(this.baseUrl), e = this.tokenStorage.read();
    const sessionUnchanged = () => {
      const current = this.tokenStorage.read();
      return current?.accessToken === e?.accessToken && current?.refreshToken === e?.refreshToken;
    };`, 1);
    patched = replaceExactly(patched, /return this\.tokenStorage\.write\(\{ accessToken: n, refreshToken: e\.refreshToken \}\)/g, `
      if (!sessionUnchanged()) throw new Error("Tiled session changed during token refresh");
      return this.tokenStorage.write({ accessToken: n, refreshToken: e.refreshToken })`, 1);
    patched = replaceExactly(patched, /throw this\.clearAuth\(\), \(i = this\.authErrorCallback\) == null \|\| i\.call\(this, h\), h;/g, `
      if (sessionUnchanged()) {
        this.clearAuth();
        (i = this.authErrorCallback) == null || i.call(this, h);
      }
      throw h;`, 1);
    // Axios schedules request interceptors after the retry is queued; check again at dispatch.
    patched = replaceExactly(patched, /if \(t\.__tiledNoAuth\) return t;/g, `
    if (t.__tiledRetried && t.headers?.Authorization !== \`Bearer \${this.tokenStorage.read()?.accessToken}\`)
      throw new Error("Tiled session changed before request retry");
    if (t.__tiledNoAuth) return t;`, 1);
    return { code: patched, map: null };
}

// Temporary workarounds for tiled-viewer-react 0.0.34's login and absolute node paths.
export function patchTiledBrowserAuth(code: string, id: string) {
    const modulePath = id.replaceAll('\\', '/').split('?')[0];
    if (modulePath.endsWith('/@blueskyproject/finch/dist/api/tiled/client/TiledApiClient.js')) {
        return patchFinchSessionRefresh(code);
    }
    if (!modulePath.endsWith('/@blueskyproject/tiled/dist/tiled.es.js')) {
        return null;
    }

    const original = 'u = t.links.auth_endpoint, l =';
    if (code.split(original).length !== 2) {
        throw new Error(
            'Tiled browser login workaround expected exactly one LoginOIDC endpoint match. ' +
            'Review the installed @blueskyproject/tiled version before building or serving the app.',
        );
    }

    let patched = code.replace(original, 'u = t.links.authorize_endpoint ?? t.links.auth_endpoint, l =');
    // The older copied components still use viewer 0.0.30, which predates this path regression.
    if (code.includes('resolveTiledPath(t, r = {})')) {
        patched = replaceExactly(
            patched,
            /pn\(\s*(ge|Me|lt),([\s\S]*?)\{ baseUrl: e, initialPath: a \}/g,
            'pn($1,$2{ baseUrl: e, initialPath: a, pathMode: $1 ? "absolute" : "relative" }',
            5,
        );
        patched = replaceExactly(
            patched,
            /TR\(Me, \{ baseUrl: e \|\| "" \}\)/g,
            'TR(Me, { baseUrl: e || "", pathMode: M.current.length ? "absolute" : "relative" })',
            1,
        );
        patched = replaceExactly(patched, /ay\(v, \{/g, 'ay(v, { pathMode: "absolute",', 2);
        patched = replaceExactly(patched, /Tp\((y|f), \{/g, 'Tp($1, { pathMode: "absolute",', 3);
        patched = replaceExactly(patched, /RR\(_, k\)/g, 'RR(_, { ...k, pathMode: "absolute" })', 1);
        patched = replaceExactly(patched, /ER\(_, \{/g, 'ER(_, { pathMode: "absolute",', 1);
        patched = replaceExactly(
            patched,
            /return t \? t\.split\(`\n`\)\.filter\(Boolean\)\.map\(\(r\) => JSON\.parse\(r\)\) : \[\];/g,
            'return t ? (t.includes("\\x1e") ? t.split("\\x1e") : t.split("\\n")).map((r) => r.trim()).filter(Boolean).map((r) => JSON.parse(r)) : [];',
            1,
        );
    }
    return { code: patched, map: null };
}

export default function tiledBrowserAuth(): Plugin {
    let isBuild = false;
    let patched = false;
    let refreshPatched = false;
    return {
        name: 'tiled-browser-auth',
        apply: (_config, { command, mode }) => command === 'build' || mode === 'test',
        enforce: 'pre',
        configResolved(config) {
            isBuild = config.command === 'build';
        },
        buildStart() {
            patched = false;
            refreshPatched = false;
        },
        transform(code, id) {
            const result = patchTiledBrowserAuth(code, id);
            if (result) {
                if (id.split('?')[0].endsWith('/TiledApiClient.js')) refreshPatched = true;
                else patched = true;
            }
            return result;
        },
        buildEnd(error) {
            if (isBuild && !error && !patched) {
                this.error('Tiled browser login workaround did not find the viewer module. Review the dependency and workaround.');
            }
            if (isBuild && !error && !refreshPatched) {
                this.error('Tiled session refresh guard did not find the Finch client module. Review the dependency and workaround.');
            }
        },
    };
}
