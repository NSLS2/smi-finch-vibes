import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { TiledAPI } from '@blueskyproject/finch';
import { getTiledAuthOptions } from '@/api/tiled/session';
import { useTiledApiUrls } from 'src/utils/apiUtils';

type UseTiledWriterMultiScatterPlotReturn = {
    /** Resolved Tiled paths, one per run ID. `null` while the path is still being located. */
    tiledPaths: (string | null)[];
    /** `true` while any path is still being resolved. */
    isLoading: boolean;
    /** Per-run error/status messages. Empty array when all paths resolved successfully. */
    errors: (string | null)[];
};

type UseTiledWriterMultiScatterPlotOptions = {
    /** The base URL for the Tiled server, e.g. `http://localhost:8000/api/v1`. */
    tiledBaseUrl?: string;
};

export const useTiledWriterMultiScatterPlot = (
    blueskyRunIds: string[],
    options: UseTiledWriterMultiScatterPlotOptions = {},
): UseTiledWriterMultiScatterPlotReturn => {
    const { httpBaseUrl, apiKey: rawApiKey } = useTiledApiUrls();
    const baseUrl = options.tiledBaseUrl ?? httpBaseUrl;
    const apiKey = rawApiKey ?? undefined;

    const primaryQueries = useQueries({
        queries: blueskyRunIds.map((id) => ({
            queryKey: ['tiled', 'primaryTable', baseUrl, apiKey, id],
            queryFn: async ({ signal }) => {
                const requestOptions: TiledAPI.TiledRequestOptions = {
                    baseUrl, signal, pathMode: 'absolute',
                    ...getTiledAuthOptions(baseUrl, httpBaseUrl, rawApiKey),
                };
                const run = await TiledAPI.getTiledSearch(id, undefined, requestOptions);
                const streamRoot = run.data.some((item) => item.id === 'streams') ? `${id}/streams` : id;
                const primaryPath = `${streamRoot}/primary`;
                const primary = await TiledAPI.getTiledSearch(primaryPath, undefined, requestOptions);
                if (!primary.data.some((item) => item.id === 'internal')) {
                    throw new Error(`No internal table found in primary stream for run ${id}`);
                }
                return `${primaryPath}/internal`;
            },
            enabled: !!id?.trim(),
            retry: false,
        })),
    });

    const tiledPaths = useMemo(
        () =>
            blueskyRunIds.map((_, i) => primaryQueries[i]?.data ?? null),
        [blueskyRunIds, primaryQueries],
    );

    const isLoading = primaryQueries.some((q) => q.isLoading);

    const errors = useMemo(() => {
        const perRun = blueskyRunIds.map((id, i) => {
            if (tiledPaths[i]) return null;
            if (!id?.trim()) return 'No run ID provided';
            return `No data path found for run ${id}`;
        });
        return perRun.every((e) => e === null) ? [] : perRun;
    }, [blueskyRunIds, tiledPaths]);

    return { tiledPaths, isLoading, errors };
};
