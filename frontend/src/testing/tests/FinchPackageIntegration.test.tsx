import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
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
import { getTiledAuthOptions } from '@/api/tiled/session';

const baseUrl = 'https://tiled.example/api/v1';
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
    server.resetHandlers();
    localStorage.clear();
});

describe('authenticated heatmap integration', () => {
    const proxyBaseUrl = 'http://localhost:5178/api/tiled/api/v1';
    const path = 'smi/migration/run-1/streams/primary/detector';

    function renderHeatmap() {
        localStorage.setItem('tiledAccessToken', 'test-access');
        localStorage.setItem('tiledRefreshToken', 'test-refresh');
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        return render(
            <FinchConfigProvider config={{ tiledApiUrl: proxyBaseUrl }}>
                <QueryClientProvider client={client}>
                    <HeatmapPage />
                </QueryClientProvider>
            </FinchConfigProvider>,
        );
    }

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
                <TiledLinePlotMaker initialPath="smi/migration" />
            </QueryClientProvider>
        </FinchConfigProvider>,
    );
}

describe('published Finch integration', () => {
    it.each([
        { apiKey: 'test-key', auth: 'ApiKey test-key', streams: false },
        { apiKey: '', auth: 'Bearer test-access', streams: true },
    ])('loads a run and its table with $auth (streams=$streams)', async ({ apiKey, auth, streams }) => {
        localStorage.setItem('tiledAccessToken', 'test-access');
        localStorage.setItem('tiledRefreshToken', 'test-refresh');
        const primaryPath = `/api/v1/search/smi/migration/run-1/${streams ? 'streams/' : ''}primary`;
        const tablePath = `/api/v1/table/partition/smi/migration/run-1/${streams ? 'streams/' : ''}primary/internal`;
        const requests: { path: string; auth: string | null; partition: string | null }[] = [];
        server.use(http.get(`${baseUrl}/*`, ({ request }) => {
            const url = new URL(request.url);
            requests.push({
                path: url.pathname,
                auth: request.headers.get('authorization'),
                partition: url.searchParams.get('partition'),
            });
            if (url.pathname === '/api/v1/search/smi/migration') {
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
        expect(requests).toEqual([
            { path: '/api/v1/search/smi/migration', auth, partition: null },
            { path: '/api/v1/search/smi/migration/run-1', auth, partition: null },
            { path: primaryPath, auth, partition: null },
            { path: tablePath, auth, partition: '0' },
        ]);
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
