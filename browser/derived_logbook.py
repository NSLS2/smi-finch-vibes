"""Read task and product records from the signed-in user's smi/derived catalog."""

from math import prod
from reprlib import repr as short_repr

import httpx

from science import key


PAGE_SIZE = 25
ARRAY_VALUES = 256


def parameter_summary(parameters):
    if not isinstance(parameters, dict):
        return '' if parameters is None else short_repr(parameters)
    # Show the submitted plan or transfer route before less identifying options.
    first = [k for k in ('plan_name', 'source', 'dest', 'volume') if k in parameters]
    keys = first + [k for k in parameters if k not in first]
    parts = [f'{k}={short_repr(parameters[k])}' for k in keys[:4]]
    if len(keys) > 4:
        parts.append(f'+{len(keys) - 4} more')
    return ' · '.join(parts)


def browse(catalog, path, page):
    if not isinstance(path, list) or type(page) is not int or page < 0:
        raise ValueError('Invalid logbook path or page')
    parts = tuple(key(part) for part in path)
    try:
        node = catalog.parent[('derived', *parts)]
        if not parts or node.structure_family in ('container', 'composite'):
            listing = node if parts else node.sort(('', -1))  # reverse catalog insertion order
            start = page * PAGE_SIZE
            items = listing.items()[start:start + PAGE_SIZE + 1]
            rows = []
            for name, child in items[:PAGE_SIZE]:
                meta = child.metadata
                attrs = {**meta, **(meta.get('attrs') or {})}
                rows.append(dict(key=name, family=child.structure_family,
                                 title=attrs.get('task_name') or attrs.get('product_type') or name,
                                 product=attrs.get('product_type'),
                                 kind=attrs.get('record_type') or child.structure_family,
                                 driver=attrs.get('driver_name'),
                                 parameters=parameter_summary(attrs.get('parameters')),
                                 duration=attrs.get('run_time_seconds'),
                                 time=attrs.get('ended') or attrs.get('started') or attrs.get('queued'),
                                 sample=attrs.get('sample_name'), state=attrs.get('exit_state')))
            detail = dict(rows=rows, more=len(items) > PAGE_SIZE)
        elif node.structure_family == 'array':
            detail = array_page(node, page)
        else:
            detail = {'note': f'Value viewer unavailable for {node.structure_family.value}.'}
        if parts:
            detail.update(metadata=dict(node.metadata), specs=[s.name for s in node.specs],
                          family=node.structure_family, title=node.metadata.get('product_type') or
                          node.metadata.get('task_name') or parts[-1])
        return detail
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code in (401, 403):
            raise ValueError('Your Tiled session cannot read this logbook entry. Check your Tiled sign-in and access to smi/derived.') from None
        raise


def array_page(node, page):
    """Keep small arrays intact; show larger arrays one last-axis segment at a time."""
    shape = node.shape
    if prod(shape) <= ARRAY_VALUES:
        if page:
            raise ValueError('Page outside this array')
        selection, region, more = None, 'All values', False
    else:
        segments = (shape[-1] + ARRAY_VALUES - 1) // ARRAY_VALUES
        pages = prod(shape[:-1]) * segments
        if page >= pages:
            raise ValueError('Page outside this array')
        row, segment = divmod(page, segments)
        indices = []
        for size in reversed(shape[:-1]):
            row, index = divmod(row, size)
            indices.append(index)
        start = segment * ARRAY_VALUES
        stop = min(start + ARRAY_VALUES, shape[-1])
        prefix = tuple(reversed(indices))
        selection = (*prefix, slice(start, stop))
        region = ', '.join([*map(str, prefix), f'{start}:{stop}'])
        more = page + 1 < pages
    return dict(shape=shape, dims=node.structure().dims, dtype=str(node.dtype), region=region,
                values=node.read(slice=selection), more=more)
