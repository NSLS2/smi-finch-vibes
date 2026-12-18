import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { build } from 'vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-plotly.js', () => ({ default: () => null }));
vi.mock('react-tooltip', () => ({ Tooltip: () => null }));

import { FinchConfigProvider, TiledAPI } from '@blueskyproject/finch';
import TiledDataPage from '@/app/pages/TiledDataPage';
import HeatmapPage from '@/app/pages/HeatmapPage';
import TiledSessionBoundary from '@/app/TiledSessionBoundary';
import tiledBrowserAuth, { patchTiledBrowserAuth } from '../../../vite/tiledBrowserAuth';

const baseUrl = 'https://tiled.example/api/v1';
const authorizeUrl = `${baseUrl}/auth/provider/pam/authorize`;
const deviceUrl = 'https://identity.example/devicecode';
const server = setupServer();

beforeAll(() => {
    server.listen({ onUnhandledRequest: 'error' });
    vi.stubGlobal('IntersectionObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    });
});
afterAll(() => {
    server.close();
    vi.unstubAllGlobals();
});
afterEach(() => {
    cleanup();
    server.resetHandlers();
    vi.restoreAllMocks();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
});

describe('Tiled browser login', () => {
    it.each([
        { name: 'Data', Page: TiledDataPage, hasAuthorizeEndpoint: true },
        { name: 'Heatmap', Page: HeatmapPage, hasAuthorizeEndpoint: true },
        { name: 'legacy Data', Page: TiledDataPage, hasAuthorizeEndpoint: false },
    ])('completes $name login through a same-origin callback', async ({ Page, hasAuthorizeEndpoint }) => {
        const authenticatedRequests: string[] = [];
        const searchPaths: string[] = [];
        server.use(
            http.get(`${baseUrl}/`, () => HttpResponse.json({
                api_version: 1,
                library_version: 'test',
                formats: {},
                aliases: {},
                authentication: {
                    required: true,
                    providers: [{
                        provider: 'pam',
                        mode: 'external',
                        links: {
                            auth_endpoint: hasAuthorizeEndpoint ? deviceUrl : authorizeUrl,
                            ...(hasAuthorizeEndpoint ? { authorize_endpoint: authorizeUrl } : {}),
                        },
                    }],
                },
            })),
            http.get(`${baseUrl}/search/*`, ({ request }) => {
                if (!localStorage.getItem('tiledAccessToken')) {
                    expect(request.headers.get('authorization')).toBeNull();
                    return HttpResponse.json({ detail: 'Authentication required' }, { status: 401 });
                }
                authenticatedRequests.push(request.headers.get('authorization') ?? '');
                const path = new URL(request.url).pathname;
                searchPaths.push(path);
                const children: Record<string, { id: string; ancestors: string[]; family: string }> = {
                    '/api/v1/search/smi/migration': {
                        id: 'authenticated-run', ancestors: ['smi', 'migration'], family: 'container',
                    },
                    '/api/v1/search/smi/migration/authenticated-run': {
                        id: 'primary', ancestors: ['smi', 'migration', 'authenticated-run'], family: 'container',
                    },
                    '/api/v1/search/smi/migration/authenticated-run/primary': {
                        id: 'internal', ancestors: ['smi', 'migration', 'authenticated-run', 'primary'], family: 'table',
                    },
                };
                const child = children[path];
                if (!child) return HttpResponse.json({ detail: 'Unexpected path' }, { status: 404 });
                return HttpResponse.json({
                    data: [{
                        id: child.id,
                        attributes: {
                            ancestors: child.ancestors,
                            structure_family: child.family,
                            structure: child.family === 'table' ? { npartitions: 1 } : { count: 1 },
                            metadata: {},
                            specs: [],
                        },
                        links: { self: `${baseUrl}/metadata/${[...child.ancestors, child.id].join('/')}` },
                    }],
                    links: {}, meta: { count: 1 }, error: null,
                });
            }),
            http.get(`${baseUrl}/table/partition/smi/migration/authenticated-run/primary/internal`, ({ request }) => {
                expect(request.headers.get('authorization')).toBe('Bearer test-access');
                return HttpResponse.text('\x1e{\n"energy":123\n}\n', {
                    headers: { 'Content-Type': 'application/json-seq' },
                });
            }),
        );
        vi.spyOn(console, 'error').mockImplementation(() => {});
        // Use the test window as the popup so the real viewer can poll its location.
        const open = vi.spyOn(window, 'open').mockReturnValue(window);
        const close = vi.spyOn(window, 'close').mockImplementation(() => {});

        const queryClient = new QueryClient();
        queryClient.setQueryData(['tiled', 'table', 'previous-session'], { protected: true });
        render(
            <FinchConfigProvider config={{ tiledApiUrl: baseUrl }}>
                <QueryClientProvider client={queryClient}>
                    <TiledSessionBoundary><Page /></TiledSessionBoundary>
                </QueryClientProvider>
            </FinchConfigProvider>,
        );
        fireEvent.click(await screen.findByRole('button', { name: 'LOG IN WITH PAM' }));
        await waitFor(() => expect(open).toHaveBeenCalledOnce());
        const popupUrl = new URL(String(open.mock.calls[0][0]));
        expect(`${popupUrl.origin}${popupUrl.pathname}`).toBe(authorizeUrl);
        expect(popupUrl.searchParams.get('state')).toBe(`${window.location.origin}/tiled-callback.html`);

        window.history.replaceState(null, '', '/tiled-callback.html?access_token=test-access&refresh_token=test-refresh');
        expect(await screen.findByText('authenticated-run', {}, { timeout: 3000 })).toBeVisible();
        expect(close).toHaveBeenCalled();
        expect(localStorage.getItem('tiledAccessToken')).toBe('test-access');
        expect(localStorage.getItem('tiledRefreshToken')).toBe('test-refresh');
        expect(queryClient.getQueryData(['tiled', 'table', 'previous-session'])).toBeUndefined();
        expect(authenticatedRequests).toContain('Bearer test-access');

        fireEvent.click(screen.getByText('authenticated-run'));
        fireEvent.click(await screen.findByText('primary'));
        fireEvent.click(await screen.findByText('internal'));
        expect(await screen.findByText('123')).toBeVisible();
        expect(searchPaths).toEqual([
            '/api/v1/search/smi/migration',
            '/api/v1/search/smi/migration/authenticated-run',
            '/api/v1/search/smi/migration/authenticated-run/primary',
        ]);
        await act(async () => { TiledAPI.clearGlobalTiledAuth(); });
        expect(await screen.findByRole('button', { name: 'LOG IN WITH PAM' })).toBeVisible();
        expect(screen.queryByText('123')).not.toBeInTheDocument();
    });

    it('fails loudly if the installed viewer no longer has one expected login expression', () => {
        const id = '/node_modules/@blueskyproject/tiled/dist/tiled.es.js';
        expect(() => patchTiledBrowserAuth('changed upstream code', id)).toThrow('exactly one');
        expect(() => patchTiledBrowserAuth(
            'u = t.links.auth_endpoint, l = u = t.links.auth_endpoint, l =',
            id,
        )).toThrow('exactly one');
        expect(patchTiledBrowserAuth('unrelated code', '/src/app.ts')).toBeNull();
        expect(() => patchTiledBrowserAuth(
            'changed upstream code',
            '/node_modules/@blueskyproject/finch/dist/api/tiled/client/TiledApiClient.js',
        )).toThrow('compatibility workaround no longer matches');
    });

    it('fails a build if the dependency no longer resolves to the expected viewer module', async () => {
        await expect(build({
            configFile: false,
            logLevel: 'silent',
            plugins: [
                tiledBrowserAuth(),
                {
                    name: 'test-entry',
                    resolveId: (id) => id === 'virtual:test-entry' ? '\0test-entry' : null,
                    load: (id) => id === '\0test-entry' ? 'export default 1;' : null,
                },
            ],
            build: {
                write: false,
                rolldownOptions: { input: 'virtual:test-entry' },
            },
        })).rejects.toThrow('did not find the viewer module');
    });
});
