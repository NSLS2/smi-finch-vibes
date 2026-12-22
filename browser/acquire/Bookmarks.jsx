import React, { useState } from 'react';

function HolderOptions({ holders }) {
  return holders.map((h) => (
    <option key={h.id} value={h.id}>
      {h.name}
    </option>
  ));
}

function SampleEditor({ sample, holders, mounted, disabled, submit }) {
  const [name, setName] = useState(sample.name);
  const [destination, setDestination] = useState(sample.holder_id);
  const [notes, setNotes] = useState(sample.md.notes || '');
  const [project, setProject] = useState(sample.md.project_name || '');
  const [priority, setPriority] = useState(sample.md.priority ?? '');
  const [xyz, setXYZ] = useState(
    ['piezo_x', 'piezo_y', 'piezo_z'].map((k) => sample.nominal?.[k] ?? ''),
  );
  const transfer = destination !== sample.holder_id;
  const invalidPriority =
    priority !== '' && (!/^-?\d+$/.test(priority) || Math.abs(Number(priority)) > 1000000);
  return (
    <fieldset disabled={disabled}>
      <legend>Edit {sample.name}</legend>
      <label>
        Name
        <input value={name} maxLength={128} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Holder
        <select value={destination} onChange={(e) => setDestination(e.target.value)}>
          <HolderOptions holders={holders} />
        </select>
      </label>
      <label>
        Project
        <input value={project} maxLength={2000} onChange={(e) => setProject(e.target.value)} />
      </label>
      <label>
        Notes
        <textarea value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <label>
        Priority
        <input
          type="number"
          min="-1000000"
          max="1000000"
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
        />
      </label>
      {transfer && (
        <small>
          Reassignment captures the current stage position. The destination must be recorded as
          mounted and the sample must have no refined position.
        </small>
      )}
      <button
        disabled={
          !name.trim() ||
          invalidPriority ||
          (transfer && (destination !== mounted || !!sample.refined))
        }
        onClick={() => {
          if (
            transfer &&
            !window.confirm(
              `Verify ${name} is physically at the current position on the mounted destination. Reassign and capture that position?`,
            )
          )
            return;
          const md = {
            notes,
            project_name: project,
            priority: priority === '' ? null : Number(priority),
          };
          if (
            !transfer &&
            name === sample.name &&
            (priority !== '' || sample.md.priority == null)
          ) {
            if (priority === '') delete md.priority;
            submit('metadata', { md });
          } else submit('edit', { name, destination, md });
        }}
      >
        Save changes
      </button>
      <details>
        <summary>Stored position and metadata</summary>
        <pre>
          {JSON.stringify(
            { nominal: sample.nominal, refined: sample.refined, metadata: sample.md },
            null,
            2,
          )}
        </pre>
        {sample.nominal?.frame === 'lab' && !sample.refined && (
          <>
            {['X', 'Y', 'Z'].map((label, i) => (
              <label key={label}>
                Nominal piezo {label} (µm)
                <input
                  type="number"
                  step="any"
                  value={xyz[i]}
                  onChange={(e) => setXYZ(xyz.map((v, j) => (j === i ? e.target.value : v)))}
                />
              </label>
            ))}
            <button
              disabled={!xyz.every((x) => x !== '' && Number.isFinite(Number(x)))}
              onClick={() => {
                if (
                  window.confirm(
                    `Save nominal XYZ ${xyz.join(', ')} µm for ${sample.name}? This changes the target for future recalls; it does not move the stage.`,
                  )
                )
                  submit('position', { xyz: xyz.map(Number) });
              }}
            >
              Save nominal XYZ (no move)
            </button>
          </>
        )}
      </details>
      <button
        disabled={!!sample.refined || sample.holder_id !== mounted}
        onClick={() => {
          if (
            window.confirm(
              `Replace the nominal position of ${sample.name} with current stage readbacks?`,
            )
          )
            submit('assign');
        }}
      >
        Replace position with current readbacks
      </button>
      <button onClick={() => submit('active')}>Set active intent (no move)</button>
    </fieldset>
  );
}

function recallBlocker(state, sample, mounted, blocked) {
  if (!state?.bookmarks_enabled || !state.bookmark_goto_max_um)
    return 'Launch with --bookmarks and --bookmark-goto-max-um to enable recall.';
  if (!state.connected || !state.idle || blocked)
    return state.idle_blocker || 'Waiting for an idle, connected worker.';
  if (!state.capabilities?.plans.includes('load_sample'))
    return 'Worker does not allow load_sample.';
  if (sample.holder_id !== mounted) return 'Only the recorded mounted holder can move.';
  const pose = sample.refined || sample.nominal;
  if (
    pose?.frame !== 'lab' ||
    !['piezo_x', 'piezo_y', 'piezo_z'].every((k) => Number.isFinite(pose[k]))
  )
    return 'A complete lab-frame XYZ position is required.';
  return '';
}

export default function Bookmarks({ request, state, bookmarks, experiment, camera, notify }) {
  const {
    samples = [],
    holders = [],
    selected,
    select,
    marked,
    setMarked,
    mounted,
    active,
  } = bookmarks;
  const [filter, setFilter] = useState(''),
    [field, setField] = useState('All fields');
  const [holder, setHolder] = useState(''),
    [group, setGroup] = useState(false);
  const [limit, setLimit] = useState(40),
    [action, setAction] = useState('');
  const [newName, setNewName] = useState(''),
    [copyName, setCopyName] = useState('');
  const [target, setTarget] = useState('');
  const [sending, setSending] = useState(false),
    [notice, setNotice] = useState('');
  const current = samples.find((s) => s.id === selected?.id);
  const fresh = !!current && current.updated === selected.updated;
  const targetId = target || selected?.holder_id || mounted || holders[0]?.id || '';
  const command = state?.command;
  const blocked =
    sending ||
    !state?.connected ||
    !state.idle ||
    ['sending', 'accepted', 'unknown'].includes(command?.state);
  const editable =
    !blocked &&
    state?.bookmarks_enabled &&
    state.capabilities?.plans.includes('edit_sample_bookmark');
  const why = fresh
    ? recallBlocker(state, current, mounted, blocked)
    : 'Reselect the current bookmark before moving.';
  const terms = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const ranked = samples
    .map((s) => {
      const fields = {
        Name: s.name,
        Holder: s.holder,
        Notes: s.md.notes,
        Project: s.md.project_name,
        Priority: s.md.priority,
        ID: s.id,
      };
      const text = (
        field === 'All fields' ? Object.values(fields).join(' ') : String(fields[field] ?? '')
      ).toLowerCase();
      return {
        s,
        match: (!holder || s.holder_id === holder) && terms.every((term) => text.includes(term)),
      };
    })
    .sort(
      (a, b) =>
        Number(b.match) - Number(a.match) ||
        (group &&
          (a.s.holder.localeCompare(b.s.holder) || a.s.holder_id.localeCompare(b.s.holder_id))) ||
        a.s.name.localeCompare(b.s.name),
    );
  function choose(s) {
    select(s);
    setAction('');
    setCopyName(`${s.name} copy`);
    setNotice('');
  }
  async function send(spec) {
    setSending(true);
    try {
      const reply = await (await request('bookmark', undefined, 'POST', spec)).json();
      const message = `${spec.op}: ${reply.state} · ${reply.message || reply.uid || reply.tag || ''}`;
      setNotice(message);
      if (spec.op === 'goto') notify(`${selected.name} · ${message}`);
    } catch (err) {
      setNotice(err.message);
      if (spec.op === 'goto') notify(err.message);
    } finally {
      setSending(false);
    }
  }
  function submit(op, extra = {}) {
    if (fresh)
      send({
        op,
        holder_id: selected.holder_id,
        sample_id: selected.id,
        updated: selected.updated,
        ...extra,
      });
  }
  return (
    <section className="bookmark-layout">
      <h2>Sample bookmarks</h2>
      <label>
        Search samples
        <input
          type="search"
          value={filter}
          placeholder="Name, notes, project…"
          onChange={(e) => {
            setFilter(e.target.value);
            setLimit(40);
          }}
        />
      </label>
      <div className="bookmark-filters">
        <label>
          Search in
          <select
            value={field}
            onChange={(e) => {
              setField(e.target.value);
              setLimit(40);
            }}
          >
            {['All fields', 'Name', 'Notes', 'Project', 'Holder', 'Priority', 'ID'].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          Holder
          <select
            value={holder}
            onChange={(e) => {
              setHolder(e.target.value);
              setLimit(40);
            }}
          >
            <option value="">All holders</option>
            <HolderOptions holders={holders} />
          </select>
        </label>
      </div>
      <label className="bookmark-check">
        <input type="checkbox" checked={group} onChange={(e) => setGroup(e.target.checked)} />
        Group by holder
      </label>
      <button onClick={bookmarks.refresh}>Refresh records</button>
      <small role="status">
        {bookmarks.error ||
          (!bookmarks.samples
            ? 'Loading magazine…'
            : `${ranked.filter((r) => r.match).length} matching · ${samples.length} samples`)}
        {bookmarks.missing > 0 && ` · ${bookmarks.missing} missing records`}
      </small>
      <small>Click a name for actions. Check samples for camera scans.</small>
      <ul className="bookmark-list" aria-label="Sample bookmarks">
        {ranked.slice(0, limit).map(({ s, match }, i) => (
          <React.Fragment key={s.id}>
            {group &&
              (ranked[i - 1]?.s.holder_id !== s.holder_id || ranked[i - 1]?.match !== match) && (
                <li>
                  <strong>{s.holder}</strong>
                </li>
              )}
            <li className={match ? '' : 'bookmark-nonmatch'}>
              <input
                type="checkbox"
                aria-label={`Mark ${s.name} for camera scans`}
                checked={marked.some((m) => m.id === s.id)}
                onChange={(e) =>
                  setMarked(e.target.checked ? [...marked, s] : marked.filter((m) => m.id !== s.id))
                }
              />
              <button
                className="scan"
                aria-pressed={s.id === selected?.id}
                onClick={() => choose(s)}
              >
                <b>{s.name}</b>
                {s.id === active && ' · active'}
                <small>
                  {s.holder}
                  {s.md.project_name && ` · ${s.md.project_name}`}
                </small>
              </button>
            </li>
          </React.Fragment>
        ))}
      </ul>
      {ranked.length > limit && (
        <button onClick={() => setLimit(limit + 40)}>Show more samples</button>
      )}
      {marked.length > 0 && (
        <button onClick={() => setMarked([])}>Clear {marked.length} camera marks</button>
      )}
      {selected && (
        <section className="bookmark-detail">
          <h3>{selected.name}</h3>
          <small>
            {selected.holder} · {selected.id}
          </small>
          {selected.md.notes && <p>{selected.md.notes}</p>}
          {!fresh && (
            <p role="status">Record changed or unavailable. Refresh and select it again.</p>
          )}
          <div className="actions">
            <button disabled={!fresh} onClick={() => setAction(action === 'edit' ? '' : 'edit')}>
              Edit
            </button>
            <button disabled={!fresh || !editable} onClick={() => setAction('duplicate')}>
              Duplicate
            </button>
            <button
              disabled={!fresh || !editable}
              onClick={() => {
                if (
                  window.confirm(
                    `Remove ${selected.name} from ${selected.holder}? This deletes the shared sample bookmark.`,
                  )
                )
                  submit('remove');
              }}
            >
              Remove
            </button>
            <button disabled={!fresh} onClick={() => experiment(current)}>
              Queue in Experiment…
            </button>
            <button
              disabled={!!why}
              onClick={() => {
                if (
                  !window.confirm(
                    `Move piezo XYZ now to ${selected.name} on ${selected.holder}? Maximum step: ${state.bookmark_goto_max_um} µm per axis.`,
                  )
                )
                  return;
                camera();
                submit('goto');
              }}
            >
              Move to now…
            </button>
          </div>
          {why && <small>{why}</small>}
          {action === 'edit' && (
            <SampleEditor
              key={`${selected.id}:${selected.updated}`}
              sample={selected}
              holders={holders}
              mounted={mounted}
              disabled={!fresh || !editable}
              submit={submit}
            />
          )}
          {action === 'duplicate' && (
            <fieldset>
              <legend>Duplicate bookmark</legend>
              <label>
                New name
                <input
                  value={copyName}
                  maxLength={128}
                  onChange={(e) => setCopyName(e.target.value)}
                />
              </label>
              <small>
                Copies the stored position and properties, without scan or alignment history.
              </small>
              <button
                disabled={!fresh || !editable || !copyName.trim()}
                onClick={() => submit('duplicate', { name: copyName })}
              >
                Create duplicate
              </button>
            </fieldset>
          )}
        </section>
      )}
      <details>
        <summary>Create sample or manage holders</summary>
        <label>
          Target holder
          <select value={targetId} onChange={(e) => setTarget(e.target.value)}>
            <HolderOptions holders={holders} />
          </select>
        </label>
        <small>
          Recorded mounted holder:{' '}
          {holders.find((h) => h.id === mounted)?.name || mounted || 'none'}
        </small>
        <button
          disabled={!editable || !targetId || targetId === mounted}
          onClick={() => {
            if (
              window.confirm(
                'Have you physically verified the selected holder is mounted? This changes the shared mount record.',
              )
            )
              send({ op: 'record_mount', holder_id: targetId, previous: mounted });
          }}
        >
          Record verified mount (no motion)
        </button>
        <label>
          New name
          <input value={newName} maxLength={128} onChange={(e) => setNewName(e.target.value)} />
        </label>
        <button
          disabled={!editable || !newName.trim() || !targetId}
          onClick={() => send({ op: 'capture', holder_id: targetId, name: newName })}
        >
          Capture new sample here
        </button>
        <button
          disabled={!editable || !newName.trim()}
          onClick={() => send({ op: 'holder', name: newName })}
        >
          Create holder
        </button>
      </details>
      {!state?.bookmarks_enabled ? (
        <small>Browsing only. Launch with --bookmarks to enable edits.</small>
      ) : (
        !state.capabilities?.plans.includes('edit_sample_bookmark') && (
          <small>Bookmark edits are unavailable on this worker.</small>
        )
      )}
      <output role="status">{notice}</output>
      {['edit_sample_bookmark', 'load_sample'].includes(command?.plan) && (
        <small role="status">
          {command.value}: {command.state} {command.outcome} {command.message}
        </small>
      )}
    </section>
  );
}
