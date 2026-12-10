import { useState } from 'react';

import { Tiled } from '@blueskyproject/tiled';
import PlotlyHeatmapTiled from '@/components/PlotlyHeatmapTiled';

export type TiledHeatmapSelectorProps = {
    /** The base url for the Tiled Viewer */
    tiledBaseUrl?: string;
    /** Catalog prefix for the data picker. */
    initialPath?: string;
    /** Ordering used by the data picker. */
    reverseSort?: boolean;
};

export default function TiledHeatmapSelector({
    tiledBaseUrl,
    initialPath,
    reverseSort,
}: TiledHeatmapSelectorProps) {
    const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
    return (
        <section className="flex flex-wrap justify-around gap-4">
            <Tiled
                tiledBaseUrl={tiledBaseUrl}
                onSelectCallback={(links) => setSelectedUrl(links.self)}
                size="medium"
                pageLimit={30}
                initialPath={initialPath}
                reverseSort={reverseSort}
            />
            <PlotlyHeatmapTiled url={selectedUrl || ''} />
        </section>
    );
}
