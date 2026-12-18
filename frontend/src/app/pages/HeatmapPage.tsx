import { useState } from 'react';
import { TiledFinder } from '@blueskyproject/finch';
import TiledImageHeatmap from '@/features/TiledImageHeatmap';

export default function HeatmapPage() {
    const [selectedPath, setSelectedPath] = useState<string | null>(null);
    return (
        <section className="w-full">
            <section className="flex flex-wrap justify-around gap-4">
                <TiledFinder
                    initialPath="smi/migration"
                    oidcRedirectUrl={`${window.location.origin}/tiled-callback.html`}
                    reverseSort={false}
                    size="medium"
                    pageLimit={30}
                    onSelectCallback={(item) => setSelectedPath([...item.ancestors, item.id].join('/'))}
                />
                <TiledImageHeatmap key={selectedPath} path={selectedPath} />
            </section>
        </section>
    );
}