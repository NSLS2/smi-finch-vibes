import React, { useEffect, useState } from 'react';
import { request, useData } from '../ui';

const steps = ['Measure', 'Choose changes', 'Configure', 'Compose', 'Review'];
const initialGeometry = {
  q: 'both',
  energy_ev: 13500,
  saxs_distance_m: 5,
  waxs_start_deg: 0,
  waxs_end_deg: 20,
  waxs_tiled: false,
};
const colors = { pil2M: '#105c78', pil900KW: '#a94f12' };
const tileColors = ['#a94f12', '#b17d1a', '#338075', '#ae4444', '#87623b'];
const overlapColor = '#743ca2';

function sharedRadialRange(saxs, waxs) {
  if (!saxs || !waxs) return null;
  const low = Math.max(saxs.q_low, waxs.q_low),
    high = Math.min(saxs.q_high, waxs.q_high);
  if (high <= low) return null;
  // At the same energy q is proportional to sin(scattering angle / 2).
  const scale = Math.sin((saxs.angular.high_deg * Math.PI) / 360) / saxs.q_high;
  const angle = (q) => (360 / Math.PI) * Math.asin(q * scale);
  return { low, high, inner: angle(low), outer: angle(high) };
}

// Constant |q| contour in the original model's horizontal/vertical angle map:
// tan(radial angle)^2 = tan(horizontal)^2 + tan(vertical)^2.
function radialContour(angle) {
  const radians = Math.PI / 180,
    radius = Math.tan(angle * radians);
  const points = Array.from({ length: 96 }, (_, i) => {
    const phi = (2 * Math.PI * i) / 96;
    return [
      Math.atan(radius * Math.cos(phi)) / radians,
      Math.atan(radius * Math.sin(phi)) / radians,
    ];
  });
  return 'M' + points.join(' L') + ' Z';
}

function waxsCenters(settings, halfWidth) {
  const { waxs_start_deg: start, waxs_end_deg: end } = settings;
  if (!settings.waxs_tiled || start === end) return [start];
  const span = end - start;
  const step = Math.sign(span) * 2 * halfWidth;
  const points = [start];
  for (let i = 1; i * Math.abs(step) < Math.abs(span) - 1e-6; i++) {
    points.push(Number((start + i * step).toFixed(6)));
  }
  return [...points, end];
}

// Keep a complete geometry snapshot mounted, including the inputs used for
// its plots. Removing the table during a request clamps the document scroll.
function useCoverage(settings) {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    const timer = setTimeout(async () => {
      try {
        const result = await request('planner-coverage', settings, controller.signal);
        if (!controller.signal.aborted) setSnapshot({ settings, result });
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message);
      }
    }, 140);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [settings]);
  return { snapshot, error };
}

function BeamlineSketch({ query, centers, halfWidth, overlap }) {
  // The legacy top view compresses downstream distance, but not transverse offset.
  const x = (meters) => 22 + 205 * Math.log10(1 + meters / 0.15);
  const y = (meters) => 63 + 225 * meters;
  const distance = query.saxs_distance_m,
    saxs = x(distance),
    saxsHalf = 0.2537 / 2;
  const cone = Array.from({ length: 32 }, (_, i) => i / 31);
  function wedge(lo, hi) {
    const angles = cone.map((t) => ((lo + t * (hi - lo)) * Math.PI) / 180);
    const edge = (angle, radius) => [x(radius * Math.cos(angle)), y(radius * Math.sin(angle))];
    return [
      ...angles.map((a) => edge(a, 0.313)),
      ...angles.reverse().map((a) => edge(a, 0.233)),
    ].join(' ');
  }
  return (
    <svg
      className="angle-map"
      viewBox="0 0 420 150"
      role="img"
      aria-label="Top view of planned detector positions"
    >
      <line x1={x(0)} y1={y(0)} x2={x(9.5)} y2={y(0)} stroke="currentColor" strokeDasharray="4 2" />
      <circle cx={x(0)} cy={y(0)} r="3" />
      <text x="5" y="82">
        Sample
      </text>
      {query.q !== 'waxs' && (
        <g>
          <polygon
            points={[
              ...cone.map((t) => [x(t * distance), y(t * saxsHalf)]),
              ...cone
                .slice()
                .reverse()
                .map((t) => [x(t * distance), y(-t * saxsHalf)]),
            ].join(' ')}
            fill={colors.pil2M}
            fillOpacity=".18"
          />
          <line
            x1={saxs}
            x2={saxs}
            y1={y(-saxsHalf)}
            y2={y(saxsHalf)}
            stroke={colors.pil2M}
            strokeWidth="4"
          />
          <text x={saxs - 36} y="110">
            SAXS {query.saxs_distance_m} m
          </text>
        </g>
      )}
      {query.q !== 'saxs' &&
        centers.map((c, i) => (
          <g key={c}>
            <polygon
              points={wedge(c - halfWidth, c + halfWidth)}
              fill={tileColors[i % tileColors.length]}
              fillOpacity=".65"
              stroke={colors.pil900KW}
            >
              <title>WAXS at {c}°</title>
            </polygon>
            {overlap &&
              [
                [-overlap.outer, -overlap.inner],
                [overlap.inner, overlap.outer],
              ].map(([lo, hi]) => {
                const left = Math.max(lo, c - halfWidth),
                  right = Math.min(hi, c + halfWidth);
                return (
                  right > left && (
                    <polygon key={lo} points={wedge(left, right)} fill={overlapColor} />
                  )
                );
              })}
          </g>
        ))}
      <text x="8" y="14">
        Top view · downstream distance compressed
      </text>
    </svg>
  );
}

function Coverage({ settings, set, snapshot, error }) {
  const query = snapshot?.settings,
    result = snapshot?.result;
  const rows = result?.rows || [];
  const saxs = rows.find((r) => r.detector === 'pil2M' && r.axis === 'radial');
  const waxsRow = rows.find((r) => r.detector === 'pil900KW' && r.axis === 'radial');
  const overlap = sharedRadialRange(saxs, waxsRow);
  const band = overlap && radialContour(overlap.outer) + radialContour(overlap.inner);
  function slider(key, label, min, max, step, disabled) {
    return (
      <label>
        {label}: {settings[key]}
        <input
          type="range"
          {...{ min, max, step, disabled }}
          value={settings[key]}
          onChange={(e) => set(key, Number(e.target.value))}
        />
      </label>
    );
  }
  const centers = result ? waxsCenters(query, result.waxs_half_width) : [];
  return (
    <fieldset className="coverage">
      <legend>q-range visualizer</legend>
      <small>Approximate planning geometry · 2 mm beamstop. Sliders do not set hardware.</small>
      <div className="planner-fields">
        {slider('energy_ev', 'Energy (eV)', 2000, 25000, 50)}
        {slider('saxs_distance_m', 'SAXS distance (m)', 1.6, 9.3, 0.05, settings.q === 'waxs')}
        {slider('waxs_start_deg', 'WAXS first center (°)', -20, 70, 1, settings.q === 'saxs')}
        {slider(
          'waxs_end_deg',
          'WAXS last center (°)',
          -20,
          70,
          1,
          !settings.waxs_tiled || settings.q === 'saxs',
        )}
        <label>
          <input
            type="checkbox"
            checked={settings.waxs_tiled}
            disabled={settings.q === 'saxs'}
            onChange={(e) => set('waxs_tiled', e.target.checked)}
          />
          Multiple WAXS positions
        </label>
      </div>
      <small role="status">
        {error
          ? `Coverage unavailable: ${error}${snapshot ? ' · showing previous geometry' : ''}`
          : query !== settings
            ? 'Updating coverage…'
            : 'Coverage up to date'}
      </small>
      {result && (
        <>
          <div className="planner-fields">
            <svg
              className="angle-map"
              viewBox="0 0 420 170"
              role="img"
              aria-label="Angular acceptance: horizontal and vertical scattering angles in degrees"
            >
              <line x1="12" y1="122" x2="406" y2="122" stroke="currentColor" />
              <line x1="120" y1="12" x2="120" y2="150" stroke="currentColor" />
              {saxs && (
                <path
                  d={radialContour(saxs.angular.high_deg)}
                  transform="translate(120 122) scale(3.4 -2)"
                  vectorEffect="non-scaling-stroke"
                  fill="none"
                  stroke={colors.pil2M}
                  strokeDasharray="3 2"
                >
                  <title>SAXS radial maximum</title>
                </path>
              )}
              {rows
                .filter((r) => r.axis === 'qx')
                .map((x) => {
                  const y = rows.find((r) => r.detector === x.detector && r.axis === 'qy').angular;
                  const spans =
                    x.detector === 'pil2M'
                      ? [[x.angular.low_deg, x.angular.high_deg]]
                      : centers.map((c) => [
                          c - result.waxs_half_width,
                          c + result.waxs_half_width,
                        ]);
                  return spans.map(([lo, hi], i) => {
                    const waxs = x.detector === 'pil900KW';
                    return (
                      <g
                        key={x.detector + i}
                        transform={`translate(${120 + 3.4 * lo} ${122 - 2 * y.high_deg})`}
                      >
                        <title>{waxs ? `WAXS at ${centers[i]}°` : x.label}</title>
                        {waxs && centers[i] >= 14 && centers[i] < 18 && (
                          <rect
                            x={-3.5 * 3.4}
                            width={3.5 * 3.4}
                            height={2 * (y.high_deg - y.low_deg)}
                            fill="#655950"
                            fillOpacity=".3"
                          >
                            <title>Approximate WAXS shadow</title>
                          </rect>
                        )}
                        <svg
                          width={3.4 * (hi - lo)}
                          height={2 * (y.high_deg - y.low_deg)}
                          viewBox="0 0 619 1475"
                          preserveAspectRatio="none"
                        >
                          <rect
                            width="619"
                            height="1475"
                            fill={waxs ? tileColors[i % tileColors.length] : colors.pil2M}
                            fillOpacity=".45"
                            stroke={colors[x.detector]}
                            vectorEffect="non-scaling-stroke"
                          />
                          {waxs && overlap && lo < overlap.outer && hi > -overlap.outer && (
                            <svg
                              width="619"
                              height="1475"
                              viewBox={`${lo} ${-y.high_deg} ${hi - lo} ${y.high_deg - y.low_deg}`}
                              preserveAspectRatio="none"
                            >
                              <path d={band} fillRule="evenodd" fill={overlapColor}>
                                <title>Shared radial q range</title>
                              </path>
                            </svg>
                          )}
                          {waxs && (
                            <g fill="#263238" opacity=".5">
                              <rect x="193" width="18" height="1475" />
                              <rect x="405" width="19" height="1475" />
                              <rect y={1475 - 988} width="619" height="8" />
                              <rect y={1475 - 494} width="619" height="8" />
                            </g>
                          )}
                        </svg>
                      </g>
                    );
                  });
                })}
              <text x="120" y="140">
                0°
              </text>
              <text x="318" y="141">
                60° horizontal
              </text>
              <text x="124" y="26">
                50° vertical
              </text>
            </svg>
            <BeamlineSketch
              query={query}
              centers={centers}
              halfWidth={result.waxs_half_width}
              overlap={overlap}
            />
          </div>
          {query.q !== 'saxs' && centers.some((c) => c >= 10 && c <= 14) && (
            <p role="alert">
              WAXS centers from 10° through 14° cannot be queued. Choose a different center.
            </p>
          )}
          <small>
            Blue: SAXS (dashed: radial maximum) · Colored tiles: WAXS · Dark bands: module gaps or
            shadow. Overall ranges are envelopes, not continuous pixel coverage.
            {query.q !== 'saxs' &&
              ` WAXS centers (°): ${centers.map((c) => Number(c.toFixed(3))).join(', ')}.`}
          </small>
          {saxs && waxsRow && (
            <p className="radial-overlap">
              <b>Shared radial |q|:</b>{' '}
              {overlap
                ? `${overlap.low.toPrecision(3)} – ${overlap.high.toPrecision(3)} Å⁻¹`
                : 'None at these settings.'}{' '}
              Purple marks WAXS angles with |q| also reachable by SAXS, including its corners. The
              azimuths can differ.
            </p>
          )}
          <table>
            <thead>
              <tr>
                <th>Detector</th>
                <th>Axis</th>
                <th>q (Å⁻¹)</th>
                <th>d (nm)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.detector + r.axis}>
                  <td>{r.detector}</td>
                  <td>{r.axis}</td>
                  <td>
                    {r.q_low.toPrecision(3)} – {r.q_high.toPrecision(3)}
                  </td>
                  <td>{r.d_nm.map((n) => (n == null ? '∞' : n.toPrecision(3))).join(' – ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </fieldset>
  );
}

const pointList = (text) =>
  String(text)
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);

function EnergyRegions({ grid, edit }) {
  const bounds = pointList(grid.boundaries),
    steps = pointList(grid.steps);
  const valid =
    bounds.length === steps.length + 1 &&
    steps.length > 0 &&
    steps.every((n, i) => n > 0 && bounds[i + 1] > bounds[i]) &&
    bounds.every(Number.isFinite);
  function changeBoundary(i, value) {
    edit('grid', { ...grid, boundaries: bounds.map((b, j) => (i === j ? value : b)) });
  }
  return (
    <div>
      <label>
        Energy region boundaries (eV)
        <input
          value={grid.boundaries}
          onChange={(e) => edit('grid', { ...grid, boundaries: e.target.value })}
        />
      </label>
      <label>
        Step per region (eV)
        <input
          value={grid.steps}
          onChange={(e) => edit('grid', { ...grid, steps: e.target.value })}
        />
      </label>
      {valid && (
        <>
          {steps.map((s, i) => (
            <div className="planner-layer" key={i}>
              <b>Region {i + 1}:</b> {bounds[i]} to {bounds[i + 1]} eV · {s} eV spacing
              <button
                onClick={() => {
                  const mid = (bounds[i] + bounds[i + 1]) / 2;
                  edit('grid', {
                    boundaries: bounds.toSpliced(i + 1, 0, mid),
                    steps: steps.toSpliced(i, 0, s),
                  });
                }}
              >
                Split region
              </button>
              {i > 0 && (
                <>
                  <label>
                    Boundary {i + 1} (eV)
                    <input
                      type="range"
                      min={bounds[i - 1] + 0.001}
                      max={bounds[i + 1] - 0.001}
                      step=".001"
                      value={bounds[i]}
                      onChange={(e) => changeBoundary(i, +e.target.value)}
                    />
                  </label>
                  <button
                    onClick={() =>
                      edit('grid', {
                        boundaries: bounds.filter((_, j) => j !== i),
                        steps: steps.filter((_, j) => j !== i),
                      })
                    }
                  >
                    Merge with previous
                  </button>
                </>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function AxisFields({ axis, meta, edit, bind }) {
  const p = axis.params;
  return (
    <fieldset>
      <legend>{meta.label}</legend>
      {axis.type === 'energy' && <EnergyRegions grid={p.grid} edit={edit} />}
      {meta.fields.map((f) => (
        <label key={f.key}>
          {f.label}
          {f.kind === 'bool' ? (
            <input
              type="checkbox"
              checked={p[f.key]}
              onChange={(e) => edit(f.key, e.target.checked)}
            />
          ) : (
            <input
              value={p[f.key]}
              type={['int', 'float'].includes(f.kind) ? 'number' : 'text'}
              step={f.kind === 'int' ? '1' : 'any'}
              onChange={(e) => edit(f.key, e.target.value)}
            />
          )}
        </label>
      ))}
      {['energy', 'temperature'].includes(axis.type) && (
        <label>
          Return through points in reverse order
          <input
            type="checkbox"
            checked={!!p.updown}
            onChange={(e) => edit('updown', e.target.checked)}
          />
        </label>
      )}
      {['potential', 'rh'].includes(axis.type) && (
        <label>
          Worker setter name
          <input value={axis.binding || ''} onChange={(e) => bind(e.target.value)} />
        </label>
      )}
    </fieldset>
  );
}

function wireAxes(axes, catalog) {
  return axes.map((axis) => {
    const params = { ...axis.params };
    for (const f of catalog[axis.type].fields) {
      if (f.kind === 'floatlist') params[f.key] = pointList(params[f.key]);
      if (['float', 'int'].includes(f.kind))
        params[f.key] = params[f.key] === '' ? null : Number(params[f.key]);
    }
    if (params.grid)
      params.grid = {
        boundaries: pointList(params.grid.boundaries),
        steps: pointList(params.grid.steps),
      };
    return { ...axis, params };
  });
}

export default function ScanBuilder({ sample, project, bookmark, queue, canQueue, busy }) {
  const [step, setStep] = useState(0),
    [geometry, setGeometry] = useState('transmission');
  const [settings, setSettings] = useState(initialGeometry),
    [axes, setAxes] = useState([]);
  const coverage = useCoverage(settings);
  const halfWidth = coverage.snapshot?.result.waxs_half_width;
  const [exposure, setExposure] = useState('1'),
    [name, setName] = useState('');
  const [heater, setHeater] = useState('linkam'),
    [align, setAlign] = useState(''),
    [angle, setAngle] = useState('0.1');
  const catalog = useData('planner-catalog', {});
  const meta = catalog.result?.axes;
  const draft = {
    name: sample.trim(),
    project,
    geometry,
    q: settings.q,
    exposure: Number(exposure),
    scan_name: name,
    heater,
    align: geometry === 'reflection' ? align : '',
    align_angle: Number(angle),
    axes: meta ? wireAxes(axes, meta) : [],
    md: bookmark ? { sample_id: bookmark.id, holder_id: bookmark.holder_id } : {},
  };
  const valid = sample.trim() && Number(exposure) > 0 && meta;
  const preview = useData(step >= 3 && valid ? 'planner-preview' : null, draft);
  function adjust(key, value) {
    const next = { ...settings, [key]: value };
    setSettings(next);
    setAxes((list) =>
      list.map((a) => {
        if (a.type === 'motor' && a.params.device === 'waxs.arc' && key.startsWith('waxs_'))
          return {
            ...a,
            params: {
              ...a.params,
              values: waxsCenters(next, halfWidth),
            },
          };
        if (a.type === 'energy' && key === 'energy_ev') {
          const grid = a.params.grid,
            bounds = pointList(grid.boundaries);
          if (bounds.length && bounds.every(Number.isFinite))
            return {
              ...a,
              params: {
                ...a.params,
                grid: {
                  ...grid,
                  boundaries: bounds.map((b) => +(b + value - settings.energy_ev).toFixed(4)),
                },
              },
            };
        }
        return a;
      }),
    );
  }
  function add(kind) {
    const params = structuredClone(meta[kind].defaults);
    if (kind === 'motor') params.values = waxsCenters(settings, halfWidth);
    if (kind === 'energy') {
      const b = params.grid.boundaries,
        middle = (b[0] + b.at(-1)) / 2;
      params.grid.boundaries = b.map((v) => v + settings.energy_ev - middle);
    }
    setAxes([...axes, { type: kind, params }]);
  }
  function replace(i, axis) {
    setAxes(axes.map((a, j) => (i === j ? axis : a)));
  }
  function move(i, by) {
    const list = [...axes];
    [list[i], list[i + by]] = [list[i + by], list[i]];
    setAxes(list);
  }
  return (
    <section className="scan-builder">
      <h3>Interactive scan builder</h3>
      <nav aria-label="Scan builder steps">
        {steps.map((s, i) => (
          <button key={s} aria-current={i === step ? 'step' : undefined} onClick={() => setStep(i)}>
            {i + 1}. {s}
          </button>
        ))}
      </nav>
      {catalog.error && <p role="alert">{catalog.error}</p>}
      {step === 0 && (
        <>
          <fieldset>
            <legend>What to measure</legend>
            <label>
              Geometry
              <select value={geometry} onChange={(e) => setGeometry(e.target.value)}>
                <option value="transmission">Transmission</option>
                <option value="reflection">Grazing incidence</option>
              </select>
            </label>
            <label>
              Detector coverage
              <select value={settings.q} onChange={(e) => adjust('q', e.target.value)}>
                <option value="both">SAXS + WAXS</option>
                <option value="saxs">SAXS only</option>
                <option value="waxs">WAXS only</option>
              </select>
            </label>
            <label>
              Exposure (s)
              <input
                type="number"
                step="any"
                value={exposure}
                onChange={(e) => setExposure(e.target.value)}
              />
            </label>
            {geometry === 'reflection' && (
              <>
                <label>
                  Pre-run alignment
                  <select value={align} onChange={(e) => setAlign(e.target.value)}>
                    <option value="">None</option>
                    {catalog.result?.alignments.map((a) => (
                      <option key={a}>{a}</option>
                    ))}
                  </select>
                </label>
                {align && (
                  <label>
                    Alignment angle (°)
                    <input
                      type="number"
                      step="any"
                      value={angle}
                      onChange={(e) => setAngle(e.target.value)}
                    />
                  </label>
                )}
              </>
            )}
          </fieldset>
          <Coverage settings={settings} set={adjust} {...coverage} />
          <small>
            Energy and WAXS center changes update their sweep axes if present. SAXS distance is a
            planning input only.
          </small>
        </>
      )}
      {step === 1 && (
        <>
          <p>Choose what changes around the measurement. No axes means one point.</p>
          <div className="planner-cards">
            {Object.entries(meta || {}).map(([k, v]) => (
              <button
                key={k}
                disabled={k === 'motor' && !halfWidth}
                aria-pressed={axes.some((a) => a.type === k)}
                onClick={() =>
                  axes.some((a) => a.type === k)
                    ? setAxes(axes.filter((a) => a.type !== k))
                    : add(k)
                }
              >
                <b>{v.label}</b>
                <small>{v.description}</small>
              </button>
            ))}
          </div>
        </>
      )}
      {step === 2 && (
        <>
          {!axes.length && <p>Single-point acquisition. Choose changes to configure a sweep.</p>}
          {axes.map((a, i) => (
            <AxisFields
              key={a.type}
              axis={a}
              meta={meta[a.type]}
              edit={(k, v) => replace(i, { ...a, params: { ...a.params, [k]: v } })}
              bind={(v) => replace(i, { ...a, binding: v })}
            />
          ))}
          {axes.some((a) => a.type === 'temperature') && (
            <label>
              Heater
              <select value={heater} onChange={(e) => setHeater(e.target.value)}>
                <option>linkam</option>
                <option>lakeshore</option>
              </select>
            </label>
          )}
        </>
      )}
      {step === 3 && (
        <>
          <h4>Scan nesting · outermost first</h4>
          <label>
            Scan name (optional)
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {axes.map((a, i) => (
            <div className="planner-layer" style={{ marginInlineStart: `${i}em` }} key={a.type}>
              <b>
                {i + 1}. {meta[a.type].label}
              </b>{' '}
              <button disabled={!i} onClick={() => move(i, -1)}>
                Move out
              </button>{' '}
              <button disabled={i === axes.length - 1} onClick={() => move(i, 1)}>
                Move in
              </button>
            </div>
          ))}
          <p>
            Measure {sample || '(enter a sample name)'} · {exposure} s
          </p>
        </>
      )}
      {step >= 3 && (
        <>
          {!valid && <p>Enter a sample name and a positive exposure to preview.</p>}
          {preview.error && <p role="alert">{preview.error}</p>}
          {preview.result && (
            <>
              <p>
                {preview.result.events} acquisition points ·{' '}
                {Number((preview.result.events * Number(exposure)).toPrecision(5))} s exposure time
                (excludes moves and settling)
              </p>
              {preview.result.warnings.map((w) => (
                <small key={w}>{w}</small>
              ))}
            </>
          )}
        </>
      )}
      {step === 4 && (
        <>
          <h4>Queue item preview</h4>
          <pre>{preview.result && JSON.stringify(preview.result.item, null, 2)}</pre>
          <button
            disabled={!preview.result || !valid || busy || !canQueue}
            onClick={() => queue(preview.result.item)}
          >
            Add acquisition to queue
          </button>
        </>
      )}
      <div className="actions">
        <button disabled={!step} onClick={() => setStep(step - 1)}>
          Back
        </button>
        <button disabled={step === steps.length - 1} onClick={() => setStep(step + 1)}>
          Next
        </button>
      </div>
    </section>
  );
}
