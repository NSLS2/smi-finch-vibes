import { TiledAPI } from '@blueskyproject/finch';

const sessionClients = new Map<string, TiledAPI.TiledApiClient>();

export function getTiledAuthOptions(
    baseUrl: string,
    configuredBaseUrl: string,
    apiKey: string | null,
): Pick<TiledAPI.TiledRequestOptions, 'apiKey' | 'client'> {
    if (apiKey) return { apiKey };
    const serverUrl = configuredBaseUrl.replace(/\/+$/, '');
    // Viewer sessions belong to the configured server, not arbitrary URL overrides.
    if (baseUrl.replace(/\/+$/, '') !== serverUrl) return { apiKey: null };
    let client = sessionClients.get(serverUrl);
    if (!client) {
        const sessionClient = new TiledAPI.TiledApiClient({ baseUrl: serverUrl });
        // Runs before Finch's auth interceptor, picking up viewer login/logout and refreshed tokens.
        sessionClient.addRequestInterceptor((config) => {
            sessionClient.setBearerToken(sessionClient.getStoredTokens()?.accessToken ?? null);
            return config;
        });
        sessionClients.set(serverUrl, sessionClient);
        client = sessionClient;
    }
    // Let Finch attach the token: an explicit Authorization header disables its 401 refresh.
    return { client: client.getAxiosClient() };
}
