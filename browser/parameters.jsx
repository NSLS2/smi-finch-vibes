import React from 'react';

// Paths correspond to the smi-tiled adapter's accepted analysis options.
// Empty fields omit the override so the backend, not the UI, supplies defaults.
export default function GeometryOptions({ settings, geometry, update, notify }) {
  const transmission = geometry === 'transmission';
  const waxs = transmission ? 'waxs_kwargs' : 'waxs_cal_overrides';
  const groups = [
    [
      'WAXS geometry',
      [
        ['Energy (keV)', 'energy_kev'],
        ['Sample distance (mm)', 'sample_distance_mm'],
        ['Pixel size (mm)', 'pixel_size_mm'],
        ['Beam row (px)', 'beam_center_row'],
        ['Beam column (px)', 'beam_center_col'],
        ['Panel column ranges', 'panel_col_ranges', 'array'],
        ['Panel angular offsets (°)', 'panel_offsets_deg', 'array'],
        ['Panel tilt corrections (°)', 'panel_delta_deg', 'array'],
        ['Panel row shifts (px)', 'panel_row_shifts', 'array'],
        ['Panel column shifts (px)', 'panel_col_shifts', 'array'],
        ['Arc zero (°)', 'theta_zero_deg'],
        ['Sample X offset (mm)', 'sample_offset_x_mm'],
        ['Sample Z offset (mm)', 'sample_offset_z_mm'],
        ['Column drift per arc degree', 'beam_col_per_arc_deg'],
        ['Horizontal q sign', 'q_horizontal_sign'],
        ['Vertical q sign', 'q_vertical_sign'],
        ['Quarter turns', 'rotation_k'],
        ['Beamstop X reference (mm)', 'waxs_bsx_ref'],
      ].map(([label, key, type]) => [label, waxs + '.' + key, type]),
    ],
  ];
  if (transmission)
    groups.push(
      [
        'Detector offsets and orientation',
        [
          ['SAXS beam-center Δ [row, column] (px)', 'saxs_beam_delta_px', 'array'],
          ['WAXS beam-center Δ [row, column] (px)', 'waxs_beam_delta_px', 'array'],
          ['Rotate SAXS 90° clockwise', 'backend_options.saxs_rotate_cw_90', 'bool'],
          ['Flip WAXS horizontally', 'backend_options.waxs_flip_horizontal', 'bool'],
          ['WAXS qx shift (nm⁻¹)', 'backend_options.waxs_qx_shift_nm'],
          ['WAXS qy shift (nm⁻¹)', 'backend_options.waxs_qy_shift_nm'],
        ],
      ],
      [
        'Dynamic SAXS masking',
        [
          ['Calculate per-frame SAXS mask', 'saxs_kwargs.dynamic_saxs_mask', 'bool'],
          ['Include WAXS shadow', 'saxs_kwargs.dynamic_saxs_kwargs.waxs_shadow.enabled', 'bool'],
          [
            'Beam visible angle (°)',
            'saxs_kwargs.dynamic_saxs_kwargs.waxs_shadow.beam_visible_deg',
          ],
          ['Clear edge angle (°)', 'saxs_kwargs.dynamic_saxs_kwargs.waxs_shadow.clear_edge_deg'],
          ['Include aperture', 'saxs_kwargs.dynamic_saxs_kwargs.aperture.enabled', 'bool'],
          ['AgBh ring order', 'saxs_kwargs.dynamic_saxs_kwargs.aperture.agbh_ring_order'],
          ['q margin fraction', 'saxs_kwargs.dynamic_saxs_kwargs.aperture.q_margin_fraction'],
          ['q cutoff (nm⁻¹)', 'saxs_kwargs.dynamic_saxs_kwargs.aperture.q_cutoff'],
        ],
      ],
    );
  function write(path, value, source) {
    const [key, ...rest] = path.split('.');
    const result = { ...source };
    if (rest.length) {
      const nested = write(rest.join('.'), value, result[key]);
      if (Object.keys(nested).length) result[key] = nested;
      else delete result[key];
    } else if (value === undefined) delete result[key];
    else result[key] = value;
    return result;
  }
  return groups.map(([title, fields]) => (
    <details key={title}>
      <summary>{title}</summary>
      <fieldset>
        {fields.map(([label, path, type]) => {
          const v = path.split('.').reduce((obj, k) => obj?.[k], settings),
            set = (value) => update(write(path, value, settings));
          return (
            <label key={path}>
              {label}{' '}
              {type === 'bool' ? (
                <select
                  value={v === undefined ? '' : String(v)}
                  onChange={(e) =>
                    set(e.target.value === '' ? undefined : e.target.value === 'true')
                  }
                >
                  <option value="">Default</option>
                  <option value="true">On</option>
                  <option value="false">Off</option>
                </select>
              ) : type === 'array' ? (
                <input
                  key={JSON.stringify(v)}
                  defaultValue={v ? JSON.stringify(v) : ''}
                  placeholder="JSON array"
                  onBlur={(e) => {
                    try {
                      if (!e.target.value.trim()) {
                        set(undefined);
                        return;
                      }
                      const values = JSON.parse(e.target.value);
                      if (!Array.isArray(values) || !values.flat().every(Number.isFinite))
                        throw Error('Use an array of numbers');
                      set(values);
                    } catch (err) {
                      notify(err.message);
                      e.target.value = v ? JSON.stringify(v) : '';
                    }
                  }}
                />
              ) : (
                <input
                  type="number"
                  step="any"
                  value={v ?? ''}
                  placeholder="Default"
                  onChange={(e) => set(e.target.value === '' ? undefined : +e.target.value)}
                />
              )}
            </label>
          );
        })}
        <button
          onClick={() =>
            update(fields.reduce((s, [, path]) => write(path, undefined, s), settings))
          }
        >
          Reset {title.toLowerCase()}
        </button>
      </fieldset>
    </details>
  ));
}
