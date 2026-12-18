import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { delay, http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { PlotlyHeatmapProps, PlotlyScatterProps, TiledFinderProps } from '@blueskyproject/finch';

// Finch imports the browser-only Plotly renderer while loading its API client.
vi.mock('react-plotly.js', () => ({ default: () => null }));
vi.mock('@blueskyproject/finch', async (importOriginal) => {
    const finch = await importOriginal<typeof import('@blueskyproject/finch')>();
    return {
        ...finch,
        PlotlyScatter: ({ data }: PlotlyScatterProps) => (
            <output data-testid="plot-data">{JSON.stringify(data)}</output>
        ),
        PlotlyHeatmap: ({ array }: PlotlyHeatmapProps) => (
            <output data-testid="heatmap-data">{JSON.stringify(array)}</output>
        ),
        TiledFinder: ({ onSelectCallback }: TiledFinderProps) => (
            <button onClick={() => onSelectCallback?.({
                id: 'detector',
                ancestors: ['smi', 'migration', 'run-1', 'streams', 'primary'],
                self: 'https://other.example/api/v1/metadata/detector',
            })}>
                Select detector
            </button>
        ),
    };
});
vi.mock('react-tooltip', () => ({ Tooltip: () => null }));

import { FinchConfigProvider, TiledAPI } from '@blueskyproject/finch';
import TiledLinePlotMaker from '@/features/TiledLinePlotMaker';
import HeatmapPage from '@/app/pages/HeatmapPage';
import TiledSessionBoundary from '@/app/TiledSessionBoundary';
import { getTiledAuthOptions } from '@/api/tiled/session';

const baseUrl = 'https://tiled.example/api/v1';
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
    server.resetHandlers();
    localStorage.clear();
    TiledAPI.resetDefaultTiledApiClient();
});

describe('authenticated heatmap integration', () => {
    const proxyBaseUrl = 'http://localhost:5178/api/tiled/api/v1';
    const path = 'smi/migration/run-1/streams/primary/detector';

    function renderHeatmap() {
        localStorage.setItem('tiledAccessToken', 'test-access');
        localStorage.setItem('tiledRefreshToken', 'test-refresh');
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const view = render(
            <FinchConfigProvider config={{ tiledApiUrl: proxyBaseUrl }}>
                <QueryClientProvider client={client}>
                    <TiledSessionBoundary><HeatmapPage /></TiledSessionBoundary>
                </QueryClientProvider>
            </FinchConfigProvider>,
        );
        return { ...view, client };
    }

    it.each(['logout', 'account switch', 'other tab', 'api key', 'renewal'])(
        'isolates cached and displayed data across %s',
        async (transition) => {
            const metadata = vi.fn(() => HttpResponse.json({
                data: {
                    id: 'detector',
                    attributes: {
                        structure_family: 'array',
                        structure: { shape: [1, 1], data_type: { kind: 'f', itemsize: 4 } },
                    },
                },
            }));
            server.use(
                http.get(`${proxyBaseUrl}/metadata/${path}`, metadata),
                http.get(`${proxyBaseUrl}/array/full/${path}`, () => HttpResponse.json([[42]])),
            );
            const { client } = renderHeatmap();
            fireEvent.click(screen.getByText('Select detector'));
            expect(await screen.findByTestId('heatmap-data')).toHaveTextContent('[[42]]');
            client.setQueryData(['tiled', 'table', 'old-account'], { private: 'old data' });
            await act(async () => {
                if (transition === 'logout') TiledAPI.clearGlobalTiledAuth();
                else if (transition === 'account switch' || transition === 'renewal') {
                    TiledAPI.setGlobalTiledSession({
                        accessToken: 'new-access',
                        refreshToken: transition === 'renewal' ? 'test-refresh' : 'new-account-refresh',
                    });
                } else {
                    if (transition === 'api key') localStorage.setItem('tiledApiKey', 'new-test-key');
                    else localStorage.clear();
                    window.dispatchEvent(new StorageEvent('storage', {
                        key: transition === 'api key' ? 'tiledApiKey' : null,
                        storageArea: localStorage,
                    }));
                }
            });
            if (transition === 'renewal') {
                expect(screen.getByTestId('heatmap-data')).toHaveTextContent('[[42]]');
                expect(client.getQueryData(['tiled', 'table', 'old-account'])).toBeDefined();
            } else {
                expect(screen.queryByTestId('heatmap-data')).not.toBeInTheDocument();
                expect(screen.getByText(/Select a detector image/)).toBeInTheDocument();
                expect(client.getQueryData(['tiled', 'table', 'old-account'])).toBeUndefined();
            }
            expect(metadata).toHaveBeenCalledOnce();
        },
    );

    it('cancels old queries and ignores their late results after logout', async () => {
        const { client } = renderHeatmap();
        let finish = (_value: string) => {};
        let signal: AbortSignal | undefined;
        const oldQuery = client.fetchQuery({
            queryKey: ['tiled', 'table', 'pending-old-account'],
            queryFn: (context) => {
                signal = context.signal;
                return new Promise<string>((resolve) => { finish = resolve; });
            },
        });
        const cancelled = expect(oldQuery).rejects.toThrow();
        await act(async () => { TiledAPI.clearGlobalTiledAuth(); });
        await cancelled;
        expect(signal?.aborted).toBe(true);
        await act(async () => { finish('old protected result'); });
        expect(client.getQueryData(['tiled', 'table', 'pending-old-account'])).toBeUndefined();
    });

    it.each([
        { shape: [2, 2], slice: '::1,::1', axis: 0, nextSlice: '' },
        { shape: [3, 2, 2], slice: '0,::1,::1', axis: 1, nextSlice: '1,::1,::1' },
        { shape: [2, 3, 2000, 2000], slice: '0,0,::4,::4', axis: 2, nextSlice: '0,1,::4,::4' },
    ])('loads a bounded frame for shape $shape through the proxy with the saved session', async ({
        shape, slice, axis, nextSlice,
    }) => {
        const slices: (string | null)[] = [];
        const authorization: (string | null)[] = [];
        const pixels = [[1.25, 2.5], [3.75, 4.5]];
        server.use(
            http.get(`${proxyBaseUrl}/metadata/${path}`, ({ request }) => {
                authorization.push(request.headers.get('authorization'));
                return HttpResponse.json({
                    data: {
                        id: 'detector',
                        attributes: {
                            structure_family: 'array',
                            structure: { shape, data_type: { kind: 'f', itemsize: 4 } },
                        },
                    },
                });
            }),
            http.get(`${proxyBaseUrl}/array/full/${path}`, ({ request }) => {
                authorization.push(request.headers.get('authorization'));
                const url = new URL(request.url);
                slices.push(url.searchParams.get('slice'));
                expect(url.searchParams.get('format')).toBe('application/json');
                return HttpResponse.json(slices.length === 1 ? pixels : [[5.5]]);
            }),
        );
        renderHeatmap();
        expect(screen.getByText(/Select a detector image/)).toBeInTheDocument();
        fireEvent.click(screen.getByText('Select detector'));
        expect(await screen.findByTestId('heatmap-data')).toHaveTextContent(JSON.stringify(pixels));
        expect(slices).toEqual([slice]);
        if (axis) {
            fireEvent.change(screen.getByRole('slider', { name: `Frame axis ${axis}` }), {
                target: { value: '1' },
            });
            await waitFor(() => {
                expect(screen.getByTestId('heatmap-data')).toHaveTextContent('[[5.5]]');
            });
            expect(slices).toEqual([slice, nextSlice]);
        } else {
            expect(screen.queryByRole('slider')).not.toBeInTheDocument();
        }
        expect(authorization).toEqual(Array(1 + slices.length).fill('Bearer test-access'));
    });

    it('rejects an internal table without requesting array data', async () => {
        const arrayRequest = vi.fn(() => HttpResponse.json([[1]]));
        server.use(
            http.get(`${proxyBaseUrl}/metadata/${path}`, () => HttpResponse.json({
                data: { id: 'internal', attributes: { structure_family: 'table', structure: {} } },
            })),
            http.get(`${proxyBaseUrl}/array/full/${path}`, arrayRequest),
        );
        renderHeatmap();
        fireEvent.click(screen.getByText('Select detector'));
        expect(await screen.findByRole('alert')).toHaveTextContent('contain readings, not images');
        expect(arrayRequest).not.toHaveBeenCalled();
        expect(screen.queryByTestId('heatmap-data')).not.toBeInTheDocument();
    });

    it.each(['metadata', 'array'])('refreshes an expired session during the %s request', async (endpoint) => {
        const attemptedAuth: (string | null)[] = [];
        const refresh = vi.fn(async ({ request }: { request: Request }) => {
            expect(await request.json()).toEqual({ refresh_token: 'test-refresh' });
            return HttpResponse.json({ access_token: 'renewed-access' });
        });
        const checkExpired = (request: Request, kind: string) => {
            if (kind !== endpoint) return false;
            const auth = request.headers.get('authorization');
            attemptedAuth.push(auth);
            return auth === 'Bearer test-access';
        };
        server.use(
            http.post(`${proxyBaseUrl}/auth/session/refresh`, refresh),
            http.get(`${proxyBaseUrl}/metadata/${path}`, ({ request }) => {
                if (checkExpired(request, 'metadata')) {
                    return HttpResponse.json({ detail: 'Expired token' }, { status: 401 });
                }
                return HttpResponse.json({
                    data: {
                        id: 'detector',
                        attributes: {
                            structure_family: 'array',
                            structure: { shape: [2, 2], data_type: { kind: 'f', itemsize: 4 } },
                        },
                    },
                });
            }),
            http.get(`${proxyBaseUrl}/array/full/${path}`, ({ request }) => {
                if (checkExpired(request, 'array')) {
                    return HttpResponse.json({ detail: 'Expired token' }, { status: 401 });
                }
                expect(request.headers.get('authorization')).toBe('Bearer renewed-access');
                return HttpResponse.json([[1.25, 2.5], [3.75, 4.5]]);
            }),
        );
        renderHeatmap();
        fireEvent.click(screen.getByText('Select detector'));
        expect(await screen.findByTestId('heatmap-data')).toHaveTextContent('[[1.25,2.5],[3.75,4.5]]');
        expect(attemptedAuth).toEqual(['Bearer test-access', 'Bearer renewed-access']);
        expect(refresh).toHaveBeenCalledOnce();
        expect(localStorage.getItem('tiledAccessToken')).toBe('renewed-access');
    });

    it('reports a metadata failure instead of leaving a blank heatmap', async () => {
        server.use(http.get(`${proxyBaseUrl}/metadata/${path}`, () =>
            HttpResponse.json({ detail: 'Forbidden' }, { status: 403 }),
        ));
        renderHeatmap();
        fireEvent.click(screen.getByText('Select detector'));
        expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load image metadata');
    });
});
afterAll(() => server.close());

function renderPlotMaker(apiKey: string | undefined = 'test-key') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <FinchConfigProvider config={{ tiledApiUrl: baseUrl, tiledApiKey: apiKey }}>
            <QueryClientProvider client={client}>
                <TiledSessionBoundary><TiledLinePlotMaker initialPath="smi/migration" /></TiledSessionBoundary>
            </QueryClientProvider>
        </FinchConfigProvider>,
    );
}

describe('published Finch integration', () => {
    it.each([
        { apiKey: 'test-key', auth: 'ApiKey test-key', streams: false, expired: false },
        { apiKey: '', auth: 'Bearer test-access', streams: true, expired: false },
        { apiKey: '', auth: 'Bearer test-access', streams: true, expired: true },
    ])('loads a run and its table with $auth (streams=$streams, expired=$expired)', async ({
        apiKey, auth, streams, expired,
    }) => {
        localStorage.setItem('tiledAccessToken', 'test-access');
        localStorage.setItem('tiledRefreshToken', 'test-refresh');
        const primaryPath = `/api/v1/search/smi/migration/run-1/${streams ? 'streams/' : ''}primary`;
        const tablePath = `/api/v1/table/partition/smi/migration/run-1/${streams ? 'streams/' : ''}primary/internal`;
        const requests: { path: string; auth: string | null; partition: string | null }[] = [];
        const refresh = vi.fn(async ({ request }: { request: Request }) => {
            expect(await request.json()).toEqual({ refresh_token: 'test-refresh' });
            return HttpResponse.json({ access_token: 'renewed-access' });
        });
        server.use(http.post(`${baseUrl}/auth/session/refresh`, refresh));
        server.use(http.get(`${baseUrl}/*`, ({ request }) => {
            const url = new URL(request.url);
            requests.push({
                path: url.pathname,
                auth: request.headers.get('authorization'),
                partition: url.searchParams.get('partition'),
            });
            if (url.pathname === '/api/v1/search/smi/migration') {
                if (expired && request.headers.get('authorization') === 'Bearer test-access') {
                    return HttpResponse.json({ detail: 'Expired token' }, { status: 401 });
                }
                expect(url.searchParams.has('sort')).toBe(false);
                return HttpResponse.json({
                    data: [{ id: 'run-1', attributes: { metadata: {}, ancestors: ['smi', 'migration'] } }],
                    links: {}, meta: { count: 1 }, error: null,
                });
            }
            if (url.pathname === '/api/v1/search/smi/migration/run-1') {
                return HttpResponse.json({
                    data: [{ id: streams ? 'streams' : 'primary' }],
                    links: {}, meta: { count: 1 }, error: null,
                });
            }
            if (url.pathname === primaryPath) {
                return HttpResponse.json({
                    data: [{ id: 'internal' }], links: {}, meta: { count: 1 }, error: null,
                });
            }
            if (url.pathname === tablePath) {
                return HttpResponse.json({
                    mono_energy_energy_eV: [100, 200],
                    amptek_fluo_roi_sum: [10, 20],
                });
            }
            return HttpResponse.json({ detail: `Unexpected path: ${url.pathname}` }, { status: 404 });
        }));

        renderPlotMaker(apiKey);
        fireEvent.click(await screen.findByText('run-1'));
        await waitFor(() => {
            expect(JSON.parse(screen.getByTestId('plot-data').textContent ?? '[]')).toEqual(
                expect.arrayContaining([expect.objectContaining({ x: [100, 200], y: [10, 20] })]),
            );
        });
        const currentAuth = expired ? 'Bearer renewed-access' : auth;
        expect(requests).toEqual([
            ...(expired ? [{ path: '/api/v1/search/smi/migration', auth, partition: null }] : []),
            { path: '/api/v1/search/smi/migration', auth: currentAuth, partition: null },
            { path: '/api/v1/search/smi/migration/run-1', auth: currentAuth, partition: null },
            { path: primaryPath, auth: currentAuth, partition: null },
            { path: tablePath, auth: currentAuth, partition: '0' },
        ]);
        expect(refresh).toHaveBeenCalledTimes(expired ? 1 : 0);
    });

    describe('Tiled session transport', () => {
        it.each([
            { transition: 'renewal', retryStatus: 200 },
            { transition: 'renewal', retryStatus: 401 },
            { transition: 'logout', retryStatus: 200 },
            { transition: 'account switch', retryStatus: 200 },
        ])('handles a late 401 after $transition (retry status $retryStatus)', async ({
            transition, retryStatus,
        }) => {
            localStorage.setItem('tiledAccessToken', 'expired-access');
            localStorage.setItem('tiledRefreshToken', 'test-refresh');
            let releaseLateResponse = () => {};
            let markLateRequestStarted = () => {};
            const lateResponse = new Promise<void>((resolve) => { releaseLateResponse = resolve; });
            const lateRequestStarted = new Promise<void>((resolve) => { markLateRequestStarted = resolve; });
            const lateAuth: (string | null)[] = [];
            const refresh = vi.fn(async () => {
                await lateRequestStarted;
                return HttpResponse.json({ access_token: 'renewed-access' });
            });
            server.use(
                http.post(`${baseUrl}/auth/session/refresh`, refresh),
                http.get(`${baseUrl}/search/:path`, async ({ request, params }) => {
                    const auth = request.headers.get('authorization');
                    if (params.path === 'late') {
                        lateAuth.push(auth);
                        if (auth === 'Bearer expired-access') {
                            markLateRequestStarted();
                            await lateResponse;
                        } else if (retryStatus === 401) {
                            return HttpResponse.json({ detail: 'Still unauthorized' }, { status: 401 });
                        }
                    }
                    return auth === 'Bearer expired-access'
                        ? HttpResponse.json({ detail: 'Expired token' }, { status: 401 })
                        : HttpResponse.json({ data: [], links: {}, meta: { count: 0 }, error: null });
                }),
            );
            const options = { baseUrl, ...getTiledAuthOptions(baseUrl, baseUrl, null) };
            const first = TiledAPI.getTiledSearch('first', undefined, options);
            const late = TiledAPI.getTiledSearch('late', undefined, options);
            const outcome = transition === 'renewal' && retryStatus === 200
                ? expect(late).resolves.toMatchObject({ data: [] })
                : expect(late).rejects.toThrow();
            try {
                await first;
                if (transition === 'logout') localStorage.clear();
                if (transition === 'account switch') {
                    localStorage.setItem('tiledAccessToken', 'other-user-access');
                    localStorage.setItem('tiledRefreshToken', 'other-user-refresh');
                }
            } finally {
                releaseLateResponse();
            }
            await outcome;
            expect(lateAuth).toEqual(transition === 'renewal'
                ? ['Bearer expired-access', 'Bearer renewed-access']
                : ['Bearer expired-access']);
            expect(refresh).toHaveBeenCalledOnce();
        });

        it('uses the latest same-session token when a queued retry is dispatched', async () => {
            localStorage.setItem('tiledAccessToken', 'expired-access');
            localStorage.setItem('tiledRefreshToken', 'test-refresh');
            const auth: (string | null)[] = [];
            server.use(
                http.post(`${baseUrl}/auth/session/refresh`, () =>
                    HttpResponse.json({ access_token: 'renewed-access' }),
                ),
                http.get(`${baseUrl}/search/`, ({ request }) => {
                    const authorization = request.headers.get('authorization');
                    auth.push(authorization);
                    return authorization === 'Bearer newest-access'
                        ? HttpResponse.json({ data: [], links: {}, meta: { count: 0 }, error: null })
                        : HttpResponse.json({ detail: 'Expired token' }, { status: 401 });
                }),
            );
            const options = { baseUrl, ...getTiledAuthOptions(baseUrl, baseUrl, null) };
            if (!options.client) throw new Error('Expected session transport');
            const interceptor = options.client.interceptors.request.use((config) => {
                if (config.headers.Authorization === 'Bearer renewed-access') {
                    localStorage.setItem('tiledAccessToken', 'newest-access');
                }
                return config;
            });
            try {
                await expect(TiledAPI.getTiledSearch('', undefined, options)).resolves.toMatchObject({ data: [] });
                expect(auth).toEqual(['Bearer expired-access', 'Bearer newest-access']);
            } finally {
                options.client.interceptors.request.eject(interceptor);
            }
        });

        it('shares one refresh across concurrent requests and observes subsequent login/logout', async () => {
            localStorage.setItem('tiledAccessToken', 'expired-access');
            localStorage.setItem('tiledRefreshToken', 'test-refresh');
            const auth: (string | null)[] = [];
            const refresh = vi.fn(async ({ request }: { request: Request }) => {
                expect(await request.json()).toEqual({ refresh_token: 'test-refresh' });
                await delay(100);
                return HttpResponse.json({ access_token: 'renewed-access' });
            });
            server.use(
                http.post(`${baseUrl}/auth/session/refresh`, refresh),
                http.get(`${baseUrl}/search/`, ({ request }) => {
                    const authorization = request.headers.get('authorization');
                    auth.push(authorization);
                    return authorization === 'Bearer expired-access'
                        ? HttpResponse.json({ detail: 'Expired token' }, { status: 401 })
                        : HttpResponse.json({ data: [], links: {}, meta: { count: 0 }, error: null });
                }),
            );
            const options = { baseUrl, ...getTiledAuthOptions(baseUrl, baseUrl, null) };
            await Promise.all([
                TiledAPI.getTiledSearch('', undefined, options),
                TiledAPI.getTiledSearch('', undefined, {
                    baseUrl,
                    ...getTiledAuthOptions(`${baseUrl}/`, baseUrl, null),
                }),
            ]);
            expect(refresh).toHaveBeenCalledOnce();
            expect(auth).toEqual([
                'Bearer expired-access', 'Bearer expired-access',
                'Bearer renewed-access', 'Bearer renewed-access',
            ]);
            localStorage.clear();
            await TiledAPI.getTiledSearch('', undefined, options);
            expect(auth.at(-1)).toBeNull();
            localStorage.setItem('tiledAccessToken', 'new-login-access');
            localStorage.setItem('tiledRefreshToken', 'new-login-refresh');
            await TiledAPI.getTiledSearch('', undefined, options);
            expect(auth.at(-1)).toBe('Bearer new-login-access');
        });

        it.each([
            { target: baseUrl, apiKey: 'test-key', expected: 'ApiKey test-key' },
            { target: 'https://other.example/api/v1', apiKey: null, expected: null },
        ])('does not refresh caller credentials for $target (apiKey=$apiKey)', async ({
            target, apiKey, expected,
        }) => {
            TiledAPI.setDefaultTiledUrl(baseUrl);
            TiledAPI.setGlobalTiledSession({ accessToken: 'test-access', refreshToken: 'test-refresh' });
            const refresh = vi.fn(() => HttpResponse.json({ access_token: 'unexpected-refresh' }));
            const auth: (string | null)[] = [];
            server.use(
                http.post('*/auth/session/refresh', refresh),
                http.get(`${target}/search/`, ({ request }) => {
                    auth.push(request.headers.get('authorization'));
                    return HttpResponse.json({ detail: 'Unauthorized' }, { status: 401 });
                }),
            );
            await expect(TiledAPI.getTiledSearch('', undefined, {
                baseUrl: target,
                ...getTiledAuthOptions(target, baseUrl, apiKey),
            })).rejects.toThrow();
            expect(auth).toEqual([expected]);
            expect(refresh).not.toHaveBeenCalled();
        });

        it.each([
            { transition: 'logout', refreshStatus: 200 },
            { transition: 'account switch', refreshStatus: 200 },
            { transition: 'logout', refreshStatus: 401 },
            { transition: 'account switch', refreshStatus: 401 },
            { transition: 'renewal', refreshStatus: 200 },
            { transition: 'renewal', refreshStatus: 401 },
        ])('does not undo $transition when pending refresh returns $refreshStatus', async ({
            transition, refreshStatus,
        }) => {
            localStorage.setItem('tiledAccessToken', 'expired-access');
            localStorage.setItem('tiledRefreshToken', 'test-refresh');
            let finishRefresh = () => {};
            let markRefreshStarted = () => {};
            const refreshGate = new Promise<void>((resolve) => { finishRefresh = resolve; });
            const refreshStarted = new Promise<void>((resolve) => { markRefreshStarted = resolve; });
            const auth: (string | null)[] = [];
            server.use(
                http.post(`${baseUrl}/auth/session/refresh`, async () => {
                    markRefreshStarted();
                    await refreshGate;
                    return HttpResponse.json(
                        refreshStatus === 200 ? { access_token: 'renewed-access' } : { detail: 'Expired session' },
                        { status: refreshStatus },
                    );
                }),
                http.get(`${baseUrl}/search/`, ({ request }) => {
                    const authorization = request.headers.get('authorization');
                    auth.push(authorization);
                    return authorization === 'Bearer expired-access'
                        ? HttpResponse.json({ detail: 'Expired token' }, { status: 401 })
                        : HttpResponse.json({ data: [], links: {}, meta: { count: 0 }, error: null });
                }),
            );
            const options = { baseUrl, ...getTiledAuthOptions(baseUrl, baseUrl, null) };
            const pending = TiledAPI.getTiledSearch('', undefined, options);
            const outcome = transition === 'renewal'
                ? expect(pending).resolves.toMatchObject({ data: [] })
                : expect(pending).rejects.toThrow();
            await refreshStarted;
            if (transition === 'renewal') {
                localStorage.setItem('tiledAccessToken', 'externally-renewed-access');
            } else {
                localStorage.clear();
                if (transition === 'account switch') {
                    localStorage.setItem('tiledAccessToken', 'other-user-access');
                    localStorage.setItem('tiledRefreshToken', 'other-user-refresh');
                }
            }
            finishRefresh();
            await outcome;
            expect(auth).toEqual(transition === 'renewal'
                ? ['Bearer expired-access', 'Bearer externally-renewed-access']
                : ['Bearer expired-access']);
            const expectedToken = transition === 'renewal'
                ? 'externally-renewed-access'
                : transition === 'logout' ? null : 'other-user-access';
            expect(localStorage.getItem('tiledAccessToken')).toBe(expectedToken);
            expect(localStorage.getItem('tiledRefreshToken')).toBe(
                transition === 'renewal' ? 'test-refresh'
                    : transition === 'logout' ? null : 'other-user-refresh',
            );
            await TiledAPI.getTiledSearch('', undefined, options);
            expect(auth.at(-1)).toBe(expectedToken ? `Bearer ${expectedToken}` : null);
        });

        it('rejects a queued retry if logout occurs before dispatch', async () => {
            localStorage.setItem('tiledAccessToken', 'expired-access');
            localStorage.setItem('tiledRefreshToken', 'test-refresh');
            const search = vi.fn(() => HttpResponse.json({ detail: 'Expired token' }, { status: 401 }));
            server.use(
                http.post(`${baseUrl}/auth/session/refresh`, () =>
                    HttpResponse.json({ access_token: 'renewed-access' }),
                ),
                http.get(`${baseUrl}/search/`, search),
            );
            const options = { baseUrl, ...getTiledAuthOptions(baseUrl, baseUrl, null) };
            if (!options.client) throw new Error('Expected session transport');
            const interceptor = options.client.interceptors.request.use((config) => {
                if (config.headers.Authorization === 'Bearer renewed-access') localStorage.clear();
                return config;
            });
            try {
                await expect(TiledAPI.getTiledSearch('', undefined, options)).rejects.toThrow();
                expect(search).toHaveBeenCalledOnce();
                expect(localStorage.getItem('tiledAccessToken')).toBeNull();
            } finally {
                options.client.interceptors.request.eject(interceptor);
            }
        });

        it('does not refresh an old request under a newly signed-in account', async () => {
            localStorage.setItem('tiledAccessToken', 'expired-access');
            localStorage.setItem('tiledRefreshToken', 'test-refresh');
            const refresh = vi.fn(() => HttpResponse.json({ access_token: 'unexpected-refresh' }));
            server.use(
                http.post(`${baseUrl}/auth/session/refresh`, refresh),
                http.get(`${baseUrl}/search/`, () => {
                    localStorage.setItem('tiledAccessToken', 'other-user-access');
                    localStorage.setItem('tiledRefreshToken', 'other-user-refresh');
                    return HttpResponse.json({ detail: 'Expired token' }, { status: 401 });
                }),
            );
            await expect(TiledAPI.getTiledSearch('', undefined, {
                baseUrl,
                ...getTiledAuthOptions(baseUrl, baseUrl, null),
            })).rejects.toThrow();
            expect(refresh).not.toHaveBeenCalled();
            expect(localStorage.getItem('tiledAccessToken')).toBe('other-user-access');
        });

        it('surfaces a rejected refresh without retrying indefinitely', async () => {
            localStorage.setItem('tiledAccessToken', 'expired-access');
            localStorage.setItem('tiledRefreshToken', 'test-refresh');
            const refresh = vi.fn(() => HttpResponse.json({ detail: 'Expired session' }, { status: 401 }));
            const search = vi.fn(() => HttpResponse.json({ detail: 'Expired token' }, { status: 401 }));
            server.use(
                http.post(`${baseUrl}/auth/session/refresh`, refresh),
                http.get(`${baseUrl}/search/`, search),
            );
            await expect(TiledAPI.getTiledSearch('', undefined, {
                baseUrl,
                ...getTiledAuthOptions(baseUrl, baseUrl, null),
            })).rejects.toThrow();
            expect(search).toHaveBeenCalledOnce();
            expect(refresh).toHaveBeenCalledOnce();
            expect(localStorage.getItem('tiledAccessToken')).toBeNull();
        });
    });

    it('does not send the viewer session to a different Tiled server', async () => {
        localStorage.setItem('tiledAccessToken', 'test-access');
        localStorage.setItem('tiledRefreshToken', 'test-refresh');
        const otherUrl = 'https://other.example/api/v1';
        let authorization: string | null | undefined;
        server.use(http.get(`${otherUrl}/search/`, ({ request }) => {
            authorization = request.headers.get('authorization');
            return HttpResponse.json({ data: [], links: {}, meta: { count: 0 }, error: null });
        }));
        await TiledAPI.getTiledSearch('', undefined, {
            baseUrl: otherUrl,
            ...getTiledAuthOptions(otherUrl, baseUrl, null),
        });
        expect(authorization).toBeNull();
    });

    it('shows a connection error instead of an empty successful data picker', async () => {
        server.use(http.get(`${baseUrl}/search/smi/migration`, () =>
            HttpResponse.json({ detail: 'Service unavailable' }, { status: 503 }),
        ));
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            renderPlotMaker();
            expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load runs');
            expect(errorSpy).toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
        }
    });
});
