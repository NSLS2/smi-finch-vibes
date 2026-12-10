import TiledLinePlotMaker from '@/features/TiledLinePlotMaker';
import { useTiledApiUrls } from '@/utils/apiUtils';
import { tiledInitialPath } from '../config';
export default function TiledPlotMakerPage() {
    const { httpBaseUrl } = useTiledApiUrls();
    return <TiledLinePlotMaker tiledBaseUrl={httpBaseUrl} initialPath={tiledInitialPath} />;
}
