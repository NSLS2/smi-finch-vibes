import React, { useEffect, useState } from 'react';
import { request } from '../ui';
import ScanBuilder from './ScanBuilder';

export function Experiment({ state, draftSample, openAddItem }) {
  const [sample, setSample] = useState(''), [project, setProject] = useState('');
  const [bookmark, setBookmark] = useState(null);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const canQueue = state?.connected && state.capabilities?.plans.includes('acquire_from_spec');

  useEffect(() => {
    if (!draftSample) return;
    setSample(draftSample.name);
    setProject(draftSample.md?.project_name || '');
    setBookmark(draftSample);
    setNotice('');
  }, [draftSample]);

  async function queue(item) {
    if (!item || busy || !canQueue) return;
    if (!window.confirm(`Add ${item.name} to the shared queue? Autostart may run it immediately.\n${JSON.stringify(item, null, 2)}`)) return;
    setBusy(true);
    setNotice('Submitting…');
    try {
      const reply = await request('qserver-addQueueItem', { item, pos: 'back' });
      setNotice(reply.success ? `Queued ${item.name} · ${reply.item?.item_uid || 'accepted'}`
        : reply.msg || 'QueueServer rejected the item.');
    } catch (err) {
      setNotice(`${err.message} Check the queue before submitting again.`);
    } finally {
      setBusy(false);
    }
  }
  return <section>
    <p>Entering a single worker plan? <button onClick={openAddItem}>Open QueueServer → Add Item</button></p>
    <fieldset disabled={busy}>
      <legend>Compose acquisition</legend>
      <label>Sample name <input value={sample} onChange={e => { setSample(e.target.value); setBookmark(null); }} /></label>
      <label>Project <input value={project} onChange={e => setProject(e.target.value)} /></label>
      {bookmark && <small>Bookmark: {bookmark.name} · {bookmark.holder}. This draft labels the acquisition; it does not recall the position.</small>}
    </fieldset>
    <ScanBuilder {...{ sample, project, bookmark, queue, busy, canQueue }} />
    <output role="status">{notice || (!canQueue && 'Waiting for acquire_from_spec in the worker’s allowed list.')}</output>
  </section>;
}
