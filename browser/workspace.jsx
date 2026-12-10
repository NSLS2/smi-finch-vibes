import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Database,
  FileText,
  ChartLine,
  SlidersHorizontal,
  ScanLine,
  Grid2X2,
  Settings2,
  Layers,
  Download,
  ListChecks,
  ListVideo,
  BookOpen,
  Aperture,
} from 'lucide-react';
import { createRoot } from 'react-dom/client';
import FinchHeader from 'finch-header';
import { DerivedLogbook } from './logbook';
import { CatalogActivity, ErrorText, request, Select, Table, Tree, useData, useLive } from './ui';
import { Baselines, Collection, Explore, Export, TiledExport, Published, Primary, Process } from './analysis';

const Acquire = BEAMLINE_BUILD ? require('./acquire/app').default : null;

const pages = [
  ['Tiled catalog', Database],
  ['Derived logbook', BookOpen],
  ['Metadata', FileText],
  ['Primary', ChartLine],
  ['Baseline / Config', SlidersHorizontal],
  ['Explore', ScanLine],
  ['Grid', Grid2X2],
  ['Process', Settings2],
  ['Published reductions', ChartLine],
  ['Collection', Layers],
  ['Export', Download],
  ...(BEAMLINE_BUILD ? [['QueueServer', ListVideo], ['Acquire', Aperture]] : []),
];

function Catalog({ search, setSearch, uids, select, locked, rev, user, catalogPage, flyout }) {
  const cycles = useData('cycles', {});
  const { result, error, loading } = useData(search.ready ? 'search' : null, search, rev);
  const [type, setType] = useState('anywhere'),
    [field, setField] = useState('sample_name'),
    [value, setValue] = useState('');
  const [find, setFind] = useState(''),
    [all, setAll] = useState(false),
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
  const visibleRows = (result?.rows || []).filter((row) =>
    Object.values(row).some((v) => String(v).toLowerCase().includes(find.toLowerCase())),
  );
  const additional = visibleRows.map((row) => row.uid).filter((uid) => !uids.includes(uid));
  const controls = (
    <fieldset disabled={locked}>
      <legend>Search catalog</legend>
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
      <details open>
        <summary>
          Scope · {[cycle || 'All cycles', proposal, project].filter(Boolean).join(' › ')}
        </summary>
        <label>
          Cycle{' '}
          <select value={cycle} onChange={(e) => scope('cycle', e.target.value)}>
            <option value="">All cycles</option>
            {cycles.result?.options.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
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
        {proposal && (
          <select
            aria-label="Filter project"
            value={project}
            onChange={(e) => scope('project_name', e.target.value)}
          >
            <option value="">Choose project…</option>
            {projects.result?.map((p) => (
              <option key={p.value} value={p.value}>
                {p.value} ({p.count})
              </option>
            ))}
          </select>
        )}
        <ErrorText value={failure || cycles.error || props.error || projects.error} />
      </details>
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
          disabled={!result?.total || limit < 1 || limit > 32}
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
  const results = (
    <section className="scan-results" aria-label="Scan results" id="scan-results">
      <h3>Scan results</h3>
      <ErrorText value={error} />
      <p role="status" className={loading ? 'working' : ''}>
        {loading
          ? 'Searching catalog…'
          : result
            ? `${result.total} runs`
            : error
              ? 'Search unavailable'
              : 'Loading scope…'}{' '}
        · page {search.page + 1}
      </p>
      <button disabled={locked || !search.page} onClick={() => setSearch({ ...search, page: 0 })}>
        First
      </button>
      <button
        disabled={locked || !search.page}
        onClick={() => setSearch({ ...search, page: search.page - 1 })}
      >
        Previous
      </button>
      <button
        disabled={locked || !result || (search.page + 1) * 25 >= result.total}
        onClick={() => setSearch({ ...search, page: search.page + 1 })}
      >
        Next
      </button>
      <button
        disabled={locked || !result || (search.page + 1) * 25 >= result.total}
        onClick={() => setSearch({ ...search, page: Math.ceil(result.total / 25) - 1 })}
      >
        Last
      </button>
      <label>
        Find on this page{' '}
        <input type="search" value={find} onChange={(e) => setFind(e.target.value)} />
      </label>
      <div className="list-selection" aria-label="Scan selection">
        <button
          disabled={locked || !additional.length}
          title="Add every visible scan on this page to the selection"
          onClick={() => select([...uids, ...additional])}
        >
          Select all shown
        </button>
        <button disabled={locked || !uids.length} onClick={() => select([])}>
          Unselect all
        </button>
        <small aria-live="polite">{uids.length} selected</small>
      </div>
      <ul>
        {visibleRows.map((r) => (
          <li key={r.uid}>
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
      </ul>
    </section>
  );
  return (
    <>
      <div className="catalog catalog-page" hidden={!catalogPage} aria-label="Scan catalog">
        {controls}
        {catalogPage && results}
      </div>
      {!catalogPage && flyout && createPortal(results, flyout)}
    </>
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

function Workspace({ lock }) {
  const [page, setPage] = useState('Tiled catalog'),
    [inspect, showInspector] = useState(false);
  const catalogPage = page === 'Tiled catalog';
  const [drawer, setDrawer] = useState(null),
    [flyout, setFlyout] = useState(null);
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
    dismiss();
  }, [page]);
  useEffect(() => {
    if (catalogPage) return;
    const region = dock.current;
    // The scan rows are portaled from Catalog. Use the actual DOM boundary so
    // crossing from the tile into those rows is still inside the hover region.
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
  }, [catalogPage]);
  useEffect(() => {
    if (!drawer) return;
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
  function changePage(p) {
    setPage(p);
    if (p !== 'Explore') setLive(false);
  }
  return (
    <>
      <FinchHeader
        title="SMI Browser"
        pageTitle="12-ID · NSLS-II"
        logoUrl=""
        rightSlot={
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
        <p role="status">
          {job.label}: {job.state} {job.stage} {job.total ? `${job.current}/${job.total}` : ''}{' '}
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
        </p>
      )}
      <ErrorText value={failure || session.error || meta.error || data.error} />
      <div className="workspace">
        <div className="workspace-sidebar">
          <nav className="page-rail" aria-label="Workspace pages">
            <h2>Workspace</h2>
            {pages.map(([p, Icon]) => (
              <button
                key={p}
                aria-current={p === page ? 'page' : undefined}
                onClick={() => changePage(p)}
              >
                <Icon size={18} aria-hidden="true" />
                {p}
                {p === 'Published reductions' && publications.result?.length > 0 && ` (${publications.result.length})`}
              </button>
            ))}
          </nav>
          <div
            ref={dock}
            className="scan-dock"
            onBlur={(e) => {
              if (drawer === 'pinned' && !e.currentTarget.contains(e.relatedTarget)) dismiss();
            }}
          >
            <button
              className="scans-tile"
              ref={trigger}
              aria-controls={catalogPage ? 'scan-results' : 'scans-flyout'}
              aria-expanded={catalogPage || Boolean(drawer)}
              onClick={() => {
                cancelLeave();
                if (catalogPage)
                  document.getElementById('scan-results')?.scrollIntoView({ block: 'nearest' });
                else setDrawer((prev) => (prev === 'pinned' ? null : 'pinned'));
              }}
            >
              <ListChecks aria-hidden="true" />
              <b>Scans</b>
              <span>{uids.length} selected</span>
              {uid && (
                <small title={uid}>
                  {meta.result?.metadata?.start?.scan_id != null
                    ? `#${meta.result.metadata.start.scan_id}`
                    : uid.slice(0, 8)}{' '}
                  {meta.result?.metadata?.start?.sample_name}
                </small>
              )}
            </button>
            <div id="scans-flyout" className="scan-flyout catalog" hidden={catalogPage || !drawer}>
              <div className="actions">
                <button onClick={() => changePage('Tiled catalog')}>Edit catalog search</button>
                <button onClick={() => dismiss(true)}>Close</button>
              </div>
              <div ref={setFlyout} />
            </div>
          </div>
        </div>
        <main>
          <h2>{page}</h2>
          <Catalog
            catalogPage={catalogPage}
            flyout={flyout}
            user={session.result?.user}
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
          {!catalogPage && !['QueueServer', 'Derived logbook', 'Acquire'].includes(page) && uid && (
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
          {BEAMLINE_BUILD && page === 'Acquire' ? <Acquire /> : page === 'Derived logbook' ? (
            <DerivedLogbook key={sessionRev} revision={revision} />
          ) : BEAMLINE_BUILD && page === 'QueueServer' ? (
            <iframe title="Live Finch QueueServer controls" src="/qserver" className="qserver-frame" />
          ) : catalogPage ? null : page === 'Collection' ? (
            <Collection items={items} setItems={setItems} rev={revision} notify={notify} />
          ) : !uid ? (
            <p>Select a scan from the catalog.</p>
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
        </main>
        {inspect && (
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
      <h1>SMI Browser</h1>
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
