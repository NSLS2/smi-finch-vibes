import { useState } from 'react';
import {
    PlotlyHeatmap,
    TiledAPI,
    useTiledArrayAsJSONQuery,
    useTiledMetadataQuery,
} from '@blueskyproject/finch';
import { useTiledApiUrls } from '@/utils/apiUtils';
import { getTiledAuthOptions } from '@/api/tiled/session';

export default function TiledImageHeatmap({ path }: { path: string | null }) {
    const { httpBaseUrl, apiKey } = useTiledApiUrls();
    const [indices, setIndices] = useState<number[]>([]);
    const requestOptions: TiledAPI.TiledRequestOptions = {
        baseUrl: httpBaseUrl,
        pathMode: 'absolute',
        ...getTiledAuthOptions(httpBaseUrl, httpBaseUrl, apiKey),
    };
    const metadata = useTiledMetadataQuery(path ?? '', { retry: false }, requestOptions);
    const structure = metadata.data && TiledAPI.isArrayStructure(metadata.data)
        ? metadata.data.attributes.structure
        : undefined;
    const isImage = !!structure
        && ['i', 'u', 'f'].includes(structure.data_type.kind)
        && structure.shape.length >= 2
        && structure.shape.every((size) => Number.isInteger(size) && size > 0);
    const frameShape = isImage ? structure.shape.slice(0, -2) : [];
    const stack = frameShape.map((_, axis) => indices[axis] ?? 0);
    const image = useTiledArrayAsJSONQuery(
        path ?? '',
        { structure, stack, maxBytesAllowed: 1_000_000 },
        { enabled: !!path && isImage, retry: false },
        requestOptions,
    );

    return (
        <section className="w-[700px] max-w-full min-h-[500px] bg-white p-4 text-[#494b4d]">
            <h2 className="border-b border-[#105c78] pb-2 text-xl font-medium text-[#105c78]">
                Tiled Heatmap Display
            </h2>
            {!path && <p className="mt-4">Select a detector image, such as pil2M_image, from a primary stream.</p>}
            {path && metadata.isPending && <p role="status">Loading image metadata...</p>}
            {metadata.error && <p role="alert">Failed to load image metadata: {metadata.error.message}</p>}
            {metadata.data && !isImage && (
                <p role="alert" className="mt-4">
                    Select a nonempty numeric detector array with at least two dimensions.
                    Tables such as baseline/internal contain readings, not images.
                </p>
            )}
            {isImage && (
                <>
                    <h3 className="mt-4 font-medium">{metadata.data?.id}</h3>
                    <p className="text-sm">Image preview; large frames may be downsampled.</p>
                    {frameShape.map((size, axis) => size > 1 && (
                        <label key={axis} className="mt-2 block">
                            Frame axis {axis + 1}: {stack[axis]} of {size - 1}
                            <input
                                aria-label={`Frame axis ${axis + 1}`}
                                type="range"
                                min={0}
                                max={size - 1}
                                value={stack[axis]}
                                onChange={(event) => {
                                    const next = [...stack];
                                    next[axis] = Number(event.target.value);
                                    setIndices(next);
                                }}
                                className="w-full"
                            />
                        </label>
                    ))}
                    {image.isFetching && <p role="status">Loading image...</p>}
                    {image.error && <p role="alert">Failed to load image: {image.error.message}</p>}
                    {image.data && !image.isFetching && !image.error && (
                        <div className="h-[600px]">
                            <PlotlyHeatmap
                                array={image.data}
                                lockPlotHeightToParent
                                lockPlotWidthHeightToInputArray={false}
                                colorScale="Viridis"
                                showTicks={false}
                                showScale
                                enableLogScale
                                flipYAxis
                            />
                        </div>
                    )}
                </>
            )}
        </section>
    );
}
