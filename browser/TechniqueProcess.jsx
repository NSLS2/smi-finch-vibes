import React, { useState } from 'react';
import { download, ErrorText, Plot, request, Select, Tree } from './ui';
import ProcessedMap, { useFrameData } from './ProcessedMap';

const gi = [
  'incident_angle_deg',
  'n_qxy',
  'n_qz',
  'pixel_splitting',
  'normalize',
  'per_frame',
  'azimuth',
];
const fields = {
  giwaxs: [...gi, 'arc_deg'],
  gisaxs: gi,
  xrr: [
    'roi_field',
    'angle_field',
    'attenuation_field',
    'direct_beam',
    'fit_crossovers',
    'window_points',
    'roi',
    'image_field',
  ],
  nexafs: [
    'field',
    'monitor',
    'energy_field',
    'reference_run',
    'display_scale',
    'roi',
    'image_field',
  ],
  cdsaxs: [
    'pitch_nm',
    'phi_field',
    'half_width',
    'orders',
    'half_window',
    'phi_offset_deg',
    'alignment_order',
  ],
  transmission: ['target', 'azimuth', 'per_frame', 'weighting', 'n_q', 'n_chi'],
};
const choices = {
  normalize: ['true', 'false'],
  fit_crossovers: ['true', 'false'],
  per_frame: ['true', 'false'],
  target: ['merged', 'saxs', 'waxs'],
  weighting: ['counts', 'bins'],
  display_scale: ['minmax', 'max'],
};
const hints = {
  giwaxs:
    'WAXS qxy–qz maps. Group only matching sample orientations. Normalize fits overlap gains.',
  gisaxs: 'SAXS qxy–qz maps. Use per frame for changing incidence or energy.',
  xrr: 'Use a recorded ROI field or a raw pixel ROI. Corrected counts are not absolute R. Supply a direct-beam reference for R.',
  nexafs:
    'Select a yield field or raw pixel ROI. Reference run takes a UID. Display scaling leaves the quantitative yield intact.',
  cdsaxs:
    'Use a known pitch and recorded phi field. Check fit success before interpreting order amplitudes or centers.',
  transmission:
    'For sectors, set q bins and azimuth in degrees. For per-frame profiles choose SAXS or WAXS and supply q bins.',
};

function parse(key, text) {
  if (['roi', 'frames', 'orders', 'azimuth'].includes(key)) return JSON.parse(`[${text}]`);
  if (key === 'attenuation_field' && text === 'null') return null;
  if (['normalize', 'per_frame', 'fit_crossovers'].includes(key)) return text === 'true';
  if (
    key.endsWith('field') ||
    ['monitor', 'reference_run', 'display_scale', 'target', 'weighting'].includes(key)
  )
    return text;
  if (key === 'direct_beam' && !Number.isFinite(Number(text))) return text;
  if (!Number.isFinite(Number(text))) throw Error(`Expected a number for ${key}`);
  return Number(text);
}

export default function TechniqueProcess({
  technique,
  uids,
  start,
  notify,
  recipe,
  setRecipe,
  rev,
  masks,
  setMasks,
}) {
  const [groupKey, setGroupKey] = useState(null);
  const group = groupKey === JSON.stringify(uids);
  const selected = group ? uids : uids.slice(0, 1);
  const activeMasks =
    technique === 'transmission'
      ? masks
      : technique === 'gisaxs' && masks.saxs_mask
        ? { mask: masks.saxs_mask }
        : technique === 'giwaxs' && masks.waxs_mask
          ? { mask: masks.waxs_mask }
          : {};
  const values = recipe.workflows?.[technique] || {};
  function update(key, value) {
    setRecipe((prev) => ({
      ...prev,
      workflows: { ...prev.workflows, [technique]: { ...values, [key]: value } },
    }));
  }
  function process() {
    try {
      const settings = JSON.parse(values.extra || '{}');
      if (!settings || typeof settings !== 'object' || Array.isArray(settings))
        throw Error('Advanced settings must be a JSON object');
      for (const [key, text] of Object.entries(values)) {
        if (!text.trim() || key === 'extra') continue;
        if (key === 'q_bins') {
          const parts = text.split(',').map(Number);
          const [lo, hi, n] = parts;
          if (
            parts.length !== 3 ||
            !parts.every(Number.isFinite) ||
            hi <= lo ||
            !Number.isInteger(n) ||
            n < 1 ||
            n > 8192
          )
            throw Error('Enter q min, max, bins (1–8192)');
          settings.q_edges = Array.from({ length: n + 1 }, (_, i) => lo + ((hi - lo) * i) / n);
        } else settings[key] = parse(key, text.trim());
      }
      start('workflow', { uids: selected, technique, settings: { ...activeMasks, ...settings } });
    } catch (e) {
      notify(e.message);
    }
  }
  const keys = [...fields[technique], 'frames'];
  if (technique !== 'transmission') keys.push('energy_ev');
  if (['giwaxs', 'gisaxs', 'transmission'].includes(technique)) keys.push('q_bins');
  const labels = {
    field: 'Yield field',
    roi: 'Raw ROI (r0,r1,c0,c1)',
    frames: 'Frames (first, stop exclusive)',
    q_bins: 'q min, max, bins (nm⁻¹)',
    orders: 'Orders (comma separated)',
    azimuth: 'Azimuth (start, end °)',
    attenuation_field: 'Attenuation field (null for none)',
    direct_beam: 'Direct beam (field or value)',
    reference_run: 'Reference run UID',
  };
  return (
    <>
      <p>{hints[technique]}</p>
      <fieldset className="workflow-options">
        <legend>Overrides · blank uses recorded values or library defaults</legend>
        {keys.map((key) => (
          <label key={key}>
            {labels[key] || key.replaceAll('_', ' ')}{' '}
            {choices[key] ? (
              <select value={values[key] || ''} onChange={(e) => update(key, e.target.value)}>
                <option value="">Default</option>
                {choices[key].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            ) : (
              <input value={values[key] || ''} onChange={(e) => update(key, e.target.value)} />
            )}
          </label>
        ))}
      </fieldset>
      <details>
        <summary>Advanced smi-tiled options (JSON)</summary>
        <p>Named fields above take precedence. Use JSON arrays for list options here.</p>
        <textarea
          rows={4}
          value={values.extra || ''}
          placeholder="{}"
          onChange={(e) => update('extra', e.target.value)}
        />
      </details>
      {Object.keys(activeMasks).length > 0 && (
        <p>
          Using Explore masks unless overridden in JSON.{' '}
          <button onClick={() => setMasks({})}>Restore default masks</button>
        </p>
      )}
      {uids.length > 1 && (
        <label>
          <input
            type="checkbox"
            checked={group}
            onChange={(e) => setGroupKey(e.target.checked ? JSON.stringify(uids) : null)}
          />{' '}
          Reduce all {uids.length} scans as one group in selection order
        </label>
      )}
      <button onClick={process}>
        {selected.length > 1 ? 'Process group' : 'Process primary scan'}
      </button>
      <small>
        Only the last technique dataset is held in memory. Download before running another
        technique.
      </small>
      <Products
        key={JSON.stringify([selected, rev])}
        technique={technique}
        uids={selected}
        notify={notify}
      />
    </>
  );
}

function Products({ technique, uids, notify }) {
  const [name, choose] = useState('');
  const [index, select] = useState(0);
  const [stack, setStack] = useState('');
  const [log, setLog] = useState(technique === 'xrr');
  const {
    result: data,
    error,
    loading,
    displayed,
  } = useFrameData(
    'workflow-preview',
    { technique, uids, name },
    { index, name: stack || name },
    0,
  );
  if (!data)
    return (
      <>
        <ErrorText value={error} />
        {loading && <p>Loading product…</p>}
        {error && (
          <button
            onClick={() => {
              choose('');
              setStack('');
              select(0);
            }}
          >
            Default product
          </button>
        )}
      </>
    );
  const heat = Boolean(data.z);
  const frameName = data.stack || (data.selector === 'frame' ? data.name : null);
  const mergedName =
    frameName?.startsWith('frame_') && data.names.includes(frameName.slice(6))
      ? frameName.slice(6)
      : null;
  async function save() {
    try {
      const blob = await request('workflow-download', { technique, uids, version: data.version });
      download(blob, `${technique}-${uids[0]}${uids.length > 1 ? '-group' : ''}.npz`);
    } catch (e) {
      notify(e.message);
    }
  }
  return (
    <section>
      <h3>{technique.toUpperCase()} · last processed result</h3>
      <div className="actions">
        <Select
          label="Product"
          options={data.names}
          value={data.name}
          set={(v) => {
            choose(v);
            setStack('');
            select(0);
            setLog(technique === 'xrr' && ['R', 'corrected', 'raw', 'nominal'].includes(v));
          }}
        />
        {data.selector && !frameName && (
          <label>
            {data.selector} index{' '}
            <input
              type="number"
              min={0}
              max={data.length - 1}
              value={index}
              onChange={(e) => {
                if (e.target.validity.valid) select(+e.target.value);
              }}
            />{' '}
            of {data.length} · {data.selector} = {data.selected}
            {loading && ' · loading…'}
          </label>
        )}
        {!heat && (
          <label>
            <input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} />
            Log y (positive values only)
          </label>
        )}
        <button onClick={save}>Download dataset (.npz)</button>
      </div>
      <small>
        {Object.entries(data.shape)
          .map(([k, n]) => `${k}: ${n}`)
          .join(' · ')}
        {data.sampled && ' · sampled preview; download for full resolution'}
      </small>
      {data.context && (
        <small>
          {Object.entries(data.context)
            .map(([k, v]) => `${k}: ${v}`)
            .join(' · ')}
        </small>
      )}
      {heat ? (
        <ProcessedMap
          key={frameName || data.name}
          {...data}
          title={data.label}
          valueLabel={`Mean ${data.label}`}
          frames={
            frameName && {
              count: data.length,
              merged: !!mergedName,
              loading,
              value: (stack || data.name) === mergedName ? -1 : index,
              displayed: data.stack ? -1 : displayed.index,
              set: (i) => {
                setStack(i < 0 ? mergedName : frameName);
                select(Math.max(0, i));
              },
            }
          }
          source={{
            technique,
            uids,
            name: data.name,
            index: displayed.index,
            version: data.version,
          }}
        />
      ) : (
        <Plot
          traces={[
            {
              type: 'scatter',
              mode: 'lines+markers',
              x: data.x,
              y: data.y.map((value) => (typeof value === 'boolean' ? Number(value) : value)),
              name: data.label,
              marker: { size: 4 },
            },
          ]}
          layout={{
            xaxis: { title: { text: data.xlabel } },
            yaxis: {
              title: { text: data.ylabel || data.label },
              type: !heat && log ? 'log' : 'linear',
            },
            margin: { l: 85, r: 35, t: 30, b: 65 },
          }}
        />
      )}
      <Tree name="Processed scans and overrides" value={{ uids, settings: data.settings }} />
    </section>
  );
}
