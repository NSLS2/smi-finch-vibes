import React, { useState } from 'react';
import { request } from '../ui';

const splitNames = (text) =>
  text
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

function SweepEditor({ axes, setAxes }) {
  const [type, setType] = useState('energy');
  const [points, setPoints] = useState(''),
    [device, setDevice] = useState('');
  const [error, setError] = useState('');
  function append() {
    try {
      const current = JSON.parse(axes);
      if (!Array.isArray(current)) throw Error('Fix the axes JSON before appending.');
      const values = points
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number);
      if (!values.length || !values.every(Number.isFinite))
        throw Error('Enter numeric sweep points.');
      const axis = { type, values };
      if (type === 'motor' || type === 'temperature') {
        if (!device.trim()) throw Error('Enter the device name used by the worker.');
        axis[type === 'motor' ? 'device' : 'heater'] = device.trim();
      }
      setAxes(JSON.stringify([...current, axis], null, 2));
      setPoints('');
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <fieldset>
      <legend>Sweep axes · outermost first</legend>
      <label>
        Axis{' '}
        <select
          value={type}
          onChange={(e) => {
            setType(e.target.value);
            setDevice('');
            setPoints('');
            setError('');
          }}
        >
          <option value="energy">Energy (eV)</option>
          <option value="incidence">Incidence angle (deg)</option>
          <option value="motor">Motor (native units)</option>
          <option value="temperature">Temperature</option>
        </select>
      </label>
      {['motor', 'temperature'].includes(type) && (
        <label>
          {type === 'motor' ? 'Motor' : 'Heater'} name
          <input value={device} onChange={(e) => setDevice(e.target.value)} />
        </label>
      )}
      <label>
        Sweep points{' '}
        <input
          value={points}
          placeholder="Comma-separated values"
          onChange={(e) => setPoints(e.target.value)}
        />
      </label>
      <button onClick={append}>Append axis to draft</button>
      {error && <span role="alert">{error}</span>}
      <label>
        Ordered axes (JSON)
        <textarea value={axes} onChange={(e) => setAxes(e.target.value)} />
      </label>
    </fieldset>
  );
}

export function Experiment({ state }) {
  const [plan, setPlan] = useState('acquire_from_spec');
  const [sample, setSample] = useState(''),
    [project, setProject] = useState('');
  const [geometry, setGeometry] = useState('transmission'),
    [exposure, setExposure] = useState('');
  const [detectors, setDetectors] = useState(''),
    [reads, setReads] = useState('');
  const [axes, setAxes] = useState('[]'),
    [extra, setExtra] = useState('{}');
  const [args, setArgs] = useState('[]'),
    [kwargs, setKwargs] = useState('{}');
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  const allowed = state?.capabilities?.plans || [];
  let item, invalid;
  try {
    if (plan === 'acquire_from_spec') {
      if (!sample.trim()) throw Error('Enter a sample name.');
      const spec = JSON.parse(extra);
      if (!spec || Array.isArray(spec) || typeof spec !== 'object')
        throw Error('Additional spec fields must be a JSON object.');
      const reserved = [
        'name',
        'geometry',
        'project_name',
        'detectors',
        'reads',
        'exposure_s',
        'axes',
      ];
      if (reserved.some((key) => key in spec))
        throw Error(
          'Use the named controls for sample, geometry, project, detectors, reads, exposure and axes.',
        );
      Object.assign(spec, { name: sample.trim(), geometry, axes: JSON.parse(axes) });
      if (!Array.isArray(spec.axes) || spec.axes.some((a) => !a || typeof a.type !== 'string'))
        throw Error('Axes must be a list of typed axis objects.');
      if (project.trim()) spec.project_name = project.trim();
      if (detectors.trim()) spec.detectors = splitNames(detectors);
      if (reads.trim()) spec.reads = splitNames(reads);
      if (exposure.trim()) {
        spec.exposure_s = Number(exposure);
        if (!Number.isFinite(spec.exposure_s) || spec.exposure_s <= 0)
          throw Error('Exposure must be positive seconds.');
      }
      item = { item_type: 'plan', name: plan, args: [spec] };
    } else {
      const positional = JSON.parse(args),
        named = JSON.parse(kwargs);
      if (!Array.isArray(positional) || !named || Array.isArray(named) || typeof named !== 'object')
        throw Error('Arguments must be a JSON list and keyword arguments a JSON object.');
      item = { item_type: 'plan', name: plan, args: positional, kwargs: named };
    }
  } catch (error) {
    invalid = error.message;
  }
  async function queue() {
    if (!item || busy || !allowed.includes(plan)) return;
    if (
      !window.confirm(
        `Add ${plan} to the shared queue? Autostart may run it immediately.\n${JSON.stringify(item, null, 2)}`,
      )
    )
      return;
    setBusy(true);
    setNotice('Submitting…');
    try {
      const reply = await request('qserver-addQueueItem', { item, pos: 'back' });
      setNotice(
        reply.success
          ? `Queued ${plan} · ${reply.item?.item_uid || 'accepted'}`
          : reply.msg || 'QueueServer rejected the item.',
      );
    } catch (err) {
      setNotice(`${err.message} Check the queue before submitting again.`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2>Compose acquisition</h2>
      <fieldset disabled={busy}>
        <legend>QueueServer plan</legend>
        <label>
          Plan{' '}
          <select
            value={plan}
            onChange={(e) => {
              setPlan(e.target.value);
              setArgs('[]');
              setKwargs('{}');
              setNotice('');
            }}
          >
            {[...new Set([plan, ...allowed])].map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        {plan === 'acquire_from_spec' ? (
          <>
            <label>
              Sample name <input value={sample} onChange={(e) => setSample(e.target.value)} />
            </label>
            <label>
              Project <input value={project} onChange={(e) => setProject(e.target.value)} />
            </label>
            <label>
              Geometry{' '}
              <select value={geometry} onChange={(e) => setGeometry(e.target.value)}>
                <option>transmission</option>
                <option>reflection</option>
              </select>
            </label>
            <label>
              Exposure (s){' '}
              <input
                type="number"
                step="any"
                value={exposure}
                onChange={(e) => setExposure(e.target.value)}
              />
            </label>
            <label>
              Detectors (comma-separated){' '}
              <input
                value={detectors}
                placeholder="Worker defaults"
                onChange={(e) => setDetectors(e.target.value)}
              />
            </label>
            <label>
              Additional reads <input value={reads} onChange={(e) => setReads(e.target.value)} />
            </label>
            <SweepEditor axes={axes} setAxes={setAxes} />
            <label>
              Additional spec fields (JSON){' '}
              <textarea value={extra} onChange={(e) => setExtra(e.target.value)} />
            </label>
          </>
        ) : (
          <>
            <label>
              Arguments (JSON list){' '}
              <textarea value={args} onChange={(e) => setArgs(e.target.value)} />
            </label>
            <label>
              Keyword arguments (JSON object){' '}
              <textarea value={kwargs} onChange={(e) => setKwargs(e.target.value)} />
            </label>
          </>
        )}
      </fieldset>
      <h3>Queue item preview</h3>
      <pre>{invalid || JSON.stringify(item, null, 2)}</pre>
      <button
        disabled={busy || !item || !state?.connected || !allowed.includes(plan)}
        onClick={queue}
      >
        Add acquisition to queue
      </button>
      <output role="status">
        {notice ||
          (!allowed.includes(plan) && 'Waiting for this plan in the worker’s allowed list.')}
      </output>
    </section>
  );
}
