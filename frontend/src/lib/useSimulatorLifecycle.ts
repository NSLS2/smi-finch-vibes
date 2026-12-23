import { useEffect } from 'react';

interface Simulator {
    start(): void;
    stop(): void;
}

const owners = new WeakMap<Simulator, number>();

/** Share one tick loop across all mounted providers for a simulator. */
export function useSimulatorLifecycle(sim: Simulator) {
    useEffect(() => {
        const count = owners.get(sim) ?? 0;
        if (count === 0) sim.start();
        owners.set(sim, count + 1);
        return () => {
            const remaining = owners.get(sim)! - 1;
            if (remaining === 0) {
                owners.delete(sim);
                sim.stop();
            } else {
                owners.set(sim, remaining);
            }
        };
    }, [sim]);
}
