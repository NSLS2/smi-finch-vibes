import React from 'react';

// Use the very same stops for the heatmap and the interactive display window.
const colors = {
  Viridis: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'],
  Gray: ['#000', '#fff'],
  Hot: ['#000', '#d00', '#ff0', '#fff'],
  Turbo: ['#30123b', '#4662d7', '#28bbec', '#65ec6b', '#c4e334', '#feb72d', '#eb501b', '#7a0403'],
};
export const palettes = Object.fromEntries(
  Object.entries(colors).map(([k, row]) => [
    k,
    row.map((color, i) => [i / (row.length - 1), color]),
  ]),
);

export function Contrast({ bounds, window: setpoints, log, scale, set, reset }) {
  if (!bounds || !setpoints)
    return <small>No finite {log ? 'positive ' : ''}intensity range.</small>;
  const project = log ? Math.log10 : Number,
    invert = log ? (v) => 10 ** v : Number;
  const lo = project(Math.min(bounds[0], setpoints[0])),
    hi = project(Math.max(bounds[1], setpoints[1]));
  const pct = (v) => ((project(v) - lo) / (hi - lo)) * 100;
  const gradient = palettes[scale]
    .map(([t, c]) => `${c} ${pct(setpoints[0]) + t * (pct(setpoints[1]) - pct(setpoints[0]))}%`)
    .join(',');
  function change(i, v) {
    if (Number.isFinite(v) && (!log || v > 0) && (i === 0 ? v < setpoints[1] : v > setpoints[0]))
      set(i === 0 ? [v, setpoints[1]] : [setpoints[0], v]);
  }
  return (
    <div className="contrast-window" aria-label="Shared display limits">
      <span>Display range · counts</span>
      <div
        className="gradient-track"
        style={{ background: `linear-gradient(to right,${gradient})` }}
      >
        {['Low', 'High'].map((name, i) => (
          <input
            key={name}
            type="range"
            aria-label={`${name} color limit`}
            aria-valuetext={`${setpoints[i]} counts`}
            min={lo}
            max={hi}
            step={(hi - lo) / 1000}
            value={project(setpoints[i])}
            onChange={(e) => change(i, invert(+e.target.value))}
          />
        ))}
      </div>
      <div className="limit-values">
        {['Low', 'High'].map((name, i) => (
          <label key={name}>
            {name}{' '}
            <input
              key={setpoints[i]}
              type="number"
              step="any"
              defaultValue={Number(setpoints[i].toPrecision(8))}
              onBlur={(e) => {
                if (e.target.value) change(i, Number(e.target.value));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </label>
        ))}
        <button onClick={reset}>Auto</button>
      </div>
    </div>
  );
}
