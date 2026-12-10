// Distances are in map metres. The same sampler is used to validate and apply a patch.
function ringSample(ring, x, y) {
  let inside = false, nearest = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    nearest = Math.min(nearest, (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2);
    if ((ay > y) !== (by > y) && x < ax + dx * (y - ay) / dy) inside = !inside;
  }
  return {inside, nearest};
}

export function inWaterArea({ring, holes}, x, y) {
  return ringSample(ring, x, y).inside && !holes.some(hole => ringSample(hole, x, y).inside);
}

export function prepareWaterPatch(patch) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of patch.ring) {
    minX = Math.min(x, minX); maxX = Math.max(x, maxX);
    minY = Math.min(y, minY); maxY = Math.max(y, maxY);
  }
  const b = patch.band;
  return {...patch, bounds: {minX: minX-b, minY: minY-b, maxX: maxX+b, maxY: maxY+b}};
}

export function sampleWaterPatch(patch, x, y, original) {
  const b = patch.bounds;
  if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) return original;
  const outer = ringSample(patch.ring, x, y);
  let {inside, nearest} = outer;
  for (const hole of patch.holes) {
    const h = ringSample(hole, x, y);
    if (h.inside) inside = false;
    nearest = Math.min(nearest, h.nearest);
  }
  const distance = Math.sqrt(nearest);
  const t = Math.min(1, distance / (inside ? 3 : patch.band));
  const blend = t * t * (3 - 2 * t);
  return patch.level + blend * (inside ? -0.5 : original - patch.level);
}
