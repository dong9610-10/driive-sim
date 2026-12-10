// Conservative, provisional intersection grouping. Missing OSM layer tags cannot prove a junction
// is at grade; inferred signals stay opt-in until the current data is refreshed and reviewed.
const PUBLIC_ROAD = new Set(['primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street']);
const MAJOR = new Set(['primary', 'secondary', 'tertiary']);
const LINK_LIMIT = 40, GROUP_DIAMETER = 80, EXCLUSION = 120;

function incident(world, node) {
  return node.edges.map(id => world.edges[id]).filter(e => e && PUBLIC_ROAD.has(e.kind));
}
function compatible(edges) {
  // Never infer a junction where known tags indicate an elevated or underground road.
  return !edges.some(e => (e.osmBridge && e.osmBridge !== 'no') ||
    (e.osmTunnel && e.osmTunnel !== 'no') || (e.osmLayer != null && Number(e.osmLayer) !== 0));
}
function distinctAxes(node, edges) {
  const bearings = edges.map(edge => {
    const p = edge.a === node.id ? edge.pts[1] : edge.pts.at(-2);
    return p && Math.atan2(p[1] - node.y, p[0] - node.x);
  }).filter(Number.isFinite);
  return bearings.some((a, i) => bearings.some((b, j) => i < j && Math.abs(Math.sin(a - b)) > 0.57));
}

// Group all exterior approaches against the same major-road axis for both planning and phases.
export function groupApproaches(world, members) {
  const inside = new Set(members), raw = [];
  for (const id of members) {
    const node = world.nodes[id];
    for (const edgeId of node.edges) {
      const edge = world.edges[edgeId];
      if (!edge || inside.has(edge.a === id ? edge.b : edge.a)) continue;
      const far = edge.a === id ? edge.pts[1] : edge.pts.at(-2);
      if (!far) continue;
      const deg = ((Math.atan2(far[1] - node.y, far[0] - node.x) * 180 / Math.PI) % 180 + 180) % 180;
      raw.push({nodeId: id, edgeId, deg, inbound: !edge.oneway || edge.b === id,
        rank: ({primary: 3, secondary: 2, tertiary: 1})[edge.kind] ?? 0, length: edge.length});
    }
  }
  if (!raw.length) return [];
  const axis = [...raw].sort((a, b) => b.rank - a.rank || b.length - a.length || a.edgeId - b.edgeId)[0].deg;
  return raw.map(({nodeId, edgeId, deg, inbound}) => {
    const d = Math.abs(deg - axis), gap = Math.min(d, 180 - d);
    return {nodeId, edgeId, group: gap < 45 ? 0 : 1, inbound};
  });
}

/** Groups nearby graph-connected intersection nodes, not arbitrary adjacent intersections. */
export function intersectionClusters(world) {
  const eligible = new Set();
  for (const n of world.nodes) {
    const edges = incident(world, n);
    if (edges.length >= 3 && distinctAxes(n, edges) && compatible(edges)) eligible.add(n.id);
  }
  const clusters = [], visited = new Set();
  for (const node of world.nodes) {
    if (!eligible.has(node.id) || visited.has(node.id)) continue;
    const members = [node.id]; visited.add(node.id);
    for (let i = 0; i < members.length; i++) {
      const current = world.nodes[members[i]];
      for (const edge of incident(world, current)) {
        if (edge.length > LINK_LIMIT) continue;
        const other = edge.a === current.id ? edge.b : edge.a;
        if (!eligible.has(other) || visited.has(other)) continue;
        const target = world.nodes[other];
        if (members.some(id => Math.hypot(world.nodes[id].x - target.x, world.nodes[id].y - target.y) > GROUP_DIAMETER)) continue;
        visited.add(other); members.push(other);
      }
    }
    members.sort((a, b) => a - b);
    clusters.push(members);
  }
  return clusters;
}

/** Proposals only; no inferred signal is active unless the simulation opts in. */
export function planAdditionalSignals(world) {
  const proposals = [];
  for (const members of intersectionClusters(world)) {
    const nodes = members.map(id => world.nodes[id]);
    const memberSet = new Set(members);
    const approaches = nodes.flatMap(n => incident(world, n).filter(e => !memberSet.has(e.a === n.id ? e.b : e.a)));
    const major = approaches.filter(e => MAJOR.has(e.kind));
    if (major.length < 2 || !nodes.some(n => distinctAxes(n, incident(world, n).filter(e => MAJOR.has(e.kind))))) continue;
    const groups = new Set(groupApproaches(world, members).filter(a => a.inbound).map(a => a.group));
    if (groups.size < 2) continue;
    const x = nodes.reduce((s, n) => s + n.x, 0) / nodes.length;
    const y = nodes.reduce((s, n) => s + n.y, 0) / nodes.length;
    const nearestCrossing = Math.min(Infinity, ...(world.crossings ?? []).map(p => Math.hypot(p[0] - x, p[1] - y)));
    if (nearestCrossing > 40 || (world.signals ?? []).some(p =>
      nodes.some(n => Math.hypot(p[0] - n.x, p[1] - n.y) < EXCLUSION))) continue;
    proposals.push({nodeId: members[0], nodes: members, x, y, major: major.length, nearestCrossing});
  }
  proposals.sort((a, b) => b.major - a.major || a.nearestCrossing - b.nearestCrossing || a.nodeId - b.nodeId);
  const selected = [];
  for (const p of proposals) if (!selected.some(q => p.nodes.some(a => q.nodes.some(b =>
    Math.hypot(world.nodes[a].x - world.nodes[b].x, world.nodes[a].y - world.nodes[b].y) < EXCLUSION)))) selected.push(p);
  return selected;
}
