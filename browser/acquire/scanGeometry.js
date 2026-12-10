// Inverse of camera.click_delta: a target is at the beam when the piezo reaches its XY.
export function project(scope, target) {
  if (!scope?.matrix || !scope.center || !target) return null;
  const [[a, b], [c, d]] = scope.matrix;
  if (!Number.isFinite(a * d - b * c) || a * d === b * c || !scope.center.every(Number.isFinite))
    return null;
  const { piezo_x, piezo_y, piezo_chi, stage_chi } = scope.pose;
  if (![piezo_x, piezo_y, piezo_chi, stage_chi, ...target].every(Number.isFinite)) return null;
  const angle = ((piezo_chi + stage_chi) * Math.PI) / 180;
  const dx = piezo_x - target[0],
    dy = piezo_y - target[1];
  const u = Math.cos(angle) * dx - Math.sin(angle) * dy,
    v = Math.sin(angle) * dx + Math.cos(angle) * dy;
  return scope.matrix.map(([a, b], i) => scope.center[i] + a * u + b * v);
}

export function scanDraft(mode, center, width, height, nx, ny, detectors, limit, sample) {
  if (mode === 'Sample points' && !sample)
    throw Error('Check the samples to measure in the Redis list.');
  if (center?.length !== 2 || !center.every(Number.isFinite))
    throw Error('Select a sample or click a scan center on the image.');
  if (!detectors.length) throw Error('Choose at least one detector.');
  if (mode === 'Sample points') {
    const [x, y] = center;
    return {
      n: 1,
      x0: x,
      x1: x,
      y0: y,
      y1: y,
      cols: 1,
      rows: 1,
      item: {
        item_type: 'plan',
        name: 'count',
        args: [detectors],
        kwargs: { num: 1, md: { sample_name: sample.name } },
      },
    };
  }
  const grid = mode === 'Grid',
    vertical = mode === 'Line Y';
  if (!(Number.isFinite(width) && width > 0) || (grid && !(Number.isFinite(height) && height > 0)))
    throw Error('Enter positive scan spans.');
  const n = grid ? nx * ny : nx;
  if (!Number.isInteger(nx) || nx < 2 || (grid && (!Number.isInteger(ny) || ny < 2)) || n > limit)
    throw Error(`Use at least two points per scanned axis, up to ${limit} points total.`);
  const [x, y] = center,
    hx = vertical ? 0 : width / 2,
    hy = grid ? height / 2 : vertical ? width / 2 : 0;
  const x0 = x - hx,
    x1 = x + hx,
    y0 = y - hy,
    y1 = y + hy;
  const args = grid
    ? [detectors, 'sample_piezo_y', y0, y1, ny, 'sample_piezo_x', x0, x1, nx]
    : [detectors, 'sample_piezo_x', x0, x1, 'sample_piezo_y', y0, y1];
  const kwargs = grid ? {} : { num: nx };
  if (sample) kwargs.md = { sample_name: sample.name };
  return {
    n,
    x0,
    x1,
    y0,
    y1,
    cols: vertical ? 1 : nx,
    rows: grid ? ny : vertical ? nx : 1,
    item: { item_type: 'plan', name: grid ? 'grid_scan' : 'scan', args, kwargs },
  };
}
