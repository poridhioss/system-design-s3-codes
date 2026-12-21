import { fork } from "node:child_process";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import { workspace } from "./server.js";
import { station } from "./pricingStore.js";
import { simulate, trace, percentile } from "./marketplaceSimulator.js";

const policies = {
  flat: { on: false },
  surge: {},
  lowerCap: { cap: 1.2 },
  unlimited: { unlimited: true },
};
const live = ["redis", "http", "aggregation", "stale", "outage", "recovery"];
const track = process.argv[2];

async function measure() {
  const lab = await workspace();
  const { service, reader } = lab;
  let server;
  try {
    const read = () => service.getSurgeMultiplier(station);
    let run = read,
      expected = "ready",
      reason;
    const worker = track === "aggregation";
    if (track === "http") {
      server = lab.app.listen(0, "127.0.0.1");
      await once(server, "listening");
      const url =
        "http://127.0.0.1:" +
        server.address().port +
        "/surge/quote?" +
        new URLSearchParams(station);
      run = async () => {
        const r = await fetch(url, { signal: AbortSignal.timeout(1000) });
        if (!r.ok) throw Error("HTTP");
        return r.json();
      };
    }
    if (worker) {
      run = async () => {
        return service.tick();
      };
    }
    if (track === "stale") {
      service.now = () => Date.now() + 15000;
      expected = "degraded";
      reason = "stale_snapshot";
    }
    if (track === "outage") {
      reader.disconnect();
      expected = "degraded";
      reason = "read_failed";
    }
    if (track === "recovery") {
      service.now = () => Date.now() + 15000;
      if ((await read()).reason !== "stale_snapshot")
        throw Error("Expected stale");
      service.now = Date.now;
      service.lastTick = undefined;
      await lab.redis.del(service.key + "snapshot");
      await service.tick();
    }
    const times = [];
    let errors = 0,
      fallbacks = 0;
    const samples = worker ? 20 : 300;
    for (let i = -10; i < samples; i++) {
      try {
        if (!worker && track !== "stale") await service.tick();
        if (worker) {
          service.lastTick = undefined;
          await lab.redis.del(service.key + "snapshot");
        }
        const start = performance.now(),
          p = await run(),
          ms = performance.now() - start;
        if (i < 0) continue;
        if (p.status === "degraded") fallbacks++;
        if (
          worker
            ? !p
            : p.status !== expected || p.reason !== reason || p.multiplier !== 1
        )
          errors++;
        else times.push(ms);
      } catch {
        if (i >= 0) errors++;
      }
    }
    const quantile = (q) =>
      times.length ? +percentile(times, q).toFixed(3) : null;
    console.log(
      JSON.stringify({
        track,
        samples,
        errors,
        fallbacks,
        p50: quantile(0.5),
        p95: quantile(0.95),
        p99: quantile(0.99),
      }),
    );
    if (errors) process.exitCode = 1;
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await lab.close();
  }
}

if (!track) {
  const tracks = Object.keys(policies);
  if (process.env.REDIS_URL) tracks.push(...live);
  else
    console.log(
      "REDIS_URL absent. Only the four marketplace replays will run.",
    );
  for (const name of tracks) {
    const child = fork(new URL(import.meta.url), [name], { timeout: 120000 });
    const [code] = await once(child, "exit");
    if (code !== 0) process.exitCode = 1;
  }
} else if (Object.hasOwn(policies, track)) {
  console.log(
    JSON.stringify({ track, ...simulate(trace(), policies[track]).summary }),
  );
} else if (live.includes(track)) await measure();
else throw Error("Unknown track");
