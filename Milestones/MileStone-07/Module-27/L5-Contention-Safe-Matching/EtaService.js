import { nodes, out } from "./cityRoadGraph.js";
import { distance } from "./spatial.js";
import { route, seconds } from "./routing.js";
import { PriorityQueue } from "./priorityQueue.js";
import { EtaBatch } from "./etaBatch.js";

export class EtaService extends EtaBatch {
  astar(start, end, state, stats) {
    const queue = new PriorityQueue(),
      best = new Map([[start, 0]]),
      via = new Map();
    const lower = (id) => (distance(nodes[id], nodes[end]) * 3.6) / 90;
    queue.push({ id: start, time: 0, priority: lower(start) });
    while (queue.items.length) {
      const { id, time } = queue.pop();
      if (time !== best.get(id)) continue;
      stats.visited++;
      if (stats.trace.length < 100) stats.trace.push(id);
      if (id === end) {
        const ids = [];
        for (let v = end; v !== start; ) {
          const edge = via.get(v);
          ids.push(edge.id);
          v = edge.from;
        }
        return route(ids.reverse());
      }
      for (const edge of out[id]) {
        stats.examined++;
        const next = time + seconds(edge, state);
        if (next < (best.get(edge.to) ?? Infinity)) {
          best.set(edge.to, next);
          via.set(edge.to, edge);
          queue.push({
            id: edge.to,
            time: next,
            priority: next + lower(edge.to),
          });
        }
      }
    }
  }

  reusable(entry, state, now) {
    return (
      !!entry &&
      entry.version === state.version &&
      entry.phase === state.phase &&
      entry.until > now &&
      entry.path.segments.every((id) => !state.closed.has(id))
    );
  }
}
