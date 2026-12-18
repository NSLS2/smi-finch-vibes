import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';

const sessionKeys = ['tiledRefreshToken', 'tiledAccessToken', 'tiledApiKey'];

function readSessionIdentity() {
    return [
        localStorage.getItem('tiledRefreshToken'),
        Boolean(localStorage.getItem('tiledAccessToken')),
        localStorage.getItem('tiledApiKey'),
    ];
}

export default function TiledSessionBoundary({ children }: { children: ReactNode }) {
    const queryClient = useQueryClient();
    const identity = useRef(readSessionIdentity());
    const [generation, setGeneration] = useState(0);

    useEffect(() => {
        const checkSession = () => {
            const next = readSessionIdentity();
            if (next.every((value, index) => value === identity.current[index])) return;
            identity.current = next;
            // This app's shared client holds Tiled data; clear also cancels pending queries.
            queryClient.clear();
            setGeneration((current) => current + 1);
        };
        const onStorage = (event: StorageEvent) => {
            if (event.storageArea !== localStorage) return;
            if (event.key === null || sessionKeys.includes(event.key)) checkSession();
        };
        window.addEventListener('finch:tiled-session-changed', checkSession);
        window.addEventListener('storage', onStorage);
        checkSession();
        return () => {
            window.removeEventListener('finch:tiled-session-changed', checkSession);
            window.removeEventListener('storage', onStorage);
        };
    }, [queryClient]);

    // Remount the pages as well as clearing queries: run lists and selections use local state.
    return <Fragment key={generation}>{children}</Fragment>;
}
