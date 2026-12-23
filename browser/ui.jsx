import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';

const catalogOperations = {
  search: 'Searching scans',
  count: 'Counting matches',
  cycles: 'Loading cycles',
  proposals: 'Loading proposals',
  projects: 'Loading projects',
  suggest: 'Finding field values',
  matches: 'Selecting matching scans',
  metadata: 'Loading scan metadata',
};
const pending = new Map(),
  listeners = new Set();
function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function snapshot() {
  return [...new Set(pending.values())].join(' · ');
}
export function CatalogActivity() {
  const message = useSyncExternalStore(subscribe, snapshot);
  return (
    <div
      role="status"
      aria-live="polite"
      className={`catalog-activity ${message ? 'pending' : ''}`}
    >
      {message && (
        <>
          <strong>Waiting for catalog</strong> {message}…
        </>
      )}
    </div>
  );
}

export async function request(action, data = {}, signal) {
  const id = Symbol();
  if (catalogOperations[action]) {
    pending.set(id, catalogOperations[action]);
    listeners.forEach((fn) => fn());
  }
  try {
    const response = await fetch(`/api/${action}`, {
      method: 'POST',
      signal,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${sessionStorage.getItem('smi.local') || ''}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(data),
    });
    if (!response.ok) {
      const { detail } = await response.json();
      // Older servers route unknown workflow actions to the single-uid handler.
      if (response.status === 400 && detail === "'uid'" &&
          ['workflow', 'workflow-preview', 'workflow-download'].includes(action)) {
        throw Error(
          'This Finch server does not recognize technique requests. Stop it with Ctrl-C, restart pixi run local-browser from smi-finch-vibes-local-browser, then reload this page.',
        );
      }
      throw Error(detail || `HTTP ${response.status}`);
    }
    return await (response.headers.get('content-type')?.includes('json')
      ? response.json()
      : response.blob());
  } finally {
    if (pending.delete(id)) listeners.forEach((fn) => fn());
  }
}

// Tag each reply with its inputs. A late response cannot replace another run or stream.
export function useData(action, data, revision = 0, period = 0) {
  const key = JSON.stringify([action, data, revision, period]);
  const identity = JSON.stringify([action, data]);
  const [state, set] = useState({});
  useEffect(() => {
    if (!action) return;
    const controller = new AbortController();
    let timer;
    async function read() {
      try {
        const result = await request(action, data, controller.signal);
        if (!controller.signal.aborted) set({ identity, key, result });
      } catch (e) {
        if (!controller.signal.aborted) set({ identity, key, error: e.message });
      } finally {
        if (period && !controller.signal.aborted) timer = setTimeout(read, period);
      }
    }
    read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key]);
  return {
    ...(state.identity === identity ? state : {}),
    loading: Boolean(action && state.key !== key),
  };
}

export function useLive(uid, enabled) {
  const [tick, setTick] = useState(0),
    [newRuns, added] = useState(0),
    [fallback, setFallback] = useState(false);
  useEffect(() => {
    if (!enabled || !uid) return;
    const controller = new AbortController();
    setFallback(false);
    async function watch() {
      const response = await fetch('/api/live', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${sessionStorage.getItem('smi.local')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ uid }),
      });
      if (!response.ok) throw Error('Subscription unavailable');
      const reader = response.body.getReader(),
        decoder = new TextDecoder();
      let text = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
          const lines = text.split('\n');
          text = lines.pop();
          for (const line of lines) {
            const msg = JSON.parse(line);
            if (msg.fallback) setFallback(true);
            if (msg.new) added((v) => v + 1);
            if (msg.primary === uid || msg.frame?.[0] === uid) setTick((v) => v + 1);
          }
        }
      } finally {
        reader.releaseLock();
      }
    }
    watch()
      .finally(() => {
        if (!controller.signal.aborted) setFallback(true);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [uid, enabled]);
  return { tick, newRuns, fallback };
}

export function Plot({ traces, layout, onClick, onBox, onView, onShapeEdit, fill = false }) {
  const node = useRef(null),
    callbacks = useRef({});
  callbacks.current = { onClick, onBox, onView, onShapeEdit };
  const [error, setError] = useState('');
  const [size, setSize] = useState(null);
  useEffect(() => {
    const el = node.current;
    const observer = new ResizeObserver(() => {
      if (fill && el.clientWidth && el.clientHeight)
        setSize((s) =>
          s?.[0] === el.clientWidth && s?.[1] === el.clientHeight
            ? s
            : [el.clientWidth, el.clientHeight],
        );
      else if (el.data && el.offsetWidth) window.Plotly.Plots.resize(el);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (el.data) window.Plotly.purge(el);
    };
  }, [fill]);
  useEffect(() => {
    const el = node.current;
    let active = true;
    const margin = { t: 22, r: 15, b: 54, l: 65 };
    const plotLayout = {
      margin,
      ...(fill ? (size ? { width: size[0], height: size[1] } : {}) : { height: 400 }),
      autosize: true,
      ...layout,
    };
    if (fill && size && layout.xaxis?.range && layout.yaxis?.range) {
      // Letterbox each tile rather than widening its shared pixel ranges.
      const ratio = Math.abs(
        (layout.xaxis.range[1] - layout.xaxis.range[0]) /
          (layout.yaxis.range[1] - layout.yaxis.range[0]),
      );
      const available =
        Math.max(1, size[0] - margin.l - margin.r) / Math.max(1, size[1] - margin.t - margin.b);
      for (const [axis, fraction] of [
        ['xaxis', Math.min(1, ratio / available)],
        ['yaxis', Math.min(1, available / ratio)],
      ]) {
        plotLayout[axis] = {
          ...layout[axis],
          range: [...layout[axis].range],
          scaleanchor: false,
          domain: [(1 - fraction) / 2, (1 + fraction) / 2],
        };
      }
    }
    Promise.resolve()
      .then(() => {
        if (active)
          return window.Plotly.react(el, traces, plotLayout, {
            responsive: true,
            displaylogo: false,
            modeBarButtonsToAdd: onBox ? ['drawrect', 'eraseshape'] : [],
          });
      })
      .then(() => {
        if (!active) return;
        setError('');
        el.removeAllListeners('plotly_click');
        el.removeAllListeners('plotly_relayout');
        el.on('plotly_click', (e) => callbacks.current.onClick?.(e.points[0]));
        el.on('plotly_relayout', (e) => {
          callbacks.current.onShapeEdit?.(e);
          if (e.shapes?.length > (layout?.shapes?.length || 0))
            callbacks.current.onBox?.(e.shapes.at(-1));
          if (
            'xaxis.range' in e ||
            'yaxis.range' in e ||
            'xaxis.range[0]' in e ||
            'yaxis.range[0]' in e ||
            e['xaxis.autorange'] ||
            e['yaxis.autorange']
          )
            callbacks.current.onView?.(e);
        });
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [traces, layout, size, Boolean(onBox)]);
  return (
    <>
      <ErrorText value={error} />
      <div ref={node} className={fill ? 'plot detector-plot' : 'plot'} />
    </>
  );
}

export function Select({ label, value, options, set }) {
  return (
    <label>
      {label}{' '}
      <select value={value} onChange={(e) => set(e.target.value)}>
        {options.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Tree({ name, value }) {
  const [open, set] = useState(false);
  if (value === null || typeof value !== 'object')
    return (
      <p>
        <b>{name}: </b>
        {String(value)}
      </p>
    );
  return (
    <details onToggle={(e) => set(e.currentTarget.open)}>
      <summary>
        {name} ({Object.keys(value).length})
      </summary>
      {open && Object.entries(value).map(([k, v]) => <Tree key={k} name={k} value={v} />)}
    </details>
  );
}

export function Table({ rows }) {
  const [page, setPage] = useState(0);
  const index = Math.max(0, Math.min(page, Math.ceil(rows.length / 50) - 1));
  const keys = Object.keys(rows[0] || {});
  return (
    <>
      <p>
        {rows.length} rows · page {index + 1}{' '}
        <button disabled={!index} onClick={() => setPage(index - 1)}>
          Previous rows
        </button>
        <button disabled={(index + 1) * 50 >= rows.length} onClick={() => setPage(index + 1)}>
          Next rows
        </button>
      </p>
      <div className="baseline-table">
        <table>
          <thead>
            <tr>
              {keys.map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(index * 50, index * 50 + 50).map((r, i) => (
              <tr key={i}>
                {keys.map((k) => (
                  <td key={k}>
                    {typeof r[k] === 'object' ? JSON.stringify(r[k]) : String(r[k] ?? '')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ErrorText({ value }) {
  return value ? <p role="alert">{value}</p> : null;
}
