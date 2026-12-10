import type { ReactNode } from 'react';
import { useSimulatorLifecycle } from '../../useSimulatorLifecycle';
import type { OphydSim } from '../core/types';
import { OphydSimContext } from './OphydSimContext';

export interface OphydSimProviderProps {
    /**
     * The simulator instance. Must be stable across renders — wrap creation
     * in useMemo or define at module scope to avoid resetting on each render.
     */
    sim: OphydSim;
    children: ReactNode;
}

export function OphydSimProvider({ sim, children }: OphydSimProviderProps) {
    useSimulatorLifecycle(sim);

    return <OphydSimContext.Provider value={sim}>{children}</OphydSimContext.Provider>;
}
