import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useQSAddItem } from '../../components/QServer/hooks/useQSAddItem';

const plans = { plans_allowed: {
    shopen: { parameters: [] },
    count: { parameters: [{ name: 'md' }] },
    det_exposure_time: { parameters: [
        { name: 'exp_t' }, { name: 'meas_t', default: '1' }, { name: 'period_delay', default: '0.001' },
    ] },
} };
const devices = { devices_allowed: {} };
const add = vi.fn();
const execute = vi.fn();
vi.mock('@/api/qServer', () => ({
    useQueueGetPlansAllowedQuery: () => ({ data: plans }),
    useQueueGetDevicesAllowedQuery: () => ({ data: devices }),
    useQueueAddItemMutation: () => ({ mutate: add }),
    useQueueExecuteItemMutation: () => ({ mutate: execute }),
}));

describe('QueueServer Add Item metadata', () => {
    it.each([{}, { sample_name: 'fixture' }])('uses only declared fields with constant metadata %j', (globalMetadata) => {
        const { result } = renderHook(() => useQSAddItem({ globalMetadata, isGlobalMetadataChecked: true }));
        act(() => result.current.handlePlanSelect('count'));
        expect(result.current.body.item.kwargs).toEqual({ md: globalMetadata });
        act(() => result.current.handlePlanSelect('shopen'));
        const item = { name: 'shopen', item_type: 'plan', kwargs: {} };
        expect(result.current.body.item).toEqual(item);
        act(() => {
            result.current.submitPlan(result.current.body);
            result.current.executePlan(result.current.body);
        });
        expect(add).toHaveBeenLastCalledWith({ item, pos: 'back' }, expect.anything());
        expect(execute).toHaveBeenLastCalledWith({ item }, expect.anything());
    });

    it('can copy an older shopen item containing injected metadata', () => {
        const options = { copiedPlan: { name: 'shopen', parameters: { md: {} } }, globalMetadata: {} };
        const { result } = renderHook(() => useQSAddItem(options));
        expect(result.current.body.item).toEqual({ name: 'shopen', item_type: 'plan', kwargs: {} });
    });
});

describe('QueueServer exposure times', () => {
    it('uses numeric fields even with an untyped worker signature and keeps blank defaults omitted', () => {
        const { result } = renderHook(() => useQSAddItem());
        act(() => result.current.handlePlanSelect('det_exposure_time'));
        const fields = result.current.parameters!;
        for (const field of Object.values(fields)) expect(field.annotation?.type).toBe('float');
        expect(result.current.checkRequiredParameters()).toBe(false);
        expect(fields.meas_t.required).toBe(false);
        expect(fields.period_delay.required).toBe(false);
        expect(result.current.body.item.kwargs).toEqual({});
    });

    it('sends numbers for both queue and immediate execution when copying a failed item', () => {
        const options = { globalMetadata: {}, copiedPlan: { name: 'det_exposure_time',
            parameters: { exp_t: '0.25', meas_t: '1', period_delay: '0' } } };
        const { result } = renderHook(() => useQSAddItem(options));
        const item = { name: 'det_exposure_time', item_type: 'plan',
            kwargs: { exp_t: 0.25, meas_t: 1, period_delay: 0 } };
        expect(result.current.body.item).toEqual(item);
        act(() => {
            result.current.submitPlan(result.current.body);
            result.current.executePlan(result.current.body);
        });
        expect(add).toHaveBeenLastCalledWith({ item, pos: 'back' }, expect.anything());
        expect(execute).toHaveBeenLastCalledWith({ item }, expect.anything());
    });
});
