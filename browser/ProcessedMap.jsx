import React, { useEffect, useMemo, useRef, useState } from 'react';
import { download, ErrorText, Plot, Select, useData } from './ui';
import {
  ChevronLeft,
  ChevronRight,
  MousePointer2,
  Minus,
  MoveVertical,
  Slash,
  Maximize,
} from 'lucide-react';
import { palettes } from './contrast';

// Keep the slider mounted during a frame request. Label and sample the displayed
// frame until its replacement arrives; never mix different products or runs.
export function useFrameData(action, selection, frame, revision) {
  const key = JSON.stringify([action, selection, revision]);
  const [previous, remember] = useState(null);
  const frameKey = JSON.stringify(frame);
  const [target, seek] = useState({ key, frame });
  useEffect(() => {
    if (target.key === key && JSON.stringify(target.frame) === frameKey) return;
    const timer = setTimeout(() => seek({ key, frame }), 110);
    return () => clearTimeout(timer);
  }, [key, frameKey, target]);
  const requested = target.key === key ? target.frame : frame;
  const response = useData(action, { ...selection, ...requested }, revision);
  const result = response.result;
  useEffect(() => {
    if (result) remember({ key, result, requested });
  }, [key, result]);
  const held = !result && response.loading && previous?.key === key;
  return {
    ...response,
    result: held ? previous.result : result,
    displayed: held ? previous.requested : requested,
    loading: response.loading || JSON.stringify(frame) !== JSON.stringify(requested),
  };
}

export function FrameStrip({
  count,
  value,
  set,
  merged = true,
  loading,
  displayed,
  label = 'Frame',
}) {
  if (!count) return null;
  const min = merged ? -1 : 0;
  return (
    <div className="frame-strip">
      <strong>{label}</strong>
      {merged && (
        <button aria-pressed={value === -1} onClick={() => set(-1)}>
          Merged
        </button>
      )}
      <button aria-label="Previous frame" disabled={value <= min} onClick={() => set(value - 1)}>
        <ChevronLeft size={16} />
      </button>
      <input
        type="range"
        aria-label="Frame slider"
        min={min}
        max={count - 1}
        value={value}
        onChange={(e) => set(+e.target.value)}
      />
      <button aria-label="Next frame" disabled={value >= count - 1} onClick={() => set(value + 1)}>
        <ChevronRight size={16} />
      </button>
      <input
        type="number"
        aria-label="Frame index"
        min="0"
        max={count - 1}
        placeholder="All"
        value={value < 0 ? '' : value}
        onChange={(e) => {
          if (e.target.value !== '' && e.target.validity.valid) set(+e.target.value);
        }}
      />
      <span>/ {count - 1}</span>
      {loading && <small>Loading · showing {displayed < 0 ? 'merged' : displayed}</small>}
    </div>
  );
}

const tools = [
  ['Inspect', MousePointer2],
  ['Horizontal', Minus],
  ['Vertical', MoveVertical],
  ['Straight line', Slash],
];
const short = (v) => Number(v.toPrecision(5));

function ProfilePlot({ result, axis, label, description }) {
  const [log, setLog] = useState(false);
  const [pins, setPins] = useState([]);
  if (!result)
    return (
      <div className="profile-plot" role="status">
        Updating profile…
      </div>
    );
  const series = { x: result.x, y: result.y, customdata: result.coordinates, name: description };
  function csv() {
    const rows = result.coordinates.map(([x, y], i) => [result.x[i], x, y, result.y[i]].join(','));
    download(
      new Blob([['position,x,y,mean', ...rows].join('\n')], { type: 'text/csv' }),
      'line-cut.csv',
    );
  }
  return (
    <div className="profile-plot">
      <div className="actions">
        <strong>Intensity profile</strong>
        <span>{description}</span>
        <label>
          <input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} />
          Log intensity
        </label>
        <button disabled={pins.length >= 8} onClick={() => setPins([...pins, series])}>
          Pin curve
        </button>
        {pins.length > 0 && <button onClick={() => setPins([])}>Clear pins</button>}
        <button onClick={csv}>Save CSV</button>
      </div>
      <Plot
        traces={[...pins, series].map((s, i) => ({
          ...s,
          type: 'scatter',
          mode: s.x.length === 1 ? 'markers' : 'lines',
          line: i === pins.length ? { color: '#105c78', width: 2.5 } : { width: 1.5 },
          hovertemplate: 'x: %{customdata[0]}<br>y: %{customdata[1]}<br>Mean: %{y}<extra></extra>',
        }))}
        layout={{
          height: 285,
          showlegend: !!pins.length,
          legend: { orientation: 'h' },
          xaxis: { title: { text: axis } },
          yaxis: { type: log ? 'log' : 'linear', title: { text: label }, automargin: true },
        }}
      />
    </div>
  );
}

// In cut mode take ownership of the plot rectangle before Plotly starts zooming.
// Use the current (possibly zoomed) linear axes, including gaps in log color.
function mapPointer(event) {
  const plot = event.currentTarget.querySelector('.js-plotly-plot');
  const rect = plot?.querySelector('.nsewdrag')?.getBoundingClientRect();
  const layout = plot?._fullLayout;
  if (!rect || !layout) return null;
  const x = event.clientX - rect.left,
    y = event.clientY - rect.top;
  return {
    inside: x >= 0 && y >= 0 && x <= rect.width && y <= rect.height,
    x: layout.xaxis.p2d(Math.min(rect.width, Math.max(0, x))),
    y: layout.yaxis.p2d(Math.min(rect.height, Math.max(0, y))),
  };
}

export default function ProcessedMap({
  x,
  y,
  z,
  title,
  xlabel,
  ylabel,
  source,
  frames,
  onBand,
  rangeTool,
  valueLabel = 'Mean intensity',
  layout = {},
}) {
  const [palette, setPalette] = useState('Viridis');
  const [log, setLog] = useState(true);
  const [tool, setTool] = useState('Inspect');
  const [width, setWidth] = useState(1);
  const [line, setLine] = useState(null);
  const [band, setBand] = useState(false);
  const [drag, setDrag] = useState(null);
  const origin = useRef(null);
  const viewer = useRef(null);
  const horizontal = tool === 'Horizontal';
  const aligned = horizontal || tool === 'Vertical';
  const cross = horizontal ? y : x;
  const position = line && (horizontal ? (line[1] + line[3]) / 2 : (line[0] + line[2]) / 2);
  function place(v, mode = tool) {
    setBand(false);
    setLine(mode === 'Horizontal' ? [x[0], v, x.at(-1), v] : [v, y[0], v, y.at(-1)]);
  }
  function changeTool(mode) {
    setTool(mode);
    setDrag(null);
    setBand(false);
    if (mode === 'Horizontal') place(y[Math.floor(y.length / 2)], mode);
    else if (mode === 'Vertical') place(x[Math.floor(x.length / 2)], mode);
    else setLine(null);
  }
  const values = useMemo(
    () => (log ? z.map((row) => row.map((v) => (v > 0 ? Math.log10(v) : null))) : z),
    [log, z],
  );
  const profile = useData(line ? (source.version ? 'workflow-profile' : 'result-profile') : null, {
    ...source,
    line,
    width,
    tool,
    band,
  });
  function pointerDown(e) {
    if (tool === 'Inspect' || e.button !== 0) return;
    const p = mapPointer(e);
    if (!p?.inside || e.target.closest('.modebar')) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    origin.current = p;
  }
  function pointerMove(e) {
    if (!origin.current) return;
    const p = mapPointer(e),
      a = origin.current;
    if (p) setDrag([a.x, a.y, p.x, p.y]);
  }
  function pointerUp(e) {
    const a = origin.current;
    if (!a) return;
    const p = mapPointer(e);
    origin.current = null;
    setDrag(null);
    if (!p) return;
    if (aligned && (horizontal ? a.y === p.y : a.x === p.x)) return place(horizontal ? p.y : p.x);
    if (a.x === p.x && a.y === p.y) return;
    setBand(aligned);
    setLine([a.x, a.y, p.x, p.y]);
  }
  const shapes = [...(layout.shapes || [])];
  const active = drag || line;
  const bounds = profile.result?.bounds;
  if (active) {
    const [x0, y0, x1, y1] = active;
    const [lo, hi] = (!drag && bounds) || (horizontal ? [y0, y1] : [x0, x1]);
    shapes.push({
      type: aligned && lo !== hi ? 'rect' : 'line',
      ...(horizontal
        ? { xref: 'paper', x0: 0, x1: 1, y0: lo, y1: hi }
        : tool === 'Vertical'
          ? { yref: 'paper', y0: 0, y1: 1, x0: lo, x1: hi }
          : { x0, y0, x1, y1 }),
      fillcolor: 'rgba(255,85,56,.22)',
      line: { color: '#ff5538', width: 2 },
    });
  }
  const axis =
    tool === 'Horizontal' ? xlabel : tool === 'Vertical' ? ylabel : 'Distance (source bins)';
  return (
    <section className="processed-map" ref={viewer}>
      <div className="map-heading">
        <h3>{title}</h3>
        <button
          title="Toggle full screen"
          aria-label="Toggle full screen"
          onClick={() =>
            document.fullscreenElement
              ? document.exitFullscreen()
              : viewer.current.requestFullscreen()
          }
        >
          <Maximize size={16} />
        </button>
      </div>
      {frames && <FrameStrip {...frames} />}
      <div className="actions">
        <Select
          label="Color map"
          options={Object.keys(palettes)}
          value={palette}
          set={setPalette}
        />
        <label>
          <input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} /> Log
          color
        </label>
        <div role="group" aria-label="Line cuts" className="cut-tools">
          {tools.map(([name, Icon]) => (
            <button key={name} aria-pressed={tool === name} onClick={() => changeTool(name)}>
              <Icon size={15} />
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="actions cut-options">
        {tool === 'Inspect' && <small>Drag to zoom. Select a cut tool to plot intensity.</small>}
        {tool === 'Inspect' && rangeTool && <small>Draw a rectangle for {rangeTool}.</small>}
        {tool !== 'Inspect' && (
          <>
            {aligned && (
              <label>
                Position{' '}
                <input
                  type="range"
                  aria-label="Cut position"
                  min={Math.min(cross[0], cross.at(-1))}
                  max={Math.max(cross[0], cross.at(-1))}
                  step="any"
                  value={position ?? cross[0]}
                  onChange={(e) => place(+e.target.value)}
                />
              </label>
            )}
            <label>
              Width (bins){' '}
              <input
                type="number"
                min="1"
                max="100"
                value={band && bounds ? profile.result.bins : width}
                onChange={(e) => {
                  if (e.target.value && e.target.validity.valid) {
                    if (aligned && line) place(position);
                    setWidth(+e.target.value);
                  }
                }}
              />
            </label>
            <button disabled={!line} onClick={() => changeTool('Inspect')}>
              Clear line
            </button>
            <small>
              {aligned
                ? 'Click to move or drag to average a band.'
                : 'Drag across the map to draw a line.'}
            </small>
            {aligned && bounds && onBand && rangeTool !== 'Peak range' && (
              <button
                onClick={() =>
                  onBand(tool, { x0: bounds[0], x1: bounds[1], y0: bounds[0], y1: bounds[1] })
                }
              >
                Add to recipe
              </button>
            )}
          </>
        )}
      </div>
      <div className="map-panels" data-profile={!!line}>
        <div
          className={tool === 'Inspect' ? 'map-canvas' : 'map-canvas cutting'}
          onPointerDownCapture={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerUp}
          onPointerCancel={() => {
            origin.current = null;
            setDrag(null);
          }}
        >
          <Plot
            traces={[
              {
                type: 'heatmap',
                x,
                y,
                z: values,
                customdata: z,
                colorscale: palettes[palette],
                hovertemplate: 'x: %{x}<br>y: %{y}<br>Value: %{customdata}<extra></extra>',
                colorbar: { title: { text: log ? 'log₁₀' : 'Linear' } },
              },
            ]}
            layout={{
              ...layout,
              title: undefined,
              shapes,
              dragmode: tool === 'Inspect' ? 'zoom' : false,
              uirevision: `${xlabel}/${ylabel}`,
              xaxis: { title: { text: xlabel } },
              yaxis: { title: { text: ylabel } },
            }}
            onBox={tool === 'Inspect' && rangeTool ? (s) => onBand(rangeTool, s) : undefined}
          />
          {log && <small>Log₁₀ color · nonpositive values hidden. Cuts use original values.</small>}
        </div>
        <ErrorText value={profile.error} />
        {line && !profile.error && (
          <ProfilePlot
            key={tool}
            result={profile.result}
            axis={axis}
            label={valueLabel}
            description={`${frames ? (frames.displayed < 0 ? 'Merged · ' : `Frame ${frames.displayed} · `) : ''}${bounds ? `${horizontal ? ylabel : xlabel}: ${bounds.map(short).join(' – ')} · ${profile.result.bins} bins` : `${line.slice(0, 2).map(short).join(', ')} → ${line.slice(2).map(short).join(', ')} · ${width} bins`}`}
          />
        )}
      </div>
    </section>
  );
}
