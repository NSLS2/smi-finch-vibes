import React, { useState } from 'react';
import { request as workstationRequest } from '../ui';
import { Pager, usePage } from './Bookmarks';
import { project, scanDraft } from './scanGeometry';

function queueStatus(state) {
  if (!state?.connected) return ['unknown', 'Disconnected'];
  if (state.worker_open === false) return ['off', 'Worker off'];
  if (state.idle) return ['ready', 'Ready'];
  if (
    ['starting_queue', 'executing_queue', 'executing_task'].includes(state.manager) ||
    state.re === 'running'
  )
    return ['running', 'Running'];
  return ['unknown', state.idle_blocker || state.manager || 'Unknown'];
}

function ScanOverlay({ draft, scope }) {
  const { x0, x1, y0, y1, cols, rows } = draft;
  const corners = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ].map((p) => project(scope, p));
  if (corners.some((p) => !p)) return null;
  // Bound drawing cost independently of the actual number of queued points.
  const indices = (n) =>
    Array.from({ length: Math.min(16, n) }, (_, i) =>
      Math.round((i * (n - 1)) / Math.max(1, Math.min(16, n) - 1)),
    );
  return (
    <g className="scan-footprint">
      <polygon points={corners.map((p) => p.join(',')).join(' ')} />
      {indices(rows).flatMap((j) =>
        indices(cols).map((i) => {
          const [x, y] = project(scope, [
            x0 + ((x1 - x0) * i) / Math.max(1, cols - 1),
            y0 + ((y1 - y0) * j) / Math.max(1, rows - 1),
          ]);
          return <circle key={`${i}:${j}`} cx={x} cy={y} r="2" />;
        }),
      )}
    </g>
  );
}

export function Microscope({
  state,
  scope,
  scopeError,
  request,
  url,
  error,
  point,
  preview,
  confirmMove,
  cancelMove,
}) {
  const [mode, setMode] = useState('Move'),
    [placed, setPlaced] = useState(null),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  const [holder, setHolder] = useState(''),
    [holderPage, setHolderPage] = useState(0),
    [page, setPage] = useState(0),
    [marked, setMarked] = useState([]);
  const [version, refresh] = useState(0),
    [width, setWidth] = useState('100'),
    [height, setHeight] = useState('100'),
    [nx, setNx] = useState('5'),
    [ny, setNy] = useState('5');
  const [detectors, setDetectors] = useState('pil2M'),
    [dims, setDims] = useState(null);
  const holders = usePage(request, `bookmarks?offset=${holderPage}`, version);
  const hid = holder || (!holderPage && holders.page?.mounted) || holders.page?.rows[0]?.id;
  const samples = usePage(
    request,
    hid ? `bookmarks?holder=${encodeURIComponent(hid)}&offset=${page}` : null,
    version,
  );
  const records = samples.page?.rows || [];
  const selected = records.filter((s) => marked.includes(s.id));
  const poseOf = (s) => s.refined || s.nominal;
  const xyOf = (s) => {
    const p = poseOf(s);
    return p?.frame === 'lab' && [p.piezo_x, p.piezo_y].every(Number.isFinite)
      ? [p.piezo_x, p.piezo_y]
      : null;
  };
  const caps = state?.capabilities,
    allowed = caps?.plans || [];
  const aligned =
    url &&
    dims &&
    scope?.size?.every((v, i) => v === dims[i]) &&
    ['um', 'µm', 'μm'].includes(scope.units);
  const [color, label] = queueStatus(state);
  const [w, h] = dims || [1, 1];
  const drafts = [];
  let problem = '';
  if (mode !== 'Move') {
    try {
      if (!aligned || !project(scope, [0, 0]))
        throw Error('Waiting for current image, calibration and position readbacks.');
      const dets = [
        ...new Set(
          detectors
            .split(',')
            .map((d) => d.trim())
            .filter(Boolean),
        ),
      ];
      if (dets.some((d) => !caps?.devices.includes(d)))
        throw Error('Choose detector names advertised by the worker.');
      if (marked.length && selected.length !== marked.length)
        throw Error('Refresh or reselect the samples.');
      for (const sample of selected.length ? selected : [null]) {
        drafts.push(
          scanDraft(
            mode,
            sample ? xyOf(sample) : placed,
            +width,
            +height,
            +nx,
            +ny,
            dets,
            scope.max_points,
            sample,
          ),
        );
      }
      if (
        drafts.some((d) => !allowed.includes(d.item.name)) ||
        !['sample_piezo_x', 'sample_piezo_y'].every((k) => caps?.devices.includes(k))
      )
        throw Error('Worker scan plan or piezo XY bindings unavailable.');
      if (
        selected.length &&
        (hid !== samples.page.mounted ||
          !state.bookmark_goto_max_um ||
          !state.bookmarks_enabled ||
          !allowed.includes('load_sample') ||
          state.ignore_failures !== false)
      )
        throw Error(
          'Sample scans need the verified mounted holder, enabled bounded recall and a queue that stops on failure.',
        );
      if (selected.some((s) => !Number.isFinite(poseOf(s)?.piezo_z)))
        throw Error('Sample recall needs a recorded lab-frame Z.');
    } catch (e) {
      problem = e.message;
    }
  }
  async function enqueue(items) {
    if (busy || !state?.connected || !items.length || items.some((i) => !allowed.includes(i.name)))
      return;
    if (
      !window.confirm(
        `Add to the shared queue? Autostart may run these immediately.\n${JSON.stringify(items, null, 2)}`,
      )
    )
      return;
    setBusy(true);
    try {
      const reply =
        items.length === 1
          ? await workstationRequest('qserver-addQueueItem', { item: items[0], pos: 'back' })
          : await (await request('queue-samples', undefined, 'POST', { items })).json();
      setNotice(
        reply.success
          ? `Queued ${items.map((i) => i.name).join(', ')}.`
          : reply.msg || 'Request rejected.',
      );
    } catch (e) {
      setNotice(`${e.message} Check the queue before repeating.`);
    } finally {
      setBusy(false);
    }
  }
  function queueScans() {
    if (problem) return;
    const items = drafts.flatMap((d, i) =>
      selected[i]
        ? [
            {
              name: 'load_sample',
              item_type: 'plan',
              args: [hid, selected[i].id, selected[i].updated, state.bookmark_goto_max_um],
            },
            d.item,
          ]
        : [d.item],
    );
    enqueue(items);
  }
  async function imageClick(e) {
    const img = e.currentTarget,
      r = img.getBoundingClientRect();
    if (
      !img.naturalWidth ||
      !r.width ||
      !r.height ||
      busy ||
      e.detail > 1 ||
      mode === 'Sample points'
    )
      return;
    img.focus({ preventScroll: true });
    const p = {
      width: img.naturalWidth,
      height: img.naturalHeight,
      x: ((e.clientX - r.left) * img.naturalWidth) / r.width,
      y: ((e.clientY - r.top) * img.naturalHeight) / r.height,
    };
    if (mode === 'Move') {
      if (
        point?.move_id &&
        point.width === p.width &&
        point.height === p.height &&
        Math.hypot(point.x - p.x, point.y - p.y) <= 20 &&
        confirmMove
      )
        confirmMove();
      else preview(p);
    } else {
      setBusy(true);
      setPlaced(null);
      setMarked([]);
      try {
        const response = await request(
          'scan-center?' + new URLSearchParams({ ...p, stack: 'piezo' }),
        );
        setPlaced((await response.json()).xy);
      } catch (err) {
        setNotice(err.message);
      } finally {
        setBusy(false);
      }
    }
  }
  const beam = scope?.center;
  return (
    <div
      className="microscope"
      onKeyDown={(e) => {
        if (e.key === 'Escape') cancelMove();
      }}
    >
      <div className="microscope-strip">
        <strong className={`queue-badge ${color}`}>Queue: {label}</strong>
        <strong>
          <svg className="shutter-icon" aria-hidden="true" viewBox="0 0 32 16">
            {scope?.shutter === 'Open' ? (
              <>
                <path d="M0 8h32" stroke="#318344" strokeWidth="2" />
                <path d="M12 0h8v4h-8z M12 12h8v4h-8z" />
              </>
            ) : ['Closed', 'Not Open'].includes(scope?.shutter) ? (
              <path d="M12 0h8v16h-8z" />
            ) : (
              <text x="12" y="13">
                ?
              </text>
            )}
          </svg>
          Photon shutter: {scope?.shutter || 'Unknown'}
        </strong>
        {['shopen', 'shclose'].map((name) => (
          <button
            key={name}
            disabled={busy || !state?.connected || !allowed.includes(name)}
            onClick={() => enqueue([{ name, item_type: 'plan' }])}
          >
            Queue {name}
          </button>
        ))}
        <strong>
          Attenuation (1/T):{' '}
          {Number.isFinite(scope?.attenuation)
            ? `${Number(scope.attenuation.toPrecision(4))}×`
            : 'Unknown'}
        </strong>
      </div>
      <p>
        Piezo XY ({scope?.units || '—'}):{' '}
        {['piezo_x', 'piezo_y'].map((k) => scope?.pose[k]?.toFixed(2) ?? '—').join(', ')} · Z:{' '}
        {scope?.pose.piezo_z?.toFixed(2) ?? '—'} · Huber XY (mm):{' '}
        {['stage_x', 'stage_y'].map((k) => scope?.pose[k]?.toFixed(3) ?? '—').join(', ')}{' '}
        {scope?.timestamp && (
          <> · Read at {new Date(scope.timestamp * 1000).toLocaleTimeString()}</>
        )}{' '}
        {scopeError}
      </p>
      <label>
        Image tool{' '}
        <select
          value={mode}
          disabled={busy}
          onChange={(e) => {
            cancelMove();
            setMode(e.target.value);
            setNotice('');
          }}
        >
          {['Move', 'Sample points', 'Line X', 'Line Y', 'Grid'].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <div className="microscope-layout">
        <div>
          {url ? (
            <div className="scope-frame">
              <img
                className="camera"
                src={url}
                alt="Latest on-axis camera frame"
                tabIndex={0}
                onClick={imageClick}
                onLoad={(e) => {
                  const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                  setDims((prev) => (prev?.[0] === w && prev?.[1] === h ? prev : [w, h]));
                }}
              />
              <svg aria-label="Beam, sample and scan overlays" viewBox={`0 0 ${w} ${h}`}>
                {beam && (
                  <g className="beam-mark">
                    <path d={`M ${beam[0] - 12} ${beam[1]} h24 M ${beam[0]} ${beam[1] - 12} v24`} />
                    {scope.beam_size?.every((v) => v > 0) && (
                      <ellipse
                        cx={beam[0]}
                        cy={beam[1]}
                        rx={scope.beam_size[0] / 2}
                        ry={scope.beam_size[1] / 2}
                      />
                    )}
                  </g>
                )}
                {aligned &&
                  records.map((s) => {
                    const xy = xyOf(s),
                      p = xy && project(scope, xy);
                    const z = poseOf(s)?.piezo_z;
                    const dz =
                      Number.isFinite(z) && Number.isFinite(scope.pose.piezo_z)
                        ? z - scope.pose.piezo_z
                        : null;
                    return (
                      p && (
                        <g className="sample-mark" key={s.id}>
                          <circle
                            cx={p[0]}
                            cy={p[1]}
                            r={marked.includes(s.id) ? 8 : 5}
                            strokeDasharray={hid !== samples.page.mounted ? '3 2' : undefined}
                          />
                          <text x={p[0] + 7} y={p[1]}>
                            {s.name}
                            {dz !== null && Math.abs(dz) > 1 ? ` · ΔZ ${dz.toFixed(1)} µm` : ''}
                          </text>
                        </g>
                      )
                    );
                  })}
                {aligned && drafts.map((d, i) => <ScanOverlay key={i} scope={scope} draft={d} />)}
                {mode === 'Move' && point && point.width === w && point.height === h && (
                  <g className="move-mark">
                    <line x1={point.center[0]} y1={point.center[1]} x2={point.x} y2={point.y} />
                    <circle cx={point.x} cy={point.y} r="9" />
                  </g>
                )}
              </svg>
            </div>
          ) : (
            <p>{error || 'Waiting for a frame…'}</p>
          )}
        </div>
        <aside>
          <h3>Redis sample list</h3>
          <label>
            Holder{' '}
            <select
              value={hid || ''}
              onChange={(e) => {
                setHolder(e.target.value);
                setPage(0);
                setMarked([]);
              }}
            >
              {hid && !holders.page?.rows.some((h) => h.id === hid) && (
                <option value={hid}>{hid}</option>
              )}
              {holders.page?.rows.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </label>
          <Pager
            result={holders}
            change={(offset) => {
              setHolderPage(offset);
              setHolder('');
              setMarked([]);
              setPage(0);
            }}
          />
          {hid && (
            <>
              <small>
                {samples.page?.mounted === hid
                  ? 'Recorded mounted holder'
                  : 'Reference only · holder not confirmed mounted'}
              </small>
              {records.map((s) => (
                <label key={s.id}>
                  <input
                    type="checkbox"
                    checked={marked.includes(s.id)}
                    disabled={!xyOf(s)}
                    onChange={(e) =>
                      setMarked(
                        e.target.checked ? [...marked, s.id] : marked.filter((id) => id !== s.id),
                      )
                    }
                  />
                  {s.name}
                </label>
              ))}
              <Pager
                result={samples}
                change={(offset) => {
                  setPage(offset);
                  setMarked([]);
                }}
              />
            </>
          )}
          <button onClick={() => refresh((v) => v + 1)}>Refresh sample list</button>
        </aside>
      </div>
      {mode !== 'Move' && (
        <fieldset>
          <legend>
            {mode === 'Sample points'
              ? 'One count per marked sample'
              : `${mode} scan · absolute piezo XY`}
          </legend>
          <p>
            {mode === 'Sample points'
              ? 'Check samples for a bounded XYZ recall and count at each position.'
              : 'Click a center on the image, or check samples for a bounded recall before each scan. The drawing shows the path and representative points.'}
          </p>
          {mode !== 'Sample points' && (
            <>
              <button
                disabled={
                  !aligned || ![scope?.pose.piezo_x, scope?.pose.piezo_y].every(Number.isFinite)
                }
                onClick={() => {
                  setPlaced([scope.pose.piezo_x, scope.pose.piezo_y]);
                  setMarked([]);
                }}
              >
                Center on current XY
              </button>
              <label>
                Span {mode === 'Line Y' ? 'Y' : 'X'} (µm)
                <input
                  type="number"
                  min="0"
                  value={width}
                  onChange={(e) => setWidth(e.target.value)}
                />
              </label>
              <label>
                Points {mode === 'Line Y' ? 'Y' : 'X'}
                <input type="number" min="2" value={nx} onChange={(e) => setNx(e.target.value)} />
              </label>
              {mode === 'Grid' && (
                <>
                  <label>
                    Span Y (µm)
                    <input
                      type="number"
                      value={height}
                      onChange={(e) => setHeight(e.target.value)}
                    />
                  </label>
                  <label>
                    Points Y
                    <input
                      type="number"
                      min="2"
                      value={ny}
                      onChange={(e) => setNy(e.target.value)}
                    />
                  </label>
                </>
              )}
            </>
          )}
          <label>
            Detector names (comma-separated)
            <input value={detectors} onChange={(e) => setDetectors(e.target.value)} />
          </label>
          {problem && <small>{problem}</small>}
          <button
            disabled={busy || !state?.connected || !!problem || !drafts.length}
            onClick={queueScans}
          >
            Queue{' '}
            {mode === 'Sample points'
              ? 'sample counts'
              : mode === 'Grid'
                ? 'grid scan'
                : 'line scan'}{' '}
            · {drafts.reduce((n, d) => n + d.n, 0)} points
          </button>
        </fieldset>
      )}
      <output role="status">{notice}</output>
    </div>
  );
}
