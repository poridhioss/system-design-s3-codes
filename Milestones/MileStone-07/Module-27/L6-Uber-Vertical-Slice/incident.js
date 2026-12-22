// Launch only isolated experiments. No server route accepts a process ID or Redis prefix.
import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { connect, clearOwned } from "./redisClient.js";
import { database } from "./dbClient.js";
import { DispatchOrchestrator } from "./DispatchOrchestrator.js";
import { dispose } from "./benchmark_vertical_slice.js";

export async function book(s, riderId = "Mina", key = "ride") {
  const q = await s.quote({ riderId, requestId: key });
  return s.requestRide({ riderId, idempotencyKey: key, quoteId: q.quoteId });
}
async function interrupted(run, stage) {
  const db = await database(),
    redis = connect();
  const s = new DispatchOrchestrator(db, redis, run, {
    checkpoint: async (name) => {
      if (name === stage)
        await new Promise(() => process.send({ checkpoint: name }));
    },
  });
  await s.init();
  const offer = await book(s);
  process.send({ id: offer.rideId });
  const a = await s.respondToOffer({ ...offer, accepted: true });
  const t = await s.command(a.rideId, "start", a, "start");
  await s.command(a.rideId, "complete", t, "complete");
  await s.send();
  throw Error("Missing checkpoint");
}
export async function incident(stage, observe = () => {}) {
  assert.ok(
    ["accepted", "committed", "consumed", "loss", "uncertain"].includes(stage),
  );
  const db = await database(),
    redis = connect(),
    run = randomUUID();
  const s = new DispatchOrchestrator(db, redis, run);
  try {
    const child = fork(
      new URL(import.meta.url),
      [
        run,
        stage === "loss"
          ? "committed"
          : stage === "uncertain"
            ? "accepted"
            : stage,
      ],
      { timeout: 30000 },
    );
    let id, checkpoint;
    child.on("message", (msg) => {
      if (msg.id) id = msg.id;
      if (msg.checkpoint) {
        checkpoint = msg.checkpoint;
        child.kill("SIGKILL");
      }
    });
    const [, signal] = await once(child, "exit");
    assert.equal(signal, "SIGKILL");
    assert.ok(id && checkpoint);
    if (["loss", "uncertain"].includes(stage))
      await clearOwned(redis, s.prefix);
    const read = async () => {
      const { trip, redisState, owner, payment } = await s.inspect(id);
      return {
        id,
        version: trip.version,
        generation: trip.generation,
        state: trip.state,
        redisState,
        owner,
        payment,
      };
    };
    const before = await read();
    await observe(before);
    const start = performance.now();
    await s.init();
    if (stage === "consumed") {
      for (let n = 0; n < 20 && !(await s.send()); n++) await sleep(200);
    }
    const after = await read();
    assert.equal(
      after.state,
      stage === "consumed"
        ? "COMPLETED"
        : stage === "uncertain"
          ? "UNMATCHED"
          : "DRIVER_ASSIGNED",
    );
    if (stage === "consumed") {
      assert.equal(after.payment.instructions, 1);
      assert.equal(after.payment.attempts, 2);
      assert.ok(after.payment.delivered);
    } else if (stage !== "uncertain")
      assert.equal(after.owner, (await s.trips.get(id)).offerId);
    return { stage, before, after, recoveryMs: performance.now() - start };
  } finally {
    try {
      await dispose(s);
    } finally {
      redis.disconnect();
      await db.end();
    }
  }
}
// Only the private child has a barrier. SIGTERM begins a normal server drain.
async function drainChild(run) {
  process.env.LAB_RUN = run;
  const { start } = await import("./server.js");
  let release, ready;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  const server = await start({
    port: 0,
    configure: async (s) => {
      s.paused.add("payment");
      const offer = await book(s);
      const assigned = await s.respondToOffer({ ...offer, accepted: true });
      ready = await s.command(offer.rideId, "start", assigned, "pickup");
      const command = s.command.bind(s);
      s.command = async (...args) => {
        process.send({ held: true });
        await barrier;
        return command(...args);
      };
    },
    draining: release,
  });
  if (!server.listening) await once(server, "listening");
  process.send({ port: server.address().port, ready });
}
export async function graceful() {
  const run = randomUUID(),
    db = await database(),
    redis = connect();
  const s = new DispatchOrchestrator(db, redis, run);
  const child = fork(new URL(import.meta.url), [run, "graceful"], {
    timeout: 45000,
  });
  const exit = once(child, "exit");
  const next = () =>
    Promise.race([
      once(child, "message").then(([msg]) => msg),
      exit.then(() => {
        throw Error("Early server exit");
      }),
    ]);
  try {
    const { port, ready } = await next();
    const url = "http://127.0.0.1:" + port + "/rides/" + ready.rideId;
    const signal = AbortSignal.timeout(25000);
    const stream = await fetch(url + "/events", { signal });
    assert.equal(stream.status, 200);
    const held = next();
    const response = fetch(url + "/complete", {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "finish",
      },
      body: JSON.stringify(ready),
    });
    const msg = await Promise.race([
      held,
      response.then(() => {
        throw Error("Missing completion barrier");
      }),
    ]);
    assert.ok(msg.held);
    child.kill("SIGTERM");
    const [res, events, [code]] = await Promise.all([
      response,
      stream.text(),
      exit,
    ]);
    assert.equal(code, 0);
    const completed = await res.json();
    assert.equal(completed.state, "COMPLETED");
    const before = await s.inspect(ready.rideId);
    assert.equal(before.payment.instructions, 0);
    await s.init();
    await s.send();
    const after = await s.inspect(ready.rideId);
    assert.equal(after.trip.version, completed.version);
    assert.equal(after.payment.instructions, 1);
    assert.ok(after.payment.delivered);
    return {
      rideId: ready.rideId,
      exitCode: code,
      streamClosed: true,
      streamEvents: events.match(/^id:/gm)?.length ?? 0,
      state: completed.state,
      version: completed.version,
      before: before.payment,
      after: after.payment,
    };
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await exit;
    try {
      await dispose(s);
    } finally {
      redis.disconnect();
      await db.end();
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.send && process.argv[3] === "graceful")
    await drainChild(process.argv[2]);
  else if (!process.send && process.argv[2] === "graceful")
    console.log(JSON.stringify(await graceful(), null, 2));
  else if (process.send) await interrupted(process.argv[2], process.argv[3]);
  else {
    const result = await incident(
      process.argv[2] ?? "accepted",
      async (evidence) => {
        console.log("Before recovery", JSON.stringify(evidence, null, 2));
        if (process.stdin.isTTY && !process.argv.includes("--auto")) {
          console.log("Predict the next state. Press Enter to restart.");
          await once(process.stdin, "data");
          process.stdin.pause();
        }
      },
    );
    console.log(
      "After recovery",
      JSON.stringify(result.after, null, 2),
      "Recovery ms",
      result.recoveryMs,
    );
  }
}
