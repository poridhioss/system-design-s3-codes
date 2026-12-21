import { out, incoming, roads } from "./cityRoadGraph.js";
import { PriorityQueue } from "./priorityQueue.js";
export function counters() {
  return { visited: 0, examined: 0, trace: [] };
}
export function seconds(edge, state) {
  if (state.closed.has(edge.id)) return Infinity;
  return (edge.meters * 3.6) / (state.speed[edge.id] ?? edge.speed);
}
export function route(ids) {
  return {
    segments: ids,
    meters: ids.reduce((sum, id) => sum + roads[id].meters, 0),
  };
}
// Forward Dijkstra is the reference. Reverse traversal keeps each original road cost.
export function dijkstra(start, targets, state, stats, reverse = false) {
  const queue = new PriorityQueue(),
    cost = new Map([[start, 0]]),
    via = new Map(),
    remaining = new Set(targets),
    result = new Map();
  queue.push({ id: start, priority: 0 });
  while (remaining.size && queue.items.length) {
    const { id, priority } = queue.pop();
    if (priority !== cost.get(id)) continue;
    stats.visited++;
    if (stats.trace.length < 100) stats.trace.push(id);
    if (remaining.delete(id)) {
      const ids = [];
      let cursor = id;
      while (cursor !== start) {
        const edge = via.get(cursor);
        ids.push(edge.id);
        cursor = reverse ? edge.to : edge.from;
      }
      result.set(id, route(reverse ? ids : ids.reverse()));
      if (!remaining.size) break;
    }
    for (const edge of (reverse ? incoming : out)[id]) {
      stats.examined++;
      const next = reverse ? edge.from : edge.to;
      const value = priority + seconds(edge, state);
      if (value < (cost.get(next) ?? Infinity)) {
        cost.set(next, value);
        via.set(next, edge);
        queue.push({ id: next, priority: value });
      }
    }
  }
  return result;
}
export function describe(path, state) {
  const ids = path.segments;
  const live = ids.filter((id) => Object.hasOwn(state.speed, id)).length;
  return {
    routeDistanceM: path.meters,
    segments: ids,
    etaSeconds: +ids
      .reduce((s, id) => s + seconds(roads[id], state), 0)
      .toFixed(3),
    trafficSource:
      live === 0 ? "baseline" : live === ids.length ? "live" : "mixed",
  };
}
