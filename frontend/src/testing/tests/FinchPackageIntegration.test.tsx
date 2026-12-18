import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { PlotlyScatterProps } from '@blueskyproject/finch';

// Finch imports the browser-only Plotly renderer while loading its API client.
vi.mock('react-plotly.js', () => ({ default: () => null }));
vi.mock('@blueskyproject/finch', async (importOriginal) => {
    const finch = await importOriginal<typeof import('@blueskyproject/finch')>();
    return {
        ...finch,
        PlotlyScatter: ({ data }: PlotlyScatterProps) => (
            <output data-testid="plot-data">{JSON.stringify(data)}</output>
        ),
    };
});
vi.mock('react-tooltip', () => ({ Tooltip: () => null }));

import { FinchConfigProvider } from '@blueskyproject/finch';
import TiledLinePlotMaker from '@/features/TiledLinePlotMaker';

const baseUrl = 'https://tiled.example/api/v1';
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderPlotMaker() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <FinchConfigProvider config={{ tiledApiUrl: baseUrl, tiledApiKey: 'test-key' }}>
            <QueryClientProvider client={client}>
                <TiledLinePlotMaker initialPath="smi/migration" />
            </QueryClientProvider>
        </FinchConfigProvider>,
    );
}

describe('published Finch integration', () => {
    it('loads a run and its table through the new client with the SMI path and credentials', async () => {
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
            if (url.pathname === '/api/v1/search/smi/migration/run-1/primary') {
                return HttpResponse.json({ data: [], links: {}, meta: { count: 0 }, error: null });
            }
            if (url.pathname === '/api/v1/table/partition/smi/migration/run-1/primary/internal') {
                return HttpResponse.json({
                    mono_energy_energy_eV: [100, 200],
                    amptek_fluo_roi_sum: [10, 20],
                });
            }
            return HttpResponse.json({ detail: `Unexpected path: ${url.pathname}` }, { status: 404 });
        }));

        renderPlotMaker();
        fireEvent.click(await screen.findByText('run-1'));
        await waitFor(() => {
            expect(JSON.parse(screen.getByTestId('plot-data').textContent ?? '[]')).toEqual(
                expect.arrayContaining([expect.objectContaining({ x: [100, 200], y: [10, 20] })]),
            );
        });
        expect(requests).toEqual([
            { path: '/api/v1/search/smi/migration', auth: 'ApiKey test-key', partition: null },
            { path: '/api/v1/search/smi/migration/run-1/primary', auth: 'ApiKey test-key', partition: null },
            { path: '/api/v1/table/partition/smi/migration/run-1/primary/internal', auth: 'ApiKey test-key', partition: '0' },
        ]);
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
