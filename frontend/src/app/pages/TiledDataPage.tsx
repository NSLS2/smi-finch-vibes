import TiledWrapper from '@/components/Tiled/Tiled';
import { tiledInitialPath } from '../config';
export default function TiledDataPage() {
    return (
        <div className="flex flex-col items-center justify-start gap-4 py-4 max-w-96 mx-auto">
            <TiledWrapper size="large" reverseSort={false} initialPath={tiledInitialPath} />
        </div>
    );
}
