"""Run smi-tiled workflows and project one bounded view of a dataset at a time."""

import json
import xarray as xr
import smi_tiled


GI = {'incident_angle_deg', 'theta_offset', 'n_qxy', 'n_qz', 'pixel_splitting',
      'normalize', 'scale_method', 'min_overlap', 'per_frame', 'keep_frames',
      'combine_conditions', 'azimuth', 'q_edges', 'mask'}
OPTIONS = {
    'giwaxs': GI | {'arc_deg', 'waxs_bsx_ref'},
    'gisaxs': GI,
    'xrr': {'roi_field', 'angle_field', 'attenuation_field', 'roi', 'image_field',
            'direct_beam', 'fit_crossovers', 'window_points', 'reference_level'},
    'nexafs': {'field', 'roi', 'image_field', 'monitor', 'reference_run', 'energy_field', 'display_scale'},
    'cdsaxs': {'pitch_nm', 'phi_field', 'phi_deg', 'half_width', 'center_row', 'center_col',
               'distance_mm', 'alignment_order', 'orders', 'half_window', 'phi_offset_deg',
               'substrate_optical_depth'},
    'transmission': {'n_q', 'n_chi', 'target', 'q_edges', 'azimuth', 'per_frame',
                     'weighting', 'pixel_splitting', 'peaks', 'fit_options', 'solid_angle_correction',
                     'saxs_mask', 'waxs_mask'},
}


def reduce(runs, technique, settings, catalog, progress=None):
    if not all(callable(getattr(smi_tiled, name, None)) for name in ('reduce_all', 'export_dataset')):
        raise ValueError('Update the sibling smi-tiled checkout to a version with reduce_all and export_dataset, then restart Finch.')
    if technique not in OPTIONS or not isinstance(settings, dict):
        raise ValueError('Choose a supported technique and a settings object')
    params = settings.copy()
    allowed = OPTIONS[technique] | {'frames'}
    if technique != 'transmission':
        allowed = allowed | {'energy_ev'}
    unknown = params.keys() - allowed
    if unknown:
        raise ValueError('Unsupported settings: ' + ', '.join(sorted(unknown)))
    for key in ('mask', 'saxs_mask', 'waxs_mask'):
        if key in params and not isinstance(params[key], dict):
            raise ValueError('Supply a detector mask object')
    if 'frames' in params:
        first, stop = params['frames']
        if not all(type(i) is int for i in (first, stop)) or not 0 <= first < stop:
            raise ValueError('Use zero-based frames [first, exclusive stop]')
        params['frames'] = slice(first, stop)
    for key, maximum in [('n_q', 8192), ('n_chi', 4096), ('n_qxy', 4096), ('n_qz', 4096), ('pixel_splitting', 8)]:
        if key in params and (type(params[key]) is not int or not 1 <= params[key] <= maximum):
            raise ValueError(f'{key} must be an integer from 1 to {maximum}')
    if 'q_edges' in params and not 2 <= len(params['q_edges']) <= 8193:
        raise ValueError('Supply 2–8193 q edges')
    if 'reference_run' in params and not isinstance(params['reference_run'], str):
        raise ValueError('Supply a reference run UID')
    # Explicit signal choice replaces the alternative recorded in the start document.
    if technique in ('xrr', 'nexafs'):
        field = 'field' if technique == 'nexafs' else 'roi_field'
        if params.get('roi') is not None:
            params.setdefault(field, None)
        elif params.get(field):
            params.setdefault('roi', None)
    if technique == 'transmission' and progress:
        params['progress'] = progress
    result = smi_tiled.reduce_all(runs[0] if len(runs) == 1 else runs, technique=technique,
                        catalog=catalog, **params)
    ds = result if isinstance(result, xr.Dataset) else combined_dataset(result)
    ds.attrs.update(finch_technique=technique, finch_overrides=json.dumps(settings),
                    finch_uids=json.dumps([r.metadata['start']['uid'] for r in runs]))
    return ds


def combined_dataset(result):
    # Full-circle single-run transmission returns the combined result class.
    parts = []
    for prefix, ds in [('radial', result.merged_iq), ('map', result.merged_qchi),
                       ('frame', result.per_frame_iq)]:
        if ds is not None:
            parts.append(ds.rename({k: f'{prefix}_{k}' for k in ds.data_vars}))
    if not parts:
        raise ValueError('No transmission products available')
    return xr.merge(parts, join='exact')


def label(variable):
    units = variable.attrs.get('units') or {
        'q': 'nm⁻¹', 'qxy': 'nm⁻¹', 'qz': 'nm⁻¹', 'chi': '°', 'phi_deg': '°',
        'energy_ev': 'eV', 'center': 'nm⁻¹', 'fwhm': 'nm⁻¹',
    }.get(variable.name)
    return f'{variable.name} ({units})' if units else variable.name


def preview(ds, technique, name=None, index=0, *, profile=None):
    names = [k for k, v in ds.data_vars.items() if v.dtype.kind in 'biuf' and v.size and 0 < v.ndim <= 3]
    if not names:
        raise ValueError('No displayable numeric products')
    preferred = ['R', 'corrected', 'normalized', 'yield', 'amplitude', 'radial_I', 'intensity', 'frame_intensity']
    name = name or next((k for k in preferred if k in names), names[0])
    if name not in names:
        raise ValueError('Unknown product')
    v = ds[name]
    info = dict(names=names, name=name, label=label(v), shape=dict(v.sizes), sampled=False)
    if name in ('intensity', 'counts') and 'frame_' + name in names:
        info['stack'] = 'frame_' + name
        info['length'] = ds.sizes['frame']
    # Separate named peaks and diffraction orders instead of interpolating across them.
    if v.ndim == 3 or (v.ndim == 2 and {'order', 'peak'}.intersection(v.dims)):
        dim = next((d for d in ('order', 'peak', 'frame') if d in v.dims), v.dims[0])
        if not 0 <= index < v.sizes[dim]:
            raise ValueError('Invalid product index')
        info.update(selector=dim, length=v.sizes[dim], selected=v[dim].values[index])
        info['context'] = {k: c.values[index] for k, c in ds.coords.items() if c.dims == (dim,)}
        v = v.isel({dim: index})
    if v.ndim == 1:
        if profile is not None:
            raise ValueError('Choose a two-dimensional map')
        dim = v.dims[0]
        axis = {'xrr': 'qz', 'nexafs': 'energy', 'cdsaxs': 'phi_deg', 'transmission': 'energy_ev'}.get(technique)
        x = ds[axis] if dim == 'event' and axis in ds else v[dim]
        stride = max(1, (v.size + 9999) // 10000)
        info.update(x=x.values[::stride], y=v.values[::stride], xlabel=label(x), sampled=stride > 1)
    else:
        xdim = next((d for d in ('qxy', 'q', 'column') if d in v.dims), v.dims[-1])
        ydim = next(d for d in v.dims if d != xdim)
        v = v.transpose(ydim, xdim)
        if profile is not None:
            from science import map_profile
            return map_profile(v.values, v[xdim].values, v[ydim].values, profile)
        steps = {d: slice(None, None, max(1, (n + 399) // 400)) for d, n in v.sizes.items()}
        view = v.isel(steps)
        # Dimensions without explicit coordinates must retain original indices.
        info.update(z=view.values, x=v[xdim].values[steps[xdim]], y=v[ydim].values[steps[ydim]],
                    xlabel=label(v[xdim]), ylabel=label(v[ydim]), sampled=view.shape != v.shape)
    return info


def workflow_profile(ds, technique, data):
    return preview(ds, technique, data['name'], int(data['index']), profile=data)
