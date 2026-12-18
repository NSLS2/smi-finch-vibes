import { TiledFinder } from '@blueskyproject/finch';
export default function TiledDataPage() {

    return (
        <div className="flex flex-col items-center justify-start gap-4 py-4 max-w-96 mx-auto">
            <TiledFinder
                size="large"
                reverseSort={false}
                initialPath="smi/migration"
                oidcRedirectUrl={`${window.location.origin}/tiled-callback.html`}
            />
        </div>
    );
}