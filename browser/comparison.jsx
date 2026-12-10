import React, { useState } from 'react';
import { ErrorText, Plot, Select, useData } from './ui';

function sample(x, y, q) {
  if (!Number.isFinite(q) || !x.length || q < x[0] || q > x.at(-1)) return null;
  let lo = 0,
    hi = x.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (x[mid] < q) lo = mid + 1;
    else hi = mid;
  }
  if (x[lo] === q) return y[lo];
  if (!lo || !Number.isFinite(y[lo - 1]) || !Number.isFinite(y[lo])) return null;
  return y[lo - 1] + ((y[lo] - y[lo - 1]) * (q - x[lo - 1])) / (x[lo] - x[lo - 1]);
}

export default function CompareIQ({ uids, rev }) {
  const [mode, setMode] = useState(uids.length > 1 ? 'Selected scans' : 'Frames'),
    [offset, setOffset] = useState(0);
  const [axis, setAxis] = useState('Index'),
    [ref, setRef] = useState(''),
    [probe, setProbe] = useState('');
  const [logX, setLogX] = useState(true),
    [logY, setLogY] = useState(true),
    [norm, setNorm] = useState(false),
    [spacing, setSpacing] = useState(0),
    [style, setStyle] = useState('lines'),
    [cursor, setCursor] = useState('Probe');
  const frames = useData(mode === 'Frames' ? 'frame-curves' : null, { uid: uids[0], offset }, rev);
  const merged = useData(
    mode === 'Selected scans' ? 'overlay' : null,
    { uids, summary_axes: true },
    rev,
  );
  const curves =
    mode === 'Frames'
      ? (frames.result?.intensities || []).map((y, i) => ({
          x: frames.result.q,
          y,
          label: `Frame ${offset + i}`,
          index: offset + i,
        }))
      : Object.entries(merged.result || {}).map(([label, v], i) => ({ ...v, label, index: i }));
  const axes =
    mode === 'Frames'
      ? frames.result?.axes || {}
      : Object.fromEntries(
          [...new Set(curves.flatMap((c) => Object.keys(c.axes || {})))].map((k) => [
            k,
            curves.map((c) => c.axes?.[k] ?? null),
          ]),
        );
  const q = curves[0]?.x || [],
    a = ref === '' ? q[Math.floor(q.length / 4)] : Number(ref),
    b = probe === '' ? q[Math.floor((3 * q.length) / 4)] : Number(probe);
  const values = curves.map(
    (c, i) => axes[axis]?.[i] ?? (axis === 'Index' || !(axis in axes) ? c.index : null),
  );
  const finiteValues = values.filter(Number.isFinite),
    low = Math.min(...finiteValues),
    high = Math.max(...finiteValues);
  const reference = [],
    probes = [];
  let min = Infinity,
    max = -Infinity;
  const traces = curves.map((c, i) => {
    const r = sample(c.x, c.y, a),
      p = sample(c.x, c.y, b);
    function normalize(v) {
      if (!Number.isFinite(v)) return null;
      if (!norm) return v;
      if (!Number.isFinite(r) || (logY && r <= 0)) return null;
      return logY ? v / r : v - r;
    }
    reference.push(r);
    probes.push(normalize(p));
    const y = c.y.map((v) => {
      const n = normalize(v);
      if (n !== null) {
        min = Math.min(min, n);
        max = Math.max(max, n);
      }
      return n;
    });
    const t = (values[i] - low) / (high - low || 1);
    return {
      x: c.x,
      y,
      name: `${c.label}${axis in axes ? ' · ' + axis + '=' + values[i] : ''}`,
      mode: style,
      line: { color: values[i] == null ? 'gray' : `hsl(${240 * (1 - t)},70%,42%)` },
    };
  });
  traces.forEach((c, i) => {
    c.y = c.y.map((v) =>
      v == null ? null : logY ? v * 10 ** (spacing * i) : v + spacing * i * (max - min),
    );
  });
  return (
    <section>
      <h3>Compare I(q)</h3>
      <Select label="Compare" options={['Frames', 'Selected scans']} value={mode} set={setMode} />
      {mode === 'Frames' && (
        <>
          <button disabled={!offset} onClick={() => setOffset(offset - 32)}>
            Previous curves
          </button>
          <button
            disabled={offset + 32 >= (frames.result?.total || 0)}
            onClick={() => setOffset(offset + 32)}
          >
            Next curves
          </button>
        </>
      )}
      <Select
        label="Summary / color axis"
        options={['Index', ...Object.keys(axes)]}
        value={axis in axes ? axis : 'Index'}
        set={setAxis}
      />
      <Select
        label="Style"
        options={['lines', 'markers', 'lines+markers']}
        value={style}
        set={setStyle}
      />
      <Select
        label="Set q on plot"
        options={['Reference', 'Probe']}
        value={cursor}
        set={setCursor}
      />
      <label>
        Reference q{' '}
        <input
          type="number"
          step="any"
          value={ref}
          placeholder={String(a ?? '')}
          onChange={(e) => setRef(e.target.value)}
        />
      </label>
      <label>
        Probe q{' '}
        <input
          type="number"
          step="any"
          value={probe}
          placeholder={String(b ?? '')}
          onChange={(e) => setProbe(e.target.value)}
        />
      </label>
      {[
        [norm, setNorm, 'Normalize at reference'],
        [logX, setLogX, 'Log q'],
        [logY, setLogY, 'Log intensity'],
      ].map(([v, set, label]) => (
        <label key={label}>
          <input type="checkbox" checked={v} onChange={(e) => set(e.target.checked)} />
          {label}
        </label>
      ))}
      <label>
        Waterfall spacing{' '}
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={spacing}
          onChange={(e) => setSpacing(+e.target.value)}
        />
      </label>
      <ErrorText value={frames.error || merged.error} />
      {!!curves.length && (
        <>
          <Plot
            traces={traces}
            onClick={(p) => (cursor === 'Probe' ? setProbe : setRef)(String(p.x))}
            onShapeEdit={(e) => {
              [setRef, setProbe].forEach((set, i) => {
                const x = e[`shapes[${i}].x0`];
                if (Number.isFinite(x)) set(String(x));
              });
            }}
            layout={{
              xaxis: { type: logX ? 'log' : 'linear', title: { text: 'q (nm⁻¹)' } },
              yaxis: { type: logY ? 'log' : 'linear' },
              shapes: [a, b].map((x, i) => ({
                type: 'line',
                editable: true,
                x0: x,
                x1: x,
                y0: 0,
                y1: 1,
                yref: 'paper',
                line: { dash: i ? 'solid' : 'dot', color: i ? '#769e2d' : '#105c78' },
              })),
            }}
          />
          <Plot
            traces={[
              { x: values, y: reference, name: 'Raw reference', mode: 'markers', yaxis: 'y2' },
              { x: values, y: probes, name: norm ? 'Normalized probe' : 'Probe', mode: 'markers' },
            ]}
            layout={{
              xaxis: { title: { text: axis } },
              yaxis2: { overlaying: 'y', side: 'right' },
              title: { text: 'Cursor intensities before waterfall offsets' },
            }}
          />
        </>
      )}
    </section>
  );
}
