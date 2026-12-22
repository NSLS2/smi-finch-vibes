from types import SimpleNamespace

import numpy as np
import pytest
import xarray as xr
from smi_tiled import loader, load_dataset, workflows

from examples import Field, synthetic_result, xrr_data
from test_workflows import workstation, finish


def test_xrr_dataset_roundtrip(workstation, tmp_path):
    _, call, ws = workstation
    ws.catalog['fixture-a']['primary']['data'] = xrr_data()
    selection = dict(uids=['fixture-a'], technique='xrr')
    call('workflow', **selection)
    finish(call)
    view = call('workflow-preview', **selection)
    assert view['name'] == 'corrected' and 'R' not in view['names']
    np.testing.assert_allclose(view['y'], np.exp(-np.arange(12)/10))
    np.testing.assert_allclose(call('workflow-preview', **selection, name='factor')['y'], [1, 1.6])
    assert call('workflow-preview', technique='xrr', uids=['fixture-b']) is None
    path = tmp_path / 'result.npz'
    path.write_bytes(call('workflow-download', **selection, version=view['version']))
    ds = load_dataset(path)
    np.testing.assert_allclose(ds.qz, view['x'])
    np.testing.assert_allclose(ds.raw, xrr_data()['pil2M_stats1_total'].values)


def test_nexafs_group(workstation):
    _, call, ws = workstation
    for i, run in enumerate(ws.catalog.values()):
        run['primary']['data'] = {'energy_energy': Field([2100+i, 2101+i]),
                                  'signal': Field([2+i, 4+i])}
    selection = dict(uids=list(ws.catalog), technique='nexafs')
    call('workflow', **selection, settings={'field': 'signal', 'display_scale': 'minmax'})
    finish(call)
    view = call('workflow-preview', **selection)
    assert view['x'] == [2100, 2101, 2101, 2102]
    assert view['y'] == [2, 4, 3, 5] and 'display' in view['names']


@pytest.mark.parametrize('technique', ['gisaxs', 'giwaxs'])
def test_gi_maps(workstation, monkeypatch, technique):
    _, call, ws = workstation

    def fake_load(self, uid, detector, **kwargs):
        assert kwargs['_run'] is ws.catalog[uid]
        self._loaded_geometry[(uid, detector)] = SimpleNamespace(
            beam_center_row_px=4, beam_center_col_px=7, pixel_m=.000172,
            theta_zero_deg=0, sample_offset_x_mm=0, sample_offset_z_mm=0,
            panels=[SimpleNamespace(col_start=0, col_end=15, offset_deg=0)],
            rotation_k=3, active_beamstop=None, beamstop_pos_mm=0)
        return xr.DataArray(np.ones((1, 15, 9)), dims=('frame','y','x'),
            attrs=dict(pixel1=.000172, pixel2=.000172, dist=2., poni1=.001, poni2=.001,
                       smi_waxs_bsx_per_frame=[0.]))

    monkeypatch.setattr(loader.TiledSMISWAXSLoader, 'loadSingleImage', fake_load)
    monkeypatch.setattr(workflows, 'make_saxs_mask_from_spec', lambda shape, *a, **kw: np.ones(shape, bool))
    monkeypatch.setattr(workflows, 'make_waxs_mask_callable', lambda *a, **kw: lambda *args: np.ones((9,15), bool))
    selection = dict(uids=['fixture-a'], technique=technique)
    options = dict(energy_ev=10000, incident_angle_deg=5, n_qxy=10, n_qz=15)
    if technique == 'giwaxs':
        options['arc_deg'] = 10
    call('workflow', **selection, settings=options)
    finish(call)
    view = call('workflow-preview', **selection, name='frame_counts')
    assert view['context']['uid'] == 'fixture-a'
    assert np.shape(view['z']) == (15, 10)
    assert np.sum(view['z']) == 135


def test_transmission_combined(workstation, monkeypatch):
    _, call, ws = workstation
    def integrate(uid, run, progress):
        assert run is ws.catalog[uid]
        return synthetic_result(uid, progress=progress)
    monkeypatch.setattr(workflows, 'reduce_smi_combined', integrate)
    selection = dict(uids=['fixture-a'], technique='transmission')
    call('workflow', **selection)
    finish(call)
    assert 'offline fixture' in [s['stage'] for s in call('job')['stages']]
    view = call('workflow-preview', **selection)
    assert view['name'] == 'radial_I' and len(view['x']) == 150
    assert np.shape(call('workflow-preview', **selection, name='map_intensity')['z']) == (45, 150)


def test_cd_orders(workstation, monkeypatch):
    _, call, ws = workstation
    ws.catalog['fixture-a']['primary']['data'] = {
        'pil2M_image': Field(np.ones((2, 6, 512))), 'stage_phi': Field([-1., 1.]),
    }
    monkeypatch.setattr(loader, 'resolve_saxs_geometry', lambda run: SimpleNamespace(
        beam_center_row_px=3., beam_center_col_px=0., dist_m=1., pixel2_m=.000172))
    selection = dict(uids=['fixture-a'], technique='cdsaxs')
    call('workflow', **selection, settings=dict(pitch_nm=12, half_width=2, energy_ev=16100, orders=[2, 100]))
    finish(call)
    view = call('workflow-preview', **selection, name='success', index=1)
    assert view['selected'] == 100 and view['x'] == [-1., 1.]
    assert view['y'] == [False, False]


def test_energy_peak_axis_and_sampled_map():
    from techniques import preview

    ds = xr.Dataset(
        {'amplitude': (('peak', 'event'), [[2., 3.], [5., 7.]]),
         'corrected': (('event', 'q'), np.ones((2, 1200)))},
        coords={'peak': ['a', 'b'], 'energy_ev': ('event', [2000., 2010.])},
    )
    curve = preview(ds, 'transmission', 'amplitude', 1)
    assert curve['selected'] == 'b'
    np.testing.assert_array_equal(curve['x'], [2000, 2010])
    np.testing.assert_array_equal(curve['y'], [5, 7])
    image = preview(ds, 'transmission', 'corrected')
    assert image['sampled'] and image['z'].shape == (2, 400)
    assert image['x'][-1] == 1197


def test_profile_uses_unsampled_values_and_selected_frame(workstation):
    _, call, ws = workstation
    z = np.stack([np.zeros((3, 1200)), np.arange(3600).reshape(3, 1200) - 1300.])
    z[1, 1, 12] = np.nan
    ds = xr.Dataset({'frame_intensity': (('frame','qz','qxy'), z)},
                    coords={'qz':[2., 1., 0.], 'qxy': np.arange(1200) * .5})
    ws.workflow_result = (['fixture-a'], 'giwaxs', {}, ds, 'test-version')
    args = dict(uids=['fixture-a'], technique='giwaxs', version='test-version',
                name='frame_intensity', index=1, line=[0,1,599,1])
    cut = call('workflow-profile', **args, tool='Horizontal', width=1)
    assert len(cut['x']) == 1200 and cut['x'][1] == .5
    assert cut['y'][1] == -99 and cut['y'][12] is None
    band = call('workflow-profile', **args, tool='Horizontal', width=3)
    assert band['y'][12] == -88
    # A drawn band is in axis units, even for a descending source axis.
    args['line'] = [0, .8, 20, 2.1]
    drawn = call('workflow-profile', **args, tool='Horizontal', band=True)
    assert drawn['bins'] == 2 and drawn['bounds'] == [2., 1.]
    assert drawn['y'][1] == -699 and drawn['y'][12] == -1288
    args['line'] = [1, 0, 2, 2]
    vertical = call('workflow-profile', **args, tool='Vertical', band=True)
    assert vertical['x'] == [2., 1., 0.] and vertical['y'] == [-1297., -97., 1103.]
    args['line'] = [0,2,1,0]
    diagonal = call('workflow-profile', **args, tool='Straight line', width=1)
    assert diagonal['y'][0] == -1300 and diagonal['y'][-1] == 1102
