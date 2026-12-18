import { TiledAPI } from '@blueskyproject/finch';

export function getTiledAuthOptions(
    baseUrl: string,
    configuredBaseUrl: string,
    apiKey: string | null,
): Pick<TiledAPI.TiledRequestOptions, 'apiKey' | 'headers'> {
    if (apiKey) return { apiKey };
    // Viewer sessions belong to the configured server, not arbitrary URL overrides.
    if (baseUrl.replace(/\/+$/, '') !== configuredBaseUrl.replace(/\/+$/, '')) return {};
    const session = TiledAPI.getGlobalTiledSession();
    return session ? { headers: { Authorization: `Bearer ${session.accessToken}` } } : {};
}
