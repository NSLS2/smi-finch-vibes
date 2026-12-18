/* eslint-disable react-refresh/only-export-components */
import { useOptionalFinchConfig } from '@blueskyproject/finch';

export { FinchConfigProvider, useOptionalFinchConfig } from '@blueskyproject/finch';
export type { FinchConfig } from '@blueskyproject/finch';

export function useFinchConfig() {
    const config = useOptionalFinchConfig();
    if (!config) {
        throw new Error('useFinchConfig must be used within a FinchConfigProvider');
    }
    return config;
}
