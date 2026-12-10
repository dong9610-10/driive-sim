// Propose locations only; the caller must coordinate rendering and traffic phases before enabling.
// Coordinates are map XY. Existing surveyed signal points remain untouched.
const MAJOR = new Set(['primary', 'secondary']);
const CROSSING_DISTANCE = 40;
const EXCLUSION_DISTANCE = 50;

export function planAdditionalSignals(world) {
  const existing = world.signals ?? [], crossings = world.crossings ?? [];
  const proposals = [];
  for (const node of world.nodes) {
    const edges = node.edges.map(id => world.edges[id]).filter(Boolean);
    const major = edges.filter(edge => MAJOR.has(edge.kind)).length;
    if (edges.length < 3 || major < 2) continue;
    const bearings = edges.map(edge => {
      const p = edge.a === node.id ? edge.pts[1] : edge.pts[edge.pts.length - 2];
      return p && Math.atan2(p[1] - node.y, p[0] - node.x);
    }).filter(Number.isFinite);
    // Distinct road directions rather than several short pieces of the same straight road.
    if (!bearings.some((a, i) => bearings.some((b, j) => i < j && Math.abs(Math.sin(a - b)) > 0.57))) continue;
    let nearestCrossing = Infinity;
    for (const p of crossings) nearestCrossing = Math.min(nearestCrossing, Math.hypot(p[0] - node.x, p[1] - node.y));
    if (nearestCrossing > CROSSING_DISTANCE) continue;
    if (existing.some(p => Math.hypot(p[0] - node.x, p[1] - node.y) < EXCLUSION_DISTANCE)) continue;
    proposals.push({nodeId: node.id, x: node.x, y: node.y, major, nearestCrossing});
  }
  proposals.sort((a, b) => b.major - a.major || a.nearestCrossing - b.nearestCrossing || a.nodeId - b.nodeId);
  const selected = [];
  for (const p of proposals) {
    if (!selected.some(q => Math.hypot(p.x - q.x, p.y - q.y) < EXCLUSION_DISTANCE)) selected.push(p);
  }
  return selected;
}
