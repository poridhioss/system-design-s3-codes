import { earth, distance, check, cell } from "./spatial.js";

export const origin = Object.freeze({
  city: "dhaka",
  lat: 23.7321,
  lon: 90.4263,
});
const unit = (earth * Math.PI) / 180;
const east = unit * Math.cos((origin.lat * Math.PI) / 180);
export function point(x, y) {
  return {
    city: "dhaka",
    lat: origin.lat + y / unit,
    lon: origin.lon + x / east,
  };
}
export function xy(p) {
  return [(p.lon - origin.lon) * east, (p.lat - origin.lat) * unit];
}

const coords = {
  X: [400, 500],
  S: [0, 0],
  A: [-300, 0],
  W: [-300, 900],
  E: [0, 900],
  B: [700, 0],
  J: [400, 0],
  M: [450, -300],
  P: [700, 20],
  Q: [400, 20],
  D: [-400, 0],
  F: [-500, 0],
};
export const tiles = {};
export const nodes = {},
  roads = {},
  out = {},
  incoming = {};
for (const [id, [x, y]] of Object.entries(coords)) {
  const tile = x < 0 ? "west" : "east";
  (tiles[tile] ??= []).push(id);
  nodes[id] = Object.freeze(point(x, y));
  out[id] = [];
  incoming[id] = [];
}
function road(id, from, to, meters, speed) {
  check(distance(nodes[from], nodes[to]) <= meters && speed <= 90);
  const edge = Object.freeze({ id, from, to, meters, speed });
  roads[id] = edge;
  out[from].push(edge);
  incoming[to].push(edge);
}
road("bank", "A", "W", 1000, 18);
road("bridge", "W", "E", 400, 18);
road("quay", "E", "S", 1000, 18);
road("approach", "B", "J", 400, 20);
road("spur", "J", "X", 550, 20);
road("station", "J", "S", 600, 20);
road("market", "B", "M", 500, 3);
road("lane", "M", "S", 700, 42);
road("service", "P", "Q", 350, 25);
road("ramp", "Q", "J", 30, 1);
road("feeder", "D", "A", 110, 18);
road("outer", "F", "D", 110, 18);
road("return", "S", "J", 600, 30);
for (const group of [nodes, roads, out, incoming, tiles]) {
  Object.values(group).forEach(Object.freeze);
  Object.freeze(group);
}
export function snap(p) {
  cell(p);
  check(p.city === origin.city, "Unsupported district");
  const [[id, d], [, next]] = Object.entries(nodes)
    .map(([id, n]) => [id, distance(n, p)])
    .sort((a, b) => a[1] - b[1]);
  check(d <= 20 && next - d > 0.01, "No unique road endpoint within 20 m");
  return id;
}
