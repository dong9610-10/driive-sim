// Join multipolygon member ways by OSM node IDs. Never close a broken chain by
// drawing a straight line across missing members.
function rings(parts) {
  const pending = parts.map(part => [...part]), result = [];
  while (pending.length) {
    const path = pending.pop();
    while (path[0] !== path.at(-1)) {
      const end = path.at(-1);
      const i = pending.findIndex(p => p[0] === end || p.at(-1) === end);
      if (i < 0) return null;
      const [p] = pending.splice(i, 1);
      if (p[0] !== end) p.reverse();
      path.push(...p.slice(1));
    }
    if (path.length < 4) return null;
    result.push(path);
  }
  return result;
}

function contains(ring, [x, y]) {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [a, b] = ring[i - 1], [c, d] = ring[i];
    if ((b > y) !== (d > y) && x < a + (c - a) * (y - b) / (d - b)) inside = !inside;
  }
  return inside;
}

export function waterFeatures(elements, project) {
  const nodes = new Map(elements.filter(e => e.type === 'node').map(e => [e.id, e]));
  const ways = new Map(elements.filter(e => e.type === 'way').map(e => [e.id, e]));
  const tags = e => Object.fromEntries(['natural', 'water', 'waterway'].filter(k => e.tags?.[k]).map(k => [k, e.tags[k]]));
  const isWater = e => e.tags?.natural === 'water' || ['river', 'riverbank', 'stream', 'canal', 'ditch', 'drain'].includes(e.tags?.waterway);
  const coords = ids => ids?.every(id => nodes.has(id)) ? ids.map(id => {
    const n = nodes.get(id);
    return project(n.lat, n.lon);
  }) : null;
  const features = [], consumed = new Set();
  for (const e of elements) {
    if (e.type !== 'relation' || e.tags?.type !== 'multipolygon' || !isWater(e)) continue;
    if (e.members.some(m => m.type !== 'way' || !ways.get(m.ref)?.nodes?.length)) continue;
    const join = role => rings(e.members.filter(m => role === 'outer' ? !m.role || m.role === role : m.role === role)
      .map(m => ways.get(m.ref).nodes))?.map(coords);
    const outer = join('outer'), inner = join('inner');
    if (!outer?.length || !inner || [...outer, ...inner].some(r => !r)) continue;
    const holesByOuter = outer.map(() => []);
    for (const hole of inner) {
      const index = outer.findIndex(ring => contains(ring, hole[0]));
      if (index >= 0) holesByOuter[index].push(hole);
    }
    if (holesByOuter.flat().length !== inner.length) continue;
    outer.forEach((ring, i) => features.push({id: `relation/${e.id}/${i}`, tags: tags(e), ring, holes: holesByOuter[i]}));
    for (const m of e.members) consumed.add(m.ref);
  }
  for (const way of ways.values()) {
    if (consumed.has(way.id) || !isWater(way)) continue;
    const pts = coords(way.nodes);
    if (!pts || pts.length < 2) continue;
    const area = way.nodes[0] === way.nodes.at(-1) && pts.length >= 4 &&
      (way.tags?.natural === 'water' || way.tags?.waterway === 'riverbank');
    features.push({id: `way/${way.id}`, tags: tags(way), ...(area ? {ring: pts, holes: []} : {line: pts})});
  }
  return features;
}
