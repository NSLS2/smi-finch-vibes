import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Bookmarks from './Bookmarks';
import { useBookmarks } from './useBookmarks';
import { Experiment } from './experiment';
import { Microscope } from './microscope';

async function request(path, signal, method = 'GET', body) {
  const response = await fetch(`/api/acquire/${path}`, {
    method,
    signal,
    cache: 'no-store',
    body: body && JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${sessionStorage.getItem('smi.local') || ''}`,
      'Content-Type': 'application/json',
    },
  });
  if (!response.ok)
    throw Error((await response.json()).detail || `Unavailable (${response.status})`);
  return response;
}

// Await each request before scheduling another. Tabs that unmount release their subscription.
export function usePoll(path, period, image = false) {
  const [value, setValue] = useState(null),
    [error, setError] = useState('');
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let timer,
      url,
      delay = period;
    async function tick() {
      try {
        const r = await request(path, controller.signal);
        const result = image ? await r.blob() : await r.json();
        if (controller.signal.aborted) return;
        if (url) URL.revokeObjectURL(url);
        setValue(image ? (url = URL.createObjectURL(result)) : result);
        setError('');
        delay = period;
      } catch (err) {
        if (!controller.signal.aborted) {
          setValue(null);
          setError(err.message);
        }
        delay = Math.min(10000, delay * 2);
      }
      if (!controller.signal.aborted) timer = setTimeout(tick, delay);
    }
    tick();
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, period, image]);
  return [value, error];
}

function AxisPad({ stack, jogs, allowed, send }) {
  const [entries, setEntries] = useState({});
  const visible = (jogs || []).filter(({ device }) =>
    stack === 'huber' ? device.startsWith('stage_') : !device.startsWith('stage_'),
  );
  const axisName = (device) => device.replace(/^(sample_piezo_|stage_)/, '');
  const order = ['z', 'x', 'y', 'th', 'theta', 'chi'];
  visible.sort((a, b) => order.indexOf(axisName(a.device)) - order.indexOf(axisName(b.device)));
  return (
    <aside className="axis-pad" aria-label={`${stack} jog controls`}>
      <strong>{stack === 'huber' ? 'Huber' : 'Piezo'}</strong>
      {!visible.length && <small>No jog controls available</small>}
      {visible.map(({ device, step, units, maximum }) => {
        const axis = axisName(device);
        const text = entries[device] ?? String(step);
        const amount = Number(text);
        const unit = { um: 'µm', deg: '°' }[units] || units;
        const valid = Number.isFinite(amount) && amount > 0 && amount <= (maximum ?? step);
        const blocked = !valid || !allowed('mvr', device);
        const jogButton = sign => (
          <button aria-label={`Jog ${device} ${sign > 0 ? '+' : '−'}${text} ${unit}`}
            disabled={blocked} onClick={() => send('jog', sign * amount, device)}>
            {axis === 'z' ? (sign > 0 ? '↑ Up' : '↓ Down') : (sign > 0 ? '+' : '−')}
          </button>
        );
        return <div className="axis-pair" key={device}>
          <strong>{axis === 'z' ? 'Focus Z' : axis.toUpperCase()}</strong>
          {jogButton(-1)}
          <label className="jog-amount" title={`Step for ${device}, up to ${maximum ?? step} ${unit}`}>
            <input type="number" step="any" min="0" max={maximum ?? step} value={text}
              readOnly={maximum == null} aria-label={`${device} jog amount (${unit})`} aria-invalid={!valid}
              onChange={e => setEntries({ ...entries, [device]: e.target.value })} />
            {unit}
          </label>
          {jogButton(1)}
        </div>;
      })}
    </aside>
  );
}

function Camera({ state, bookmarks }) {
  const [url, error] = usePoll('frame', 300, true);
  const [scope, scopeError] = usePoll('microscope-status', 2000);
  const [message, setMessage] = useState(''),
    [pending, setPending] = useState(false);
  const [seconds, setSeconds] = useState('');
  const [previewStack, setPreviewStack] = useState('piezo'),
    [previewText, setPreviewText] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [review, setReview] = useState(null);
  const [point, setPoint] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const previewVersion = useRef(0),
    sliderChanged = useRef(false);
  function cancelPreview() {
    previewVersion.current++;
    setReview(null);
    setPoint(null);
    setPreviewText('');
  }
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(() => {
      setPoint(null);
      setReview(null);
      setPreviewText('Preview expired. Click again to review a fresh move.');
    }, 30000);
    return () => clearTimeout(timer);
  }, [review]);
  const live = state?.mode === 'live monitor';
  async function preview({ x, y, width, height }) {
    if (!live || previewBusy || pending) return;
    cancelPreview();
    const version = previewVersion.current;
    setPreviewBusy(true);
    try {
      const p = await (
        await request(
          'click-preview?' + new URLSearchParams({ stack: previewStack, x, y, width, height }),
        )
      ).json();
      if (version !== previewVersion.current) return;
      setPoint({ ...p, width, height });
      setPreviewText(
        `${p.stack} at pixel (${p.x.toFixed(1)}, ${p.y.toFixed(1)}), beam (${p.center.join(', ')}), χ ${p.chi.toFixed(3)}°: Δx ${p.dx.toFixed(4)}, Δy ${p.dy.toFixed(4)} ${p.units}${p.move_note ? ' · ' + p.move_note : ''}`,
      );
      if (p.move_id) setReview(p);
    } catch (err) {
      if (version === previewVersion.current) setPreviewText(err.message);
    } finally {
      setPreviewBusy(false);
    }
  }
  const caps = state?.capabilities;
  // The HTTP acknowledgement can arrive before the next status poll. Keep the
  // control busy until the monitor has observed that command (or a newer one).
  const command =
    receipt && (!state?.command || receipt.sent_at > state.command.sent_at)
      ? receipt
      : state?.command;
  const ready =
    state?.connected &&
    state?.idle &&
    !pending &&
    !['sending', 'accepted', 'unknown'].includes(command?.state);
  const allowed = (plan, device) =>
    ready && caps?.plans.includes(plan) && caps.movable.includes(device);
  async function moveXY() {
    if (!review || !ready || !url || previewBusy) return;
    cancelPreview();
    setPending(true);
    try {
      const cmd = await (
        await request('click-move', undefined, 'POST', { move_id: review.move_id })
      ).json();
      setReceipt(cmd);
      setMessage('');
    } catch (err) {
      setMessage(err.message);
    } finally {
      setPending(false);
    }
  }
  const exposureBlocker = !state?.connected
    ? 'Waiting for QueueServer connection'
    : !caps
      ? 'Allowed plans and devices unavailable'
      : !caps.exposure
        ? 'No exposure device bound'
        : !caps.plans.includes('mv')
          ? 'mv is not allowed'
          : !caps.movable.includes(caps.exposure)
            ? `${caps.exposure} is not listed as movable`
            : pending
              ? 'Sending request'
              : !state.idle
                ? state.idle_blocker || 'Worker not ready'
                : !ready
                  ? `Previous command: ${command.state}; check history`
                  : state.exposure_rbv == null
                    ? 'Exposure readback unavailable'
                    : !(+seconds >= 0.0001 && +seconds <= 2)
                      ? 'Enter 0.0001 to 2 seconds'
                      : '';
  async function send(action, value, device) {
    setPending(true);
    try {
      const cmd = await (await request(action, undefined, 'POST', { value, device })).json();
      setReceipt(cmd);
      setMessage('');
    } catch (err) {
      setMessage(err.message);
    } finally {
      setPending(false);
    }
  }
  const exposureEnabled =
    ready && allowed('mv', caps?.exposure) && Number.isFinite(state?.exposure_rbv);
  function releaseSlider(e) {
    if (!sliderChanged.current) return;
    sliderChanged.current = false;
    if (exposureEnabled)
      send('exposure', Number((10 ** Number(e.currentTarget.value)).toFixed(6)));
  }
  return (
    <section>
      {state?.mode === 'simulation' && <p>Synthetic image</p>}
      <div className="camera-tools">
        {live && (
          <label>
             Motion stack{' '}
            <select
              value={previewStack}
              disabled={previewBusy}
              onChange={(e) => {
                setPreviewStack(e.target.value);
                cancelPreview();
              }}
            >
              <option value="piezo">Piezo XY</option>
               <option value="huber">Huber XY</option>
            </select>
          </label>
        )}
      <label>
        Lighting
        <input
          type="range"
          min="-4"
          max={Math.log10(2)}
          step="0.001"
          disabled={!exposureEnabled}
          value={Math.log10(
            Math.max(0.0001, Math.min(2, Number(seconds) || state?.exposure_rbv || 0.0001)),
          )}
          aria-valuetext={`${seconds || state?.exposure_rbv || 'unknown'} seconds`}
          onChange={(e) => {
            sliderChanged.current = true;
            setSeconds(String(Number((10 ** Number(e.target.value)).toFixed(6))));
          }}
          onPointerUp={releaseSlider}
          onKeyUp={releaseSlider}
          onBlur={releaseSlider}
          onPointerCancel={() => {
            sliderChanged.current = false;
            setSeconds('');
          }}
        />
        <small>
          Requested: {seconds || state?.exposure_rbv || '—'} s · Readback:{' '}
          {state?.exposure_rbv ?? '—'} s
        </small>
      </label>
      </div>
      <Microscope
        bookmarks={bookmarks}
        {...{ state, scope, scopeError, request, url, error, point, preview }}
        cancelMove={cancelPreview}
        previewHint={previewText}
        axisPad={<AxisPad stack={previewStack} jogs={caps?.jogs} allowed={allowed} send={send} />}
        motionStatus={<span role="status" title={command?.uid || undefined}>
          {message || (command && `${command.plan} ${command.device || ''} ${command.value}: ${command.state} ${command.outcome || ''} ${command.message || ''}`)}
          {state?.confirmation && ` · Exposure RBV: ${state.confirmation}`}
          {previewText && (!point || point.move_note) && ` · ${previewText}`}
          {review && caps && !caps.plans.includes(`move_${previewStack}_xy`) && ` · Preview only: worker lacks move_${previewStack}_xy`}
        </span>}
        confirmMove={
          ready && caps?.plans.includes(`move_${previewStack}_xy`) && !previewBusy && review ? moveXY : null
        }
      />
      <fieldset>
        <legend>Camera exposure</legend>
        <label>
          Requested exposure (s){' '}
          <input
            type="number"
            min="0.0001"
            max="2"
            step="any"
            value={seconds}
            onChange={(e) => setSeconds(e.target.value)}
          />
        </label>
        <button disabled={Boolean(exposureBlocker)} onClick={() => {
          if (window.confirm(`Set camera exposure to ${+seconds} s now?`)) send('exposure', +seconds);
        }}>
          Set exposure
        </button>
        {exposureBlocker && <small>{exposureBlocker}</small>}
      </fieldset>
    </section>
  );
}

export function Capabilities({ caps }) {
  const [query, setQuery] = useState('');
  if (!caps) return <p>Allowed lists unavailable.</p>;
  const devices = caps.devices.filter((d) => d.toLowerCase().includes(query.toLowerCase()));
  return (
    <details>
      <summary>Capabilities for this workstation login</summary>
      <p>
        mv: {caps.plans.includes('mv') ? 'allowed' : 'missing'} · mvr:{' '}
        {caps.plans.includes('mvr') ? 'allowed' : 'missing'}
      </p>
      {[
        ['Exposure', caps.exposure],
        ...(caps.jogs?.length ? caps.jogs.map((j) => ['Jog', j.device]) : [['Jog', null]]),
      ].map(([label, device]) => (
        <p key={`${label}:${device}`}>
          {label}:{' '}
          {device
            ? `${device} (${caps.movable.includes(device) ? 'movable' : 'not listed as movable'})`
            : 'not bound'}
        </p>
      ))}
      <details>
        <summary>Allowed plans ({caps.plans.length})</summary>
        {caps.plans.join(', ')}
      </details>
      <label>
        Find a device{' '}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="e.g. acquire_time"
        />
      </label>
      <p>{devices.length} matches (first 100)</p>
      <pre>{devices.slice(0, 100).join('\n')}</pre>
    </details>
  );
}

export function Items({ title, items = [] }) {
  return (
    <section>
      <h2>{title}</h2>
      {items.length ? (
        <ol>
          {items.map((i) => (
            <li key={i.uid}>
              <strong>{i.name}</strong> {i.outcome} {i.message}
              <small>{i.uid}</small>
            </li>
          ))}
        </ol>
      ) : (
        <p>No items.</p>
      )}
    </section>
  );
}

const queueButtons = [
  ['start', 'Start queue'],
  ['stop-after', 'Stop after current item'],
  ['cancel-stop', 'Cancel scheduled stop'],
  ['pause-deferred', 'Pause at checkpoint'],
  ['pause-immediate', 'Pause immediately'],
  ['resume', 'Resume plan'],
  ['reload', 'Reload idle environment'],
];

export function QueuePanel({ state }) {
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  async function issue(action) {
    if (
      !window.confirm(`${queueButtons.find(([id]) => id === action)[1]} on the shared QueueServer?`)
    )
      return;
    setBusy(true);
    setNotice('Sending request…');
    try {
      const expected = ['start', 'reload'].includes(action)
        ? state.queue_revision
        : state.running_uid;
      const response = await request('queue-action', undefined, 'POST', { action, expected });
      setNotice((await response.json()).message);
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2>RunEngine controls</h2>
      <p>
        Running item:{' '}
        {state.running_uid ? `${state.running || 'Plan'} · ${state.running_uid}` : 'none'}
        {state.stop_pending && ' · Queue will stop after this item'}
        {state.pause_pending && ' · Pause requested'}
      </p>
      {state.queue_enabled ? (
        <>
          {queueButtons.map(([action, label]) => (
            <button
              key={action}
              disabled={busy || !!state.errors.queue || !state.queue_actions?.includes(action)}
              onClick={() => issue(action)}
            >
              {label}
            </button>
          ))}
          <output aria-live="polite">{notice}</output>
          {state.queue_message !== notice && <small>{state.queue_message}</small>}
        </>
      ) : (
        <p>
          Monitoring only. Launch with <code>--queue-controls</code> to enable these actions.
        </p>
      )}
    </section>
  );
}

export default function Acquire({ page, navigate, SidePanel, bookmarkSlot }) {
  const [state, error] = usePoll('state', 1000);
  const catalog = useBookmarks(request, state?.command);
  const [selected, select] = useState(null), [marked, setMarked] = useState([]);
  const [draftSample, setDraftSample] = useState(null), [receipt, setReceipt] = useState('');
  const queueFrame = useRef(null);
  function publishQueueState() {
    queueFrame.current?.contentWindow?.postMessage({ type: 'finch:queue-state', state, error }, window.location.origin);
  }
  useEffect(publishQueueState, [state, error]);
  useEffect(() => {
    function openExperiment(event) {
      if (event.origin === window.location.origin && event.source === queueFrame.current?.contentWindow &&
          event.data === 'finch:open-experiment') navigate('Experiment');
    }
    window.addEventListener('message', openExperiment);
    return () => window.removeEventListener('message', openExperiment);
  }, [navigate]);
  const bookmarks = { ...catalog, selected, select, marked, setMarked };
  return (
    <>
      {bookmarkSlot && createPortal(<SidePanel id="bookmark-panel" label="bookmarks" summary={<span>{selected?.name || 'Samples'}</span>}>
        <div className="acquisition"><Bookmarks request={request} state={state} bookmarks={bookmarks}
          experiment={s => { setDraftSample({ ...s }); navigate('Experiment'); }}
          camera={() => navigate('Camera')} notify={setReceipt} /></div>
      </SidePanel>, bookmarkSlot)}
      <main>
        <h2>{page === 'Camera' ? 'On-axis camera' : page}</h2>
        {receipt && <p role="status">{receipt}</p>}
        {page === 'Camera' && state?.command?.plan === 'load_sample' && <p role="status">
          Sample recall: {state.command.state} {state.command.outcome} {state.command.message}
        </p>}
        {page === 'QueueServer' && <iframe ref={queueFrame} onLoad={publishQueueState} title="Live Finch QueueServer controls" src="/qserver" className="qserver-frame" />}
        <div className="acquisition" hidden={page === 'QueueServer'}>
          {(page !== 'Camera' || !state?.connected || Object.keys(state?.errors || {}).length > 0) && <div className="status" role="status">
            {state?.connected
              ? `Manager: ${state.manager} · RE: ${state.re || '—'} · Worker: ${state.environment || '—'} · Pending: ${state.count} · Running: ${state.running || 'none'}`
              : error || 'QueueServer disconnected'}
            {Object.entries(state?.errors || {}).map(([key, msg]) => (
              <span key={key}> · {key}: {msg} (data unavailable)</span>
            ))}
          </div>}
          <div hidden={page !== 'Experiment'}>
            <Experiment state={state} draftSample={draftSample} openAddItem={() => navigate('QueueServer')} />
          </div>
          {page === 'Camera' && <Camera state={state} bookmarks={bookmarks} />}
        </div>
      </main>
    </>
  );
}
