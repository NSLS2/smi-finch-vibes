import TiledHeatmapSelector from '@/features/TiledHeatmapSelector';
import { useTiledApiUrls } from '@/utils/apiUtils';
import { tiledInitialPath } from '../config';
export default function HeatmapPage() {
    const { httpBaseUrl } = useTiledApiUrls();
    return (
        <section className="w-full">
            <TiledHeatmapSelector
                tiledBaseUrl={httpBaseUrl}
                initialPath={tiledInitialPath}
                reverseSort={false}
            />
        </section>
    );
}
