import React, { useEffect, useMemo, useRef, useState } from 'react';
import WorkspaceModes from '../WorkspaceModes';
import { createRoot } from 'react-dom/client';
import FinchHeader from 'finch-header';
import {
  ScanLine,
  FileText,
  ChartLine,
  SlidersHorizontal,
  Grid2X2,
  Settings2,
  Layers,
  Download,
  ListVideo,
  BookOpen,
  Aperture,
  Camera,
} from 'lucide-react';
import { DerivedLogbook } from './logbook';
import { CatalogActivity, ErrorText, request, Select, Table, Tree, useData, useLive } from './ui';
import { Baselines, Collection, Explore, Export, TiledExport, Published, Primary, Process } from './analysis';

const Acquire = BEAMLINE_BUILD ? require('./acquire/app').default : null;

const pages = [
  ['Explore', ScanLine],
  ['Derived logbook', BookOpen],
  ['Metadata', FileText],
  ['Primary', ChartLine],
  ['Baseline / Config', SlidersHorizontal],
  ['Grid', Grid2X2],
  ['Process', Settings2],
  ['Published reductions', ChartLine],
  ['Collection', Layers],
  ['Export', Download],
];
const controls = BEAMLINE_BUILD ? [['QueueServer', ListVideo], ['Experiment', Aperture], ['Camera', Camera]] : [];

function Catalog({ search, setSearch, uids, select, locked, rev, session }) {
  const user = session.result?.user;
  const cycles = useData('cycles', {});
  const [type, setType] = useState('anywhere'),
    [field, setField] = useState('sample_name'),
    [value, setValue] = useState('');
  const [all, setAll] = useState(false),
    [limit, setLimit] = useState(25),
    [estimate, setEstimate] = useState(''),
    [suggestions, setSuggestions] = useState([]),
    [failure, setFailure] = useState('');
  const [counting, setCounting] = useState(false);
  const proposal = search.filters.find((f) => f[1] === 'data_session')?.[2];
  const cycle = search.filters.find((f) => f[1] === 'cycle')?.[2] || '';
  const project = search.filters.find((f) => f[1] === 'project_name')?.[2] || '';
  useEffect(() => setSuggestions([]), [field, type, search]);
  const props = useData(
    user && search.ready ? 'proposals' : null,
    { cycle, all, facility: cycles.result?.facility },
    user,
  );
  const projects = useData(proposal ? 'projects' : null, { session: proposal, cycle }, user);
  useEffect(() => {
    if (search.ready || (!cycles.result && !cycles.error)) return;
    const saved = sessionStorage.getItem('smi.cycle');
    const initial =
      saved === '' || cycles.result?.options.includes(saved) ? saved : cycles.result?.current;
    filters(initial ? [['exact', 'cycle', initial]] : []);
  }, [cycles.result, cycles.error, search.ready]);
  useEffect(() => {
    setEstimate('');
    setCounting(false);
    if (!value.trim() || !search.ready) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setCounting(true);
      return request(
        'count',
        { filters: [...search.filters, [type, field, value.trim()]] },
        controller.signal,
      )
        .then((n) => {
          if (!controller.signal.aborted) setEstimate(`${n} matching runs`);
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setCounting(false);
        });
    }, 650);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [value, field, type, search]);
  function filters(next) {
    setSearch({ ready: true, page: 0, filters: next });
  }
  function scope(key, value) {
    const levels = ['cycle', 'data_session', 'project_name'];
    const replaced = levels.slice(levels.indexOf(key));
    const next = search.filters.filter((f) => !replaced.includes(f[1]));
    if (key === 'cycle') sessionStorage.setItem('smi.cycle', value);
    filters(value ? [...next, ['exact', key, value]] : next);
  }
  function append(t, k, v) {
    if (v.trim()) filters([...search.filters, [t, k, v.trim()]]);
  }
  const controls = (
    <fieldset disabled={locked}>
      <legend>Search catalog</legend>
      <div className="primary-filters">
        <label>
          Cycle
          <select value={cycle} onChange={(e) => scope('cycle', e.target.value)}>
            <option value="">All cycles</option>
            {cycles.result?.options.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          Proposal
          <select
            aria-label="Filter proposal"
            value={proposal || ''}
            onChange={(e) => scope('data_session', e.target.value)}
          >
            <option value="">All accessible scans</option>
            {props.result?.map((p) => (
              <option key={p.session} value={p.session}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Project
          <select
            aria-label="Filter project"
            disabled={!proposal}
            value={project}
            onChange={(e) => scope('project_name', e.target.value)}
          >
            <option value="">{proposal ? 'All projects' : 'Select a proposal first'}</option>
            {projects.result?.map((p) => (
              <option key={p.value} value={p.value}>
                {p.value} ({p.count})
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        <input
          type="checkbox"
          disabled={!cycle}
          checked={all}
          onChange={(e) => setAll(e.target.checked)}
        />
        List all SMI proposals in cycle
      </label>
      {cycles.result?.facility === false && (
        <small>Facility directory unavailable; listing proposals from Tiled.</small>
      )}
      <ErrorText value={failure || cycles.error || props.error || projects.error} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          append(type, field, value);
          setValue('');
        }}
      >
        <details className="match-options">
          <summary>Match options · {type === 'anywhere' ? 'all fields' : type}</summary>
          <Select
            label="Match"
            value={type}
            set={setType}
            options={['anywhere', 'like', 'contains', 'exact']}
          />
          {type !== 'anywhere' && (
            <label>
              Metadata field{' '}
              <input required value={field} onChange={(e) => setField(e.target.value)} />
            </label>
          )}
        </details>
        <input
          required
          aria-label="Search value"
          placeholder="Search runs…"
          list="smi-values"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button>Search</button>
        {type !== 'anywhere' && (
          <button
            type="button"
            onClick={async () => {
              try {
                setSuggestions(await request('suggest', { field, filters: search.filters }));
              } catch (e) {
                setFailure(e.message);
              }
            }}
          >
            Suggest values
          </button>
        )}
        <datalist id="smi-values">
          {suggestions.map((v) => (
            <option key={v.value} value={v.value} />
          ))}
        </datalist>
      </form>
      {counting ? (
        <small role="status" className="working">
          Counting matching scans…
        </small>
      ) : (
        estimate && <small>{estimate}</small>
      )}
      {search.filters.length > 0 && (
        <details>
          <summary>Active filters ({search.filters.length})</summary>
          {search.filters.map(([t, k, v], i) => (
            <button
              key={i}
              onClick={() =>
                ['cycle', 'project_name', 'data_session'].includes(k)
                  ? scope(k, '')
                  : filters(search.filters.filter((_, j) => i !== j))
              }
            >
              Remove {t === 'anywhere' ? 'text' : k}: {v} ×
            </button>
          ))}
          <button onClick={() => filters(cycle ? [['exact', 'cycle', cycle]] : [])}>
            Reset search within cycle
          </button>
        </details>
      )}
      <details>
        <summary>Batch selection</summary>
        <label>
          Batch limit{' '}
          <input
            type="number"
            min="1"
            max="32"
            value={limit}
            onChange={(e) => setLimit(+e.target.value)}
          />
        </label>
        <button
          disabled={!search.ready || limit < 1 || limit > 32}
          onClick={async () => {
            try {
              select(await request('matches', { filters: search.filters, limit }));
              setFailure('');
            } catch (e) {
              setFailure(e.message);
            }
          }}
        >
          Select newest matching scans
        </button>
      </details>
    </fieldset>
  );
  return (
    <div className="catalog">
      {controls}
      {search.ready && !session.loading && (
        <ScanResults
          key={JSON.stringify([search, user, rev])}
          filters={search.filters}
          uids={uids}
          select={select}
          locked={locked}
        />
      )}
    </div>
  );
}

const rowHeight = 40;
function ScanResults({ filters, uids, select, locked }) {
  const [rows, setRows] = useState([]),
    [total, setTotal] = useState(null);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const [find, setFind] = useState(''),
    [top, setTop] = useState(0);
  const cursor = useRef(0),
    pending = useRef(null),
    list = useRef(null);
  const seen = useRef(new Set());
  async function load() {
    if (pending.current || cursor.current === null) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError('');
    try {
      const page = cursor.current;
      const result = await request('search', { filters, page }, controller.signal);
      if (controller.signal.aborted) return;
      const added = result.rows.filter((row) => {
        if (seen.current.has(row.uid)) return false;
        seen.current.add(row.uid);
        return true;
      });
      setRows((previous) => [...previous, ...added]);
      setTotal(result.total);
      cursor.current = result.rows.length < 25 || (page + 1) * 25 >= result.total ? null : page + 1;
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message);
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setLoading(false);
      }
    }
  }
  useEffect(() => {
    load();
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, []); // The parent keys this list by query, identity and refresh revision.
  const visibleRows = useMemo(
    () =>
      find
        ? rows.filter((row) =>
            Object.values(row).some((value) =>
              String(value).toLowerCase().includes(find.toLowerCase()),
            ),
          )
        : rows,
    [find, rows],
  );
  const start = Math.max(0, Math.floor(top / rowHeight) - 4);
  // CSS caps the list at 480px (12 rows); overscan four rows on either side.
  const windowRows = visibleRows.slice(start, start + 20);
  const additional =
    visibleRows.length > 32
      ? []
      : visibleRows.map((row) => row.uid).filter((uid) => !uids.includes(uid));
  return (
    <section className="scan-results" aria-label="Scan results" id="scan-results">
      <h3>Scan results</h3>
      <ErrorText value={error} />
      <p role="status" className={loading ? 'working' : ''}>
        {total !== null && `${rows.length} of ${total} runs loaded`}
        {loading && ' Searching catalog…'}
      </p>
      <label>
        Find in loaded scans{' '}
        <input
          type="search"
          value={find}
          onChange={(e) => {
            list.current.scrollTop = 0;
            setTop(0);
            setFind(e.target.value);
          }}
        />
      </label>
      <div className="list-selection" aria-label="Scan selection">
        <button
          disabled={locked || !additional.length || additional.length + uids.length > 32}
          title="Add all matching loaded scans (32 selections maximum)"
          onClick={() => select([...uids, ...additional])}
        >
          Select all shown
        </button>
        <button disabled={locked || !uids.length} onClick={() => select([])}>
          Unselect all
        </button>
        <small aria-live="polite">{uids.length} selected</small>
      </div>
      <ul
        className="scan-window"
        ref={list}
        tabIndex={0}
        aria-label="Scrollable scans"
        onScroll={(e) => {
          const el = e.currentTarget;
          setTop(el.scrollTop);
          if (
            !locked &&
            !error &&
            !find &&
            el.scrollTop + el.clientHeight >= el.scrollHeight - rowHeight * 3
          )
            load();
        }}
      >
        <li aria-hidden="true" style={{ height: start * rowHeight }} />
        {windowRows.map((r, i) => (
          <li
            key={r.uid}
            aria-posinset={start + i + 1}
            aria-setsize={visibleRows.length}
            style={{ height: rowHeight }}
          >
            <input
              type="checkbox"
              aria-label={'Compare ' + r.scan_id}
              disabled={locked}
              checked={uids.includes(r.uid)}
              onChange={() =>
                select(uids.includes(r.uid) ? uids.filter((k) => k !== r.uid) : [...uids, r.uid])
              }
            />
            <button
              className="scan"
              title={[
                r.sample_name,
                r.plan_name,
                r.exit_status,
                r.data_session,
                r.detectors,
                r.time,
                r.uid,
              ]
                .filter(Boolean)
                .join(' · ')}
              disabled={locked}
              aria-pressed={uids.includes(r.uid)}
              onClick={() => select([r.uid])}
            >
              <b>#{r.scan_id}</b>
              <span>{r.sample_name}</span>
              <strong>{r.n_steps ?? '—'} pts</strong>
            </button>
          </li>
        ))}
        <li
          aria-hidden="true"
          style={{
            height: Math.max(0, visibleRows.length - start - windowRows.length) * rowHeight,
          }}
        />
      </ul>
      {cursor.current !== null && (
        <button disabled={locked || loading} onClick={load}>
          {error ? 'Retry' : 'Load more scans'}
        </button>
      )}
    </section>
  );
}

function Metadata({ uids, metadata, rev }) {
  const { result, error } = useData(uids.length > 1 ? 'metadata-list' : null, { uids }, rev);
  const [diff, setDiff] = useState(false);
  if (uids.length < 2) return <Tree name="Run documents" value={metadata} />;
  if (!result) return <p>{error || 'Loading comparison…'}</p>;
  function flatten(obj, prefix = '', out = {}) {
    for (const [k, v] of Object.entries(obj || {})) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, path, out);
      else out[path] = v;
    }
    return out;
  }
  const records = uids.map((u) => flatten(result[u])),
    keys = new Set(records.flatMap((r) => Object.keys(r)));
  return (
    <>
      <label>
        <input type="checkbox" checked={diff} onChange={(e) => setDiff(e.target.checked)} />
        Differing metadata only
      </label>
      <Table
        rows={[...keys]
          .filter((k) => !diff || new Set(records.map((r) => JSON.stringify(r[k]))).size > 1)
          .map((k) =>
            Object.fromEntries([['field', k], ...uids.map((u, i) => [u, records[i][k]])]),
          )}
      />
    </>
  );
}

function SidePanel({ id, label, defaultPinned = false, hidden, summary, children }) {
  const preference = `smi.${label}.pinned`;
  const [drawer, setDrawer] = useState(() =>
    (sessionStorage.getItem(preference) ?? (defaultPinned ? 'yes' : 'no')) === 'yes' ? 'pinned' : null,
  );
  const dock = useRef(null),
    trigger = useRef(null),
    leave = useRef(null);
  function cancelLeave() {
    clearTimeout(leave.current);
  }
  function dismiss(restore = false) {
    cancelLeave();
    setDrawer(null);
    if (restore) trigger.current?.focus();
  }
  useEffect(() => {
    const region = dock.current;
    const enter = (event) => {
      if (event.pointerType !== 'mouse') return;
      cancelLeave();
      setDrawer((prev) => prev || 'preview');
    };
    const exit = (event) => {
      if (event.pointerType !== 'mouse') return;
      cancelLeave();
      leave.current = setTimeout(
        () => setDrawer((prev) => (prev === 'preview' ? null : prev)),
        220,
      );
    };
    region.addEventListener('pointerenter', enter);
    region.addEventListener('pointerleave', exit);
    return () => {
      cancelLeave();
      region.removeEventListener('pointerenter', enter);
      region.removeEventListener('pointerleave', exit);
    };
  }, []);
  useEffect(() => {
    if (drawer !== 'preview') return;
    const outside = (e) => {
      if (!dock.current?.contains(e.target)) dismiss();
    };
    const escape = (e) => {
      if (e.key === 'Escape') dismiss(dock.current?.contains(document.activeElement));
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [drawer]);
  return (
    <div hidden={hidden} ref={dock} className={'scan-sidebar ' + (drawer || 'collapsed')}>
      <button className="scans-tile" ref={trigger} aria-controls={id} aria-expanded={Boolean(drawer)}
        onClick={() => {
          cancelLeave();
          sessionStorage.setItem(preference, drawer === 'pinned' ? 'no' : 'yes');
          setDrawer(drawer === 'pinned' ? null : 'pinned');
        }}>
        <b>{drawer === 'pinned' ? 'Collapse' : 'Pin'} {label}</b>
        {summary}
      </button>
      <div id={id} className="side-panel" hidden={!drawer}>{children}</div>
    </div>
  );
}

function Workspace({ lock }) {
  const [bookmarkSlot, setBookmarkSlot] = useState(null);
  const [page, setPage] = useState(() => BEAMLINE_BUILD && window.location.hash === '#experiment' ? 'Experiment' : 'Explore'),
    [inspect, showInspector] = useState(false);
  const [search, setSearch] = useState({ filters: [], page: 0 }),
    [uids, setUids] = useState([]),
    [choice, setStream] = useState('primary');
  const [frame, setFrame] = useState(0),
    [live, setLive] = useState(false),
    [revision, refresh] = useState(0),
    [sessionRev, setSessionRev] = useState(0);
  const [items, setItems] = useState([]),
    [failure, notify] = useState(''),
    [challenge, setChallenge] = useState(null),
    [job, setJob] = useState(null);
  const [masks, setMasks] = useState({});
  const [recipe, setRecipe] = useState({
    geometry: 'transmission',
    transmission: '{}',
    grazing: '{}',
  });
  const uid = uids[0];
  const session = useData('session', {}, sessionRev),
    meta = useData(uid ? 'metadata' : null, { uid }, revision);
  const streams = (meta.result?.streams || []).filter((s) => s !== 'baseline');
  const publications = useData(uid && session.result?.user ? 'published-revisions' : null, { uid }, revision);
  const stream = streams.includes(choice)
    ? choice
    : streams.includes('primary')
      ? 'primary'
      : streams[0];
  const needs = ['Primary', 'Explore', 'Grid'].includes(page);
  const sub = useLive(uid, live),
    fallback = live && (sub.fallback || stream !== 'primary');
  const liveRev = live ? `${revision}:${sub.tick}` : revision;
  const data = useData(
    needs && uid && stream ? 'scalars' : null,
    { uid, stream },
    liveRev,
    fallback ? 5000 : 0,
  );
  const latest = useData(
    live ? 'search' : null,
    { filters: search.filters, page: 0 },
    sub.newRuns,
    live && (sub.fallback || !uid) ? 10000 : 0,
  );
  useEffect(() => {
    let mounted = true;
    request('job')
      .then((j) => {
        if (mounted && j.state === 'running') setJob(j);
      })
      .catch((e) => {
        if (mounted) notify(e.message);
      });
    return () => {
      mounted = false;
    };
  }, []);
  useEffect(() => {
    const newest = latest.result?.rows[0]?.uid;
    if (live && newest && newest !== uid) {
      setUids([newest]);
      setFrame(0);
    }
  }, [latest.result, live]);
  function select(next) {
    if (next.length > 32) {
      notify('Select at most 32 scans');
      return;
    }
    setUids(next);
    setFrame(0);
  }
  function reset() {
    setUids([]);
    setItems([]);
    setMasks({});
    setRecipe({ geometry: 'transmission', transmission: '{}', grazing: '{}' });
    setSearch({ filters: [], page: 0 });
    setLive(false);
    setSessionRev((n) => n + 1);
    refresh((n) => n + 1);
  }
  useEffect(() => {
    if (job?.state !== 'running') return;
    let stopped = false,
      timer;
    async function poll() {
      try {
        const next = await request('job');
        if (stopped) return;
        setJob(next);
        if (next.state === 'running') timer = setTimeout(poll, 750);
        else {
          if (next.label === 'Sign in') {
            setChallenge(null);
            if (next.state === 'complete') reset();
          }
          if (next.label === 'Reduction' && next.state === 'complete') {
            const done = Array.isArray(next.result) ? next.result : next.result.done || [];
            if (next.result.stage && done.length)
              setItems((current) =>
                [
                  ...current,
                  ...done
                    .filter((u) => !current.some((i) => i.uid === u))
                    .map((uid) => ({ uid, label: uid, pin: false })),
                ].slice(0, 32),
              );
          }
          refresh((n) => n + 1);
        }
      } catch (e) {
        if (!stopped) {
          notify(e.message);
          timer = setTimeout(poll, 3000);
        }
      }
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [job?.state]);
  async function start(action, args) {
    notify('');
    try {
      const value = await request(action, args);
      if (action === 'login') setChallenge(value);
      setJob({ state: 'running', label: action });
    } catch (e) {
      notify(e.message);
    }
  }
  const control = controls.some(([name]) => name === page);
  const lastAnalysis = useRef('Explore');
  function changePage(p) {
    if (pages.some(([name]) => name === p)) lastAnalysis.current = p;
    setPage(p);
    if (p !== 'Explore') setLive(false);
  }
  return (
    <>
      <FinchHeader
        title="SMI Finch"
        logoUrl=""
        rightSlot={
          <>
            <WorkspaceModes current={control ? 'Control' : 'Analysis'}
              change={mode => changePage(mode === 'Control' ? 'QueueServer' : lastAnalysis.current)} />
            <div className="header-actions">
              <button className="refresh-data" onClick={() => refresh((n) => n + 1)}>
                Refresh data
              </button>
              <button aria-expanded={inspect} onClick={() => showInspector(!inspect)}>
                {inspect ? 'Hide' : 'Show'} inspector
              </button>
              {session.result && !session.result.user && !challenge && (
                <>
                  <span>Tiled sign-in required</span>
                  <button disabled={job?.state === 'running'} onClick={() => start('login', {})}>
                    Microsoft sign-in
                  </button>
                </>
              )}
              <details className="account">
                <summary>Session</summary>
                <div>
                  {session.result?.user && (
                    <>
                      <span>{session.result.user}</span>
                      <button
                        disabled={job?.state === 'running'}
                        onClick={async () => {
                          try {
                            await request('logout');
                            reset();
                          } catch (e) {
                            notify(e.message);
                          }
                        }}
                      >
                        Tiled logout
                      </button>
                    </>
                  )}
                  <button onClick={lock}>Lock workstation</button>
                </div>
              </details>
              <button
                disabled={!search.ready}
                onClick={() => {
                  setPage('Explore');
                  setLive(!live);
                }}
              >
                {live ? 'Stop following' : 'Follow newest scan'}
              </button>
            </div>
          </>
        }
      />
      <CatalogActivity />
      {challenge && (
        <p>
          Enter <b>{challenge.code}</b> at{' '}
          <a target="_blank" rel="noreferrer" href={challenge.url}>
            Microsoft sign-in
          </a>
          .
        </p>
      )}
      {job && (
        <div className="job-status" role="status">
          <strong>
            {job.label}: {job.state}
          </strong>{' '}
          {job.elapsed != null && <span>· {job.elapsed} s </span>}
          {job.state === 'running' && (
            <>
              <progress
                aria-label="Processing progress"
                max={job.total || 1}
                value={job.total ? job.current : undefined}
              />{' '}
              {job.cancelling ? 'Cancellation requested' : job.stage?.replaceAll('_', ' ')}{' '}
              {job.total > 0 &&
                `${job.current}/${job.total} (${Math.round((100 * job.current) / job.total)}%)`}
            </>
          )}
          {job.stages?.length > 0 && (
            <details>
              <summary>Processing stages</summary>
              {job.stages.map(({ stage, seconds }, i) => (
                <div key={i}>
                  {seconds} s · {stage.replaceAll('_', ' ')}
                </div>
              ))}
            </details>
          )}
          {job.error}
          {job.result?.export_error && (
            <ErrorText
              value={`Reduction finished; proposal export failed: ${job.result.export_error}`}
            />
          )}
          {job.result?.directory && <span> Wrote {job.result.directory}</span>}
          {job.result && typeof job.result === 'object' && !Array.isArray(job.result) && (
            <Tree name="Job outcomes" value={job.result} />
          )}
          {job.state === 'running' && (
            <button onClick={() => request('cancel').catch((e) => notify(e.message))}>
              Cancel job
            </button>
          )}
        </div>
      )}
      <ErrorText value={failure || session.error || meta.error || data.error} />
      <div className="workspace">
        <div className="workspace-rail">
        {BEAMLINE_BUILD && <div ref={setBookmarkSlot} />}
        <SidePanel id="scan-panel" label="scans" defaultPinned hidden={control || page === 'Derived logbook'} summary={<>
            <span>{uids.length} selected</span>
            {uid && (
              <small title={uid}>
                {meta.result?.metadata?.start?.scan_id != null
                  ? `#${meta.result.metadata.start.scan_id}`
                  : uid.slice(0, 8)}{' '}
                {meta.result?.metadata?.start?.sample_name}
              </small>
            )}
          </>}>
            <Catalog
              session={session}
              search={search}
              setSearch={(s) => {
                setSearch(s);
                select([]);
              }}
              uids={uids}
              select={select}
              locked={live}
              rev={revision}
            />
        </SidePanel>
        <nav className="page-rail" aria-label={control ? 'Control tools' : 'Analysis tools'}>
          {(control ? controls : pages).map(([name, Icon]) => (
            <button
              key={name}
              aria-current={page === name ? 'page' : undefined}
              onClick={() => changePage(name)}
            >
              <Icon size={18} aria-hidden="true" />
              {name}
              {name === 'Published reductions' && publications.result?.length > 0 && ` (${publications.result.length})`}
            </button>
          ))}
        </nav>
        </div>
        {BEAMLINE_BUILD && control ? <Acquire page={page} navigate={changePage} SidePanel={SidePanel} bookmarkSlot={bookmarkSlot} /> : <main>
          <h2>{page}</h2>
          {!control && page !== 'Derived logbook' && uid && (
            <p>
              {uid} · {uids.length} selected{' '}
              {streams.length > 0 && (
                <Select
                  label="Stream"
                  options={streams}
                  value={stream}
                  set={(s) => {
                    setStream(s);
                    setFrame(0);
                  }}
                />
              )}
            </p>
          )}
          {page === 'Derived logbook' ? (
            <DerivedLogbook key={sessionRev} revision={revision} />
          ) : page === 'Collection' ? (
            <Collection items={items} setItems={setItems} rev={revision} notify={notify} />
          ) : !uid ? (
            <p>Select a scan in the Scans panel.</p>
          ) : (
            <>
              {page === 'Metadata' && (
                <Metadata uids={uids} metadata={meta.result?.metadata || {}} rev={revision} />
              )}
              {page === 'Primary' && (
                <Primary
                  key={`${uid}/${stream}`}
                  columns={data.result?.columns || {}}
                  frame={frame}
                  setFrame={(index) => {
                    setFrame(index);
                    changePage('Explore');
                  }}
                  compare={uids.slice(1)}
                  stream={stream}
                  rev={revision}
                />
              )}
              {page === 'Baseline / Config' && <Baselines uids={uids} rev={revision} />}
              {['Explore', 'Grid'].includes(page) && (
                <Explore
                  key={`${uid}/${stream}`}
                  uids={uids}
                  columns={data.result?.columns || {}}
                  stream={stream}
                  images={data.result?.images || {}}
                  frame={frame}
                  setFrame={setFrame}
                  grid={page === 'Grid'}
                  live={live}
                  fallback={fallback}
                  setLive={setLive}
                  rev={liveRev}
                  start={start}
                  savedRois={data.result?.rois}
                  masks={masks}
                  setMasks={setMasks}
                  notify={notify}
                  updated={() => refresh((n) => n + 1)}
                />
              )}
              {page === 'Process' && (
                <Process
                  key={uid}
                  uids={uids}
                  rev={revision}
                  start={start}
                  masks={masks}
                  setMasks={setMasks}
                  stream={stream}
                  defaults={session.result?.defaults}
                  recipe={recipe}
                  setRecipe={setRecipe}
                  collectionUids={items.map((i) => i.uid)}
                  standards={session.result?.standards || {}}
                  notify={notify}
                  add={(u) => {
                    if (items.length >= 32 && !items.some((i) => i.uid === u)) {
                      notify(
                        'Collection is full (32 scans). Remove entries before adding another.',
                      );
                      return;
                    }
                    setItems((list) =>
                      list.some((i) => i.uid === u)
                        ? list
                        : [...list, { uid: u, label: u, pin: false }],
                    );
                    setPage('Collection');
                  }}
                />
              )}
              {page === 'Export' && (
                <>
                  {BEAMLINE_BUILD && <TiledExport uids={uids} start={start} rev={revision} busy={job?.state === 'running'} />}
                  <Export uids={uids} stream={stream} notify={notify} />
                </>
              )}
              {page === 'Published reductions' && (
                <Published key={uid} uid={uid} revisions={publications} signedIn={Boolean(session.result?.user)} />
              )}
            </>
          )}
        </main>}
        {inspect && !control && (
          <aside>
            <h2>Run inspector</h2>
            <code>{uid || 'No scan selected'}</code>
            {Object.entries(meta.result?.metadata || {}).map(([k, v]) => (
              <Tree key={uid + k} name={k} value={v} />
            ))}
          </aside>
        )}
      </div>
    </>
  );
}

function App() {
  const [unlocked, set] = useState(false),
    [password, pw] = useState(''),
    [error, fail] = useState('');
  useEffect(() => {
    if (sessionStorage.getItem('smi.local'))
      request('unlock')
        .then(() => set(true))
        .catch(() => sessionStorage.removeItem('smi.local'));
  }, []);
  if (unlocked)
    return (
      <Workspace
        lock={() => {
          sessionStorage.removeItem('smi.local');
          set(false);
        }}
      />
    );
  return (
    <main>
      <WorkspaceModes current="Analysis" />
      <h1>SMI Finch · Analysis</h1>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          sessionStorage.setItem('smi.local', password);
          try {
            await request('unlock');
            pw('');
            fail('');
            set(true);
          } catch (err) {
            sessionStorage.removeItem('smi.local');
            fail(err.message);
          }
        }}
      >
        <label>
          Workstation password{' '}
          <input type="password" required value={password} onChange={(e) => pw(e.target.value)} />
        </label>
        <button>Unlock</button>
        <ErrorText value={error} />
      </form>
    </main>
  );
}
createRoot(document.getElementById('root')).render(<App />);
