import React, { useState } from 'react';
import { ErrorText, Plot, request, Select, useData } from './ui';

export default function PeakMaps({ uid, ds, rev }) {
  const { result, error } = useData('analysis-axes', { uid }, rev);
  const [metric, setMetric] = useState('area'),
    [horizontal, setX] = useState('frame'),
    [vertical, setY] = useState('');
  const [mix, setMix] = useState(null),
    [failure, fail] = useState('');
  const [layers, setLayers] = useState(() =>
    ['#ff0000', '#00ff00', '#0000ff'].map((color) => ({ color, gain: 1, log: false })),
  );
  function edit(i, values) {
    setLayers(layers.map((v, j) => (i === j ? { ...v, ...values } : v)));
    setMix(null);
  }
  const [low, setLow] = useState(2),
    [high, setHigh] = useState(99),
    [normalize, setNorm] = useState(false);
  const columns = result?.columns || {},
    keys = Object.keys(columns).filter((k) => columns[k].some((v) => typeof v === 'number'));
  const x = columns[horizontal] || ds.coords.frame.data,
    y = columns[vertical];
  const channels = Object.fromEntries(
    ds.coords.peak.data.map((name, i) => ['Peak: ' + name, ds.data_vars[metric].data[i]]),
  );
  for (const k of keys) channels[k] = columns[k];
  const names = Object.keys(channels);
  const [palette, setPalette] = useState('Viridis'),
    [logColor, setLogColor] = useState(false),
    [equal, setEqual] = useState(false);
  const ids = layers.map((layer, i) => layer.source ?? (i === 0 ? names[0] : ''));
  const traces = ids.filter(Boolean).map((k) =>
    y
      ? {
          type: 'scatter',
          mode: 'markers',
          x,
          y,
          name: k,
          marker: {
            color: logColor ? channels[k]?.map((v) => (v > 0 ? Math.log10(v) : null)) : channels[k],
            colorscale: palette,
            showscale: true,
          },
        }
      : { type: 'scatter', mode: 'lines+markers', x, y: channels[k], name: k },
  );
  async function compose() {
    try {
      const channelsToMix = ids
        .map((k, i) => ({
          id: k + ':' + i,
          label: k,
          values: channels[k],
          color: [1, 3, 5].map((j) => parseInt(layers[i].color.slice(j, j + 2), 16) / 255),
          gain: layers[i].gain,
          log: layers[i].log,
        }))
        .filter((c) => c.values);
      setMix(await request('composite', { x, y, channels: channelsToMix, low, high, normalize }));
      fail('');
    } catch (e) {
      fail(e.message);
    }
  }
  return (
    <section>
      <h3>Peak maps</h3>
      <Select
        label="Peak map palette"
        options={['Viridis', 'Turbo', 'Hot']}
        value={palette}
        set={setPalette}
      />
      <label>
        <input type="checkbox" checked={logColor} onChange={(e) => setLogColor(e.target.checked)} />
        Log map color
      </label>
      <label>
        <input type="checkbox" checked={equal} onChange={(e) => setEqual(e.target.checked)} />
        Equal spatial aspect
      </label>
      <ErrorText value={error || failure} />
      <Select
        label="Metric"
        value={metric}
        options={['area', 'amplitude', 'center', 'fwhm']}
        set={(v) => {
          setMetric(v);
          setMix(null);
        }}
      />
      <Select
        label="X axis"
        value={horizontal}
        options={keys}
        set={(v) => {
          setX(v);
          setMix(null);
        }}
      />
      <Select
        label="Y axis (optional)"
        value={vertical}
        options={['', ...keys]}
        set={(v) => {
          setY(v);
          setMix(null);
        }}
      />
      {layers.map((layer, i) => (
        <fieldset key={i}>
          <Select
            label={`Channel ${i + 1}`}
            value={ids[i]}
            options={['', ...names]}
            set={(source) => edit(i, { source })}
          />
          <input
            type="color"
            aria-label={`Channel ${i + 1} color`}
            value={layer.color}
            onChange={(e) => edit(i, { color: e.target.value })}
          />
          <label>
            Gain{' '}
            <input
              type="number"
              step="0.1"
              min="0"
              value={layer.gain}
              onChange={(e) => edit(i, { gain: +e.target.value })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={layer.log}
              onChange={(e) => edit(i, { log: e.target.checked })}
            />
            Log intensity
          </label>
          <button
            disabled={layers.length === 1}
            onClick={() => {
              setLayers(layers.filter((_, j) => i !== j));
              setMix(null);
            }}
          >
            Remove channel
          </button>
        </fieldset>
      ))}
      <button
        onClick={() => {
          setLayers([...layers, { source: '', gain: 1, color: '#00addc', log: false }]);
          setMix(null);
        }}
      >
        Add channel
      </button>
      <label>
        Low percentile{' '}
        <input
          type="number"
          value={low}
          onChange={(e) => {
            setLow(+e.target.value);
            setMix(null);
          }}
        />
      </label>
      <label>
        High percentile{' '}
        <input
          type="number"
          value={high}
          onChange={(e) => {
            setHigh(+e.target.value);
            setMix(null);
          }}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={normalize}
          onChange={(e) => {
            setNorm(e.target.checked);
            setMix(null);
          }}
        />
        Auto-normalize brightness
      </label>
      <button onClick={compose} disabled={!ids.some(Boolean)}>
        Compose RGB
      </button>
      {mix?.gridded ? (
        <Plot
          traces={[
            {
              type: 'image',
              z: mix.rgb,
              x0: mix.x[0],
              dx: mix.x[1] - mix.x[0],
              y0: mix.y[0],
              dy: mix.y[1] - mix.y[0],
            },
          ]}
          layout={{
            xaxis: { title: { text: horizontal } },
            yaxis: {
              title: { text: vertical },
              autorange: true,
              scaleanchor: equal ? 'x' : undefined,
            },
          }}
        />
      ) : (
        <>
          {mix && (
            <Plot
              traces={[
                {
                  x: mix.x,
                  y: mix.y,
                  mode: 'markers',
                  marker: { size: 9, color: mix.rgb[0].map((c) => `rgb(${c.join(',')})`) },
                },
              ]}
              layout={{
                xaxis: { title: { text: horizontal } },
                yaxis: { title: { text: vertical || 'Composite' } },
              }}
            />
          )}
          <Plot
            traces={traces}
            layout={{
              xaxis: { title: { text: horizontal } },
              yaxis: { scaleanchor: vertical && equal ? 'x' : undefined },
            }}
          />
        </>
      )}
    </section>
  );
}
