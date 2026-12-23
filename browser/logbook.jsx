import React, { useEffect, useRef, useState } from 'react';
import { ErrorText, request, useData } from './ui';

function EntryList({ visible, open }) {
  const [rows, setRows] = useState([]);
  const [nextPage, setNextPage] = useState(0);
  const [requested, setRequested] = useState(0);
  const [error, setError] = useState('');
  const scroller = useRef(null);
  const moreButton = useRef(null);

  useEffect(() => {
    if (!visible || requested === null) return;
    const controller = new AbortController();
    setError('');
    request('derived-logbook', { path: [], page: requested }, controller.signal)
      .then((batch) => {
        if (controller.signal.aborted) return;
        setRows((current) => {
          // A new entry at the head can shift the boundary between two pages.
          const seen = new Set(current.map((row) => row.key));
          return [...current, ...batch.rows.filter((row) => !seen.has(row.key))];
        });
        setNextPage(batch.more ? requested + 1 : null);
        setRequested(null);
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(e.message);
          setRequested(null);
        }
      });
    return () => controller.abort();
  }, [requested, visible]);

  useEffect(() => {
    if (!visible || !moreButton.current || requested !== null || error || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setRequested(nextPage);
    }, { root: scroller.current, rootMargin: '0px 0px 80px' });
    observer.observe(moreButton.current);
    return () => observer.disconnect();
  }, [visible, requested, nextPage, error]);

  return <div hidden={!visible}>
    <p>Newest entries first. Scroll for older entries or select one for its full record.</p>
    <div ref={scroller} className="logbook-scroll">
      {rows.length > 0 && <table>
        <caption>Logbook entries</caption>
        <thead><tr>{['Task / entry', 'Driver', 'Task parameters', 'Time', 'Duration', 'Type', 'Sample', 'Exit state'].map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row.key}>
          <td><button onClick={() => open(row.key)}>{row.title === row.key ? 'View entry' : row.title}</button></td>
          <td>{row.driver || '—'}</td><td title={row.parameters}>{row.parameters || '—'}</td>
          <td>{row.time ?? '—'}</td><td>{row.duration != null ? `${row.duration} s` : '—'}</td>
          <td>{row.product ? `${row.kind}: ${row.product}` : row.kind}</td>
          <td title={row.sample}>{row.sample || '—'}</td><td>{row.state || '—'}</td>
        </tr>)}</tbody>
      </table>}
      {nextPage !== null && <button ref={moreButton} disabled={requested !== null} onClick={() => setRequested(nextPage)}>
        {requested !== null ? 'Reading smi/derived…' : error ? 'Retry loading entries' : 'Load more entries'}
      </button>}
      <ErrorText value={error} />
      {nextPage === null && <p>{rows.length ? 'End of logbook.' : 'No logbook entries.'}</p>}
    </div>
  </div>;
}

export function DerivedLogbook({ revision }) {
  // Keep the page at each level so Back returns to the same set of entries.
  const [trail, setTrail] = useState([{ key: 'smi/derived', page: 0 }]);
  const path = trail.slice(1).map((part) => part.key);
  const current = trail[trail.length - 1];
  const atRoot = path.length === 0;
  const { result, loading, error } = useData(atRoot ? null : 'derived-logbook', { path, page: current.page }, revision);
  function open(key) {
    setTrail([...trail, { key, page: 0 }]);
  }
  function turn(delta) {
    setTrail([...trail.slice(0, -1), { ...current, page: current.page + delta }]);
  }
  return <section className="derived-logbook" aria-label="Derived logbook">
    <nav aria-label="Logbook location">
      {trail.map(({ key }, i) => <React.Fragment key={i}>
        {i > 0 && <span aria-hidden="true"> / </span>}
        {i === trail.length - 1 ? <strong>{key}</strong> :
          <button onClick={() => setTrail(trail.slice(0, i + 1))}>{key}</button>}
      </React.Fragment>)}
    </nav>
    <EntryList key={revision} visible={atRoot} open={open} />
    {loading && <p role="status">Reading smi/derived…</p>}
    <ErrorText value={error} />
    {result && <>
      {!atRoot && <>
        <h3>{result.title}</h3>
        <p>{[result.family, ...result.specs].join(' · ')}</p>
        <h3>Recorded metadata</h3>
        <pre>{JSON.stringify(result.metadata, null, 2)}</pre>
      </>}
      {!atRoot && result.rows?.length > 0 && <>
        <h3>Stored variables and children</h3>
        <ul>{result.rows.map((row) => <li key={row.key}>
          <button onClick={() => open(row.key)}>{row.key}</button> {row.family}
        </li>)}</ul>
      </>}
      {'values' in result && <>
        <h3>Stored values</h3>
        <p>{result.dtype} · shape {JSON.stringify(result.shape)} · {result.region}</p>
        {result.dims && <p>Dimensions: {result.dims.join(', ')}</p>}
        <pre>{JSON.stringify(result.values, null, 2)}</pre>
      </>}
      {result.note && <p>{result.note}</p>}
    </>}
    {(current.page > 0 || result?.more) && <div className="actions">
      <button disabled={!current.page} onClick={() => turn(-1)}>Previous page</button>
      <span>Page {current.page + 1}</span>
      <button disabled={!result?.more} onClick={() => turn(1)}>Next page</button>
    </div>}
  </section>;
}
