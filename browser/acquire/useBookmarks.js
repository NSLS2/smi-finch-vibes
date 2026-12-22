import { useEffect, useState } from 'react';

// Search the whole magazine locally. Read one bounded page at a time, only on
// entry, manual refresh or completion of a bookmark command (never per keystroke).
export function useBookmarks(request, command) {
  const [revision, refresh] = useState(0);
  const [result, setResult] = useState({});
  const finished =
    command?.plan === 'edit_sample_bookmark' && command.state === 'finished' ? command.tag : null;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult({});
    async function load() {
      let first = true,
        missing = 0;
      async function pages(holder) {
        const rows = [];
        let offset = 0,
          page;
        do {
          if (!first) await new Promise((resolve) => setTimeout(resolve, 100));
          signal.throwIfAborted();
          first = false;
          const query = new URLSearchParams({ offset });
          if (holder) query.set('holder', holder);
          page = await (await request(`bookmarks?${query}`, signal)).json();
          rows.push(...page.rows);
          missing += page.missing || 0;
          offset += page.page_size;
        } while (offset < page.total);
        return { ...page, rows };
      }
      const magazine = await pages();
      const samples = [];
      for (const holder of magazine.rows) {
        if (!holder.count) continue;
        const page = await pages(holder.id);
        samples.push(
          ...page.rows.map((s) => ({ ...s, holder_id: holder.id, holder: holder.name })),
        );
      }
      if (!signal.aborted)
        setResult({
          holders: magazine.rows,
          samples,
          missing,
          mounted: magazine.mounted,
          active: magazine.active,
        });
    }
    load().catch((err) => {
      if (!signal.aborted) setResult({ error: err.message });
    });
    return () => controller.abort();
  }, [request, revision, finished]);
  return { ...result, refresh: () => refresh((v) => v + 1) };
}
