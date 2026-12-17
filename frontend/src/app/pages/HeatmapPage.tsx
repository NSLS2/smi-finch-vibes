import { useState } from 'react';
import { TiledFinder, PlotlyHeatmapTiled } from '@blueskyproject/finch';

export default function HeatmapPage() {
    const [selectedUrl, setSelectedUrl] = useState('');
    return (
        <section className="w-full">
            <section className="flex flex-wrap justify-around gap-4">
                <TiledFinder
                    initialPath="smi/migration"
                    reverseSort={false}
                    size="medium"
                    pageLimit={30}
                    onSelectCallback={(links) => setSelectedUrl(links.self)}
                />
                <PlotlyHeatmapTiled url={selectedUrl} />
            </section>
        </section>
    );
}