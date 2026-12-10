"""Browse only committed SMI publications, using the workstation user's catalog."""

from time import sleep

import science
from tiled.queries import Key


def _snapshots(scan, uid):
    """A revision is published only if it was once the active revision."""
    metadata = scan.metadata
    if metadata.get('source_uid') != uid or metadata.get('source_catalog') != 'smi/migration':
        return []
    snapshots = [metadata]
    if len(scan) > 1:
        history = sorted(scan.metadata_revisions[:], key=lambda r: r['revision_number'], reverse=True)
        snapshots.extend(entry['attributes']['metadata'] for entry in history)
    seen = set()
    published = []
    for snapshot in snapshots:
        revision = snapshot.get('active_revision')
        if revision and revision not in seen and snapshot.get('source_uid') == uid:
            published.append(snapshot)
            seen.add(revision)
    return published


def revisions(catalog, uid):
    processed = catalog.parent['processed']
    rows = []
    matches = processed.search_deep(Key('source_uid') == uid, max_depth=2)
    for i, (path, scan) in enumerate(matches.items()):
        if i:
            sleep(0.1)
        if path[-1] == uid:
            for meta in _snapshots(scan, uid):
                rows.append(dict(group=list(path[:-1]), revision=meta['active_revision'], timestamp=meta['upload_timestamp']))
    return sorted(rows, key=lambda row: row['timestamp'], reverse=True)


def products(catalog, uid, group, revision, frame):
    if not isinstance(group, list) or len(group) > 1:
        raise ValueError('Invalid processed group')
    group = [science.key(part) for part in group]
    scan = catalog.parent[('processed', *group, uid)]
    meta = next((m for m in _snapshots(scan, uid) if m['active_revision'] == revision), None)
    if meta is None:
        raise ValueError('Revision was not published for this scan')
    node = scan[revision]
    keys = list(node)
    frames = node['per_frame_iq', 'I'].shape[0] if 'per_frame_iq' in keys else 0
    if frame is not None and (type(frame) is not int or not 0 <= frame < frames):
        raise ValueError('Frame outside this revision')
    iq = node['merged_iq' if frame is None else 'per_frame_iq']
    q = iq['q'].read()
    curves = {k: dict(x=q, y=iq[k].read(slice=frame)) for k in ('I', 'saxs_I', 'waxs_I') if k in iq}
    maps = {}
    if frame is None:
        datasets = [('q / chi', node['merged_qchi'])] if 'merged_qchi' in keys else []
    else:
        datasets = node['per_frame_qchi'].items() if 'per_frame_qchi' in keys else []
    for name, ds in datasets:
        intensity = ds['intensity'].read(slice=frame)
        maps[name] = science.image_data(intensity.T, ds['q'].read(), ds['chi'].read())
    return dict(curves=curves, maps=maps, derived={}, frames=frames, products=keys, metadata=dict(meta))
