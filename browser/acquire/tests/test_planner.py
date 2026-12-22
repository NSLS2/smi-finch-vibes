import pytest

from acquire.planner import Coverage, Draft, catalog, coverage, preview


def test_planning_geometry_and_recipe_use_original_models():
    near = coverage(Coverage(q='saxs', saxs_distance_m=1.6))
    far = coverage(Coverage(q='saxs', saxs_distance_m=9.3))
    assert near['rows'][0]['q_high'] > far['rows'][0]['q_high']
    assert [r['axis'] for r in near['rows']] == ['radial', 'qx', 'qy']
    axes = catalog()
    recipe = Draft(name='film', exposure=0.5, heater='lakeshore', axes=[
        {'type': 'temperature', 'params': axes['temperature']['defaults']},
        {'type': 'time', 'params': {'n_frames': 4, 'period': 2}},
    ])
    result = preview(recipe)
    assert result['events'] == 12
    temperature, frames = result['item']['args'][0]['axes']
    assert temperature['heater'] == 'lakeshore' and temperature['first_soak'] == 300
    assert frames == {'type':'time', 'n_frames':4, 'period':2}


def test_invalid_grids_and_excluded_arc_are_not_queueable():
    for axis in [dict(type='energy', params={'grid':{'boundaries':[2000,25000], 'steps':[1e-6]}}),
                 dict(type='motor', params={'device':'waxs.arc', 'values':[12]})]:
        with pytest.raises(ValueError):
            preview(Draft(name='film', exposure=1, axes=[axis]))
