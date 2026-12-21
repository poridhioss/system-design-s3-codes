import { nodes, roads, xy } from "./cityRoadGraph.js";
function project(p, a, b) {
  const [x, y] = xy(p),
    [sx, sy] = xy(a),
    [ex, ey] = xy(b);
  const dx = ex - sx,
    dy = ey - sy,
    len = Math.hypot(dx, dy);
  const along = Math.max(
    0,
    Math.min(len, ((x - sx) * dx + (y - sy) * dy) / len),
  );
  return {
    along,
    gap: Math.hypot(x - sx - (along * dx) / len, y - sy - (along * dy) / len),
  };
}
export function match(a, b) {
  if (
    !a ||
    a.driverId !== b.driverId ||
    a.sessionId !== b.sessionId ||
    a.city !== b.city ||
    a.seq >= b.seq ||
    a.status === "offline" ||
    b.status === "offline"
  )
    return;
  const dt = (b.timestampMs - a.timestampMs) / 1000;
  if (dt <= 0 || dt > 12 || b.speedKmh < 2 || b.speedKmh > 90) return;
  const candidates = [];
  for (const edge of Object.values(roads)) {
    const from = nodes[edge.from],
      to = nodes[edge.to];
    const p = project(a, from, to),
      q = project(b, from, to);
    const travel = q.along - p.along;
    if (Math.max(p.gap, q.gap) <= 15 && travel >= 4 && travel <= 25 * dt + 3)
      candidates.push({ id: edge.id, error: p.gap + q.gap });
  }
  candidates.sort((a, b) => a.error - b.error);
  if (
    candidates.length &&
    (!candidates[1] || candidates[1].error - candidates[0].error > 4)
  )
    return candidates[0].id;
}
export class Matcher {
  previous = new Map();
  samples = new Map();
  observe(p, now) {
    const before = this.previous.get(p.driverId);
    this.previous.set(p.driverId, p);
    if (this.previous.size > 256)
      this.previous.delete(this.previous.keys().next().value);
    const segmentId = match(before, p);
    if (!segmentId) return;
    const group = this.samples.get(segmentId) ?? new Map();
    this.samples.set(segmentId, group);
    group.delete(p.driverId);
    group.set(p.driverId, p);
    for (const [id, row] of group)
      if (now - row.timestampMs >= 10000 || group.size > 31) group.delete(id);
    if (group.size < 3) return;
    const speeds = [...group.values()]
      .map((r) => r.speedKmh)
      .sort((a, b) => a - b);
    const mid = Math.floor(speeds.length / 2);
    return {
      segmentId,
      speedKmh: (speeds[mid] + speeds[(speeds.length - 1) >> 1]) / 2,
      timestampMs: p.timestampMs,
    };
  }
}
