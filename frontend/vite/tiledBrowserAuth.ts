import type { Plugin } from 'vite';

function replaceExactly(code: string, pattern: RegExp, replacement: string, count: number) {
    if ([...code.matchAll(pattern)].length !== count) {
        throw new Error('Tiled navigation workaround no longer matches. Review the installed viewer version.');
    }
    return code.replace(pattern, replacement);
}

// Temporary workarounds for tiled-viewer-react 0.0.34's login and absolute node paths.
export function patchTiledBrowserAuth(code: string, id: string) {
    if (!id.replaceAll('\\', '/').split('?')[0].endsWith('/@blueskyproject/tiled/dist/tiled.es.js')) {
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
    return {
        name: 'tiled-browser-auth',
        apply: (_config, { command, mode }) => command === 'build' || mode === 'test',
        enforce: 'pre',
        configResolved(config) {
            isBuild = config.command === 'build';
        },
        buildStart() {
            patched = false;
        },
        transform(code, id) {
            const result = patchTiledBrowserAuth(code, id);
            if (result) patched = true;
            return result;
        },
        buildEnd(error) {
            if (isBuild && !error && !patched) {
                this.error('Tiled browser login workaround did not find the viewer module. Review the dependency and workaround.');
            }
        },
    };
}
