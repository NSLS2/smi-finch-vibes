"""Read-only adapters for the original SMI acquisition wizard. No worker connection."""

from dataclasses import asdict
import math
from typing import Literal

from pydantic import BaseModel, Field
from smi_acquire import codegen, interview, registry
from smi_acquire.q_range import (QRangeConfig, d_spacing_nm_range, detector_directional_ranges,
                                 detector_ranges, waxs_center_allowed, waxs_tile_half_width_deg)
from smi_acquire.spec import AxisSpec
from smi_acquire.wizard import WizardState


class Coverage(BaseModel):
    q: Literal['both', 'saxs', 'waxs'] = 'both'
    energy_ev: float = Field(13500, ge=2000, le=25000)
    saxs_distance_m: float = Field(5, ge=1.6, le=9.3)
    waxs_start_deg: float = Field(0, ge=-20, le=70)
    waxs_end_deg: float = Field(20, ge=-20, le=70)
    waxs_tiled: bool = False


def coverage(settings: Coverage):
    config = QRangeConfig(**settings.model_dump(exclude={'q'}))
    rows = [dict(asdict(r), axis='radial') for r in detector_ranges(config, settings.q)]
    rows.extend(asdict(r) for r in detector_directional_ranges(config, settings.q))
    for row in rows:
        row['d_nm'] = d_spacing_nm_range(row['q_low'], row['q_high'])
    return dict(rows=rows, waxs_half_width=waxs_tile_half_width_deg())


def catalog():
    return {kind.type: dict(label=kind.label, description=kind.blurb,
                            fields=[asdict(f) for f in interview.axis_param_schema(kind.type)],
                            defaults=interview.default_axis(kind.type).params)
            for kind in registry.AXIS_KINDS}


class Draft(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    project: str = Field('', max_length=2000)
    scan_name: str = Field('', max_length=128)
    geometry: Literal['transmission', 'reflection'] = 'transmission'
    q: Literal['both', 'saxs', 'waxs'] = 'both'
    exposure: float = Field(gt=0, allow_inf_nan=False)
    heater: Literal['linkam', 'lakeshore'] = 'linkam'
    axes: list[dict] = Field(max_length=24)
    md: dict[str, str] = Field(default_factory=dict)
    align: str = ''
    align_angle: float = Field(0.1, allow_inf_nan=False)


def numbers(values):
    if not isinstance(values, list) or len(values) > 10000 or not all(
        type(x) in (int, float) and math.isfinite(x) for x in values
    ):
        raise ValueError('Use at most 10,000 finite numeric points per axis.')
    return values


def parse_axis(row):
    kind = row['type']
    if kind not in registry.AXIS_KIND_BY_TYPE:
        raise ValueError('Unknown scan axis')
    params = row['params']
    clean = {}
    for field in interview.axis_param_schema(kind):
        value = params.get(field.key, field.default)
        if field.kind == 'floatlist':
            numbers(value)
        elif field.kind in ('float', 'int'):
            numbers([value])
            if value < 0 or (field.kind == 'int' and not float(value).is_integer()):
                raise ValueError(f'Invalid {field.label}')
        elif field.kind == 'text' and (not isinstance(value, str) or not value.strip()):
            raise ValueError(f'Enter {field.label}')
        elif field.kind == 'bool' and not isinstance(value, bool):
            raise ValueError(f'Invalid {field.label}')
        clean[field.key] = value
    if kind == 'energy':
        grid = params['grid']
        bounds, steps = numbers(grid['boundaries']), numbers(grid['steps'])
        if (not steps or len(bounds) != len(steps) + 1 or
            any(b <= a or step <= 0 for a, b, step in zip(bounds, bounds[1:], steps)) or
            sum(math.ceil((b-a)/step) for a, b, step in zip(bounds, bounds[1:], steps)) > 10000):
            raise ValueError('Use increasing energy boundaries, one positive step per interval and at most 10,000 points.')
        clean['grid'] = dict(boundaries=bounds, steps=steps)
    if kind in ('energy','temperature'):
        clean['updown'] = params.get('updown') is True
    if clean.get('values') == [] or (kind == 'time' and clean['n_frames'] < 1) or (
        kind == 'spatial' and not (clean['x'] or clean['y'])
    ):
        raise ValueError('Each axis needs at least one point.')
    if clean.get('device') == 'waxs.arc' and not all(map(waxs_center_allowed, clean['values'])):
        raise ValueError('WAXS arc centers from 10° through 14° are excluded.')
    return AxisSpec(kind, clean)


def preview(draft: Draft):
    axes = [parse_axis(row) for row in draft.axes]
    if draft.align and draft.align not in registry.ALIGNMENT_ROUTINES:
        raise ValueError('Unknown alignment routine')
    wizard = WizardState(geometry=draft.geometry, q=draft.q, axes=axes,
                         exposure_s=draft.exposure, project_name=draft.project,
                         scan_name=draft.scan_name, align_routine=draft.align, align_angle=draft.align_angle)
    spec = wizard.to_spec()
    spec.md = draft.md
    spec.samples.rows = [{'name': draft.name}]
    item = codegen.to_queueserver_item(spec)
    payload = item['args'][0]
    context = {}
    for axis, wire, row in zip(axes, payload['axes'], draft.axes):
        p = axis.params
        # Translate the wizard fields the older queue translator leaves at worker defaults.
        for key in ('settle', 'soak', 'first_soak', 'equilibration', 'snake'):
            if key in p:
                wire[key] = p[key]
        if axis.type == 'temperature':
            wire['heater'] = draft.heater
        if axis.type == 'spatial':
            context.update(piezo_x=p['motor_object']+'.x', piezo_y=p['motor_object']+'.y')
        if axis.type in ('potential', 'rh'):
            binding = row.get('binding', '').strip()
            if not binding:
                raise ValueError(f'Enter the worker setter name for {axis.type}.')
            context['set_' + axis.type] = binding
        if wire.get('flux_signal'):
            context['flux_signal'] = wire.pop('flux_signal')
    if context:
        payload['context'] = context
    return dict(item=item, events=spec.events_per_sample(), warnings=spec.order_warnings())
