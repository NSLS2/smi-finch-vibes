import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { OphydSimProvider, createOphydSim, useSimSignal } from '@/lib/ophyd-sim';
import { QServerSimProvider } from '@/lib/qserver-sim/react/QServerSimProvider';
import { defaultQServer } from '@/lib/qserver-sim/scenarios/defaultQServer';

it('keeps both shared tick loops alive until their last provider unmounts', () => {
    const ophyd = createOphydSim({ devices: [] });
    const queue = defaultQServer();
    const stops = [vi.spyOn(ophyd, 'stop'), vi.spyOn(queue, 'stop')];
    const providers = <OphydSimProvider sim={ophyd}><QServerSimProvider sim={queue}>{null}</QServerSimProvider></OphydSimProvider>;
    const first = render(providers);
    const second = render(providers);
    first.unmount();
    for (const stop of stops) expect(stop).not.toHaveBeenCalled();
    second.unmount();
    for (const stop of stops) expect(stop).toHaveBeenCalledTimes(1);
});

it('clears a signal when the new PV or simulator has no value', () => {
    function Readback({ name }: { name: string }) {
        return <output>{useSimSignal<number>(name) ?? 'unset'}</output>;
    }
    const sim = createOphydSim({ devices: [] });
    sim.set('a', 123);
    const view = render(<OphydSimProvider sim={sim}><Readback name="a" /></OphydSimProvider>);
    expect(screen.getByText('123')).toBeDefined();
    view.rerender(<OphydSimProvider sim={sim}><Readback name="b" /></OphydSimProvider>);
    expect(screen.getByText('unset')).toBeDefined();
    view.rerender(<OphydSimProvider sim={sim}><Readback name="a" /></OphydSimProvider>);
    view.rerender(<OphydSimProvider sim={createOphydSim({ devices: [] })}><Readback name="a" /></OphydSimProvider>);
    expect(screen.getByText('unset')).toBeDefined();
});
