import { createServer } from "node:http";
import { Duplex } from "node:stream";
import { once } from "node:events";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { evaluateBotec, DISPATCH_FLOWS, PRESETS } from "./capacityEngine.js";
import { createApp } from "./server.js";

const limits = { timeout: 15_000 };
const run = (preset, overrides = {}) => evaluateBotec({ preset, ...overrides });
const warnings = result => result.events.map(event => event.id);

describe("Capacity estimates", limits, () => {
  test("ordinary afternoon and logical retention", () => {
    const result = evaluateBotec();
    assert.deepEqual(result.throughput, {
      writesPerSec: 500000, searchesPerSec: 50000, writeToReadRatio: 10,
      payloadMBps: 60, payloadMbps: 480
    });
    assert.deepEqual(result.memoryAndStorage, {
      activeGeoRamMB: 256, copiedPositionMB: 512, historyTBPerDay: 5.5296,
      retainedHistoryTBWithCopies: 11.0592, dailyTripCount: 34560000,
      dailyTripStorageGB: 51.84, yearlyTripTBWithCopies: 37.8432
    });
    assert.deepEqual(warnings(result), []);
  });

  test("fleet and cadence are independent", () => {
    for (const [id, writes, memory] of [
      ["more-drivers", 750000, 384], ["faster-reporting", 1000000, 256],
      ["rush-hour", 1500000, 384], ["ping-flood-1s", 2000000, 256]
    ]) {
      const result = run(id);
      assert.equal(result.throughput.writesPerSec, writes);
      assert.equal(result.memoryAndStorage.activeGeoRamMB, memory);
      assert.equal(result.memoryAndStorage.historyTBPerDay, writes * 86400 * 128 / 1e12);
    }
    assert.deepEqual(warnings(run("ping-flood-1s")), ["fleet"]);
  });

  test("searches, requests, retention and copies can vary separately", () => {
    const result = evaluateBotec({ searchesPerSec: 0, rideRequestsPerSec: 0, copies: 3, retentionDays: 7 });
    assert.equal(result.throughput.writeToReadRatio, null);
    assert.equal(result.memoryAndStorage.dailyTripCount, 0);
    assert.equal(result.memoryAndStorage.copiedPositionMB, 768);
    assert.equal(result.memoryAndStorage.retainedHistoryTBWithCopies, 5.5296 * 7 * 3);
    assert.equal(evaluateBotec({retentionDays: 0}).memoryAndStorage.retainedHistoryTBWithCopies, 0);
  });

  test("single writer warning depends on its supplied capacity", () => {
    assert.deepEqual(warnings(run("single-store")), ["writer"]);
    assert.deepEqual(warnings(run("single-store", { sqlWritesPerSec: 500000 })), []);
  });

  test("headroom, balanced minimum and local saturation", () => {
    const result = run("stadium");
    assert.equal(result.sharding.usableOpsPerShardSec, 64000);
    assert.equal(result.sharding.minBalancedShards, 9);
    assert.equal(result.sharding.evenShardOpsPerSec, 34375);
    assert.equal(result.sharding.hotShardOpsPerSec, 137500);
    assert.deepEqual(warnings(result), ["hotspot"]);
    assert.deepEqual(warnings(run("stadium", { shardCount: 32 })), ["hotspot"]);
    assert.deepEqual(warnings(run("stadium", { hotShardSkewPct: 10 })), []);
    assert.equal(evaluateBotec({ headroomPct: 0 }).sharding.minBalancedShards, 7);
  });

  test("mean in-flight requests, first offer budget and human window", () => {
    const { latencyBudget, littlesLaw } = evaluateBotec();
    assert.equal(latencyBudget.allocatedMs, 270);
    assert.equal(latencyBudget.medianTargetBelowMs, 500);
    assert.equal(latencyBudget.p99TargetBelowMs, 2000);
    assert.equal(latencyBudget.responseWindowSec, 30);
    assert.equal(littlesLaw.avgInFlightRequests, 135);
    assert.deepEqual(warnings(evaluateBotec({downstreamDelayMs: 230})), ["deadline"]);
    const slow = run("downstream-slow-cascade");
    assert.equal(slow.latencyBudget.modeledFirstOfferMs, 670);
    assert.equal(slow.littlesLaw.avgInFlightRequests, 335);
    assert.equal(slow.littlesLaw.maxLeafAttemptsPerRequest, 27);
    assert.deepEqual(warnings(slow), ["deadline", "retries"]);
  });

  test("reject ambiguous or impossible assumptions", () => {
    for (const raw of [null, [], { pingIntervalSec: 0 }, { copies: 1.2 }, { searchesPerSec: -1 },
      { storageEngine: "unknown" }, { headroomPct: 100 }, { completionPct: 101 }, { hotShardSkewPct: -1 },
      { shardCount: true }, { payloadBytes: Infinity }, { peakMultiplier: 3 }, { preset: "constructor" }]) {
      assert.throws(() => evaluateBotec(raw), RangeError);
    }
  });
});

describe("Dispatch examples", limits, () => {
  test("only the current offer can lead to assignment", () => {
    for (const flow of Object.values(DISPATCH_FLOWS)) {
      const expired = new Set();
      let current = null;
      assert.equal(flow.steps[0].state, "REQUESTED");
      for (const {state, offerId, explanation} of flow.steps) {
        assert.ok(explanation);
        if (state === "OFFERED") {
          assert.equal(current, null);
          assert.ok(offerId && !expired.has(offerId));
          current = offerId;
        } else if (state === "EXPIRED" || state === "DRIVER_ASSIGNED") {
          assert.ok(current);
          assert.equal(offerId, current);
          if (state === "EXPIRED") expired.add(offerId);
          current = null;
        }
      }
      assert.equal(flow.steps.at(-1).state, "DRIVER_ASSIGNED");
    }
    assert.equal(DISPATCH_FLOWS["healthy-match-5hop"].steps.length, 5);
    assert.ok(DISPATCH_FLOWS["offer-timeout-fallback"].steps.some(s => s.state === "EXPIRED"));
    assert.ok(DISPATCH_FLOWS["degraded-routing"].steps.some(s => s.state === "DEGRADED"));
  });
});

function client(app) {
  // Exercise the HTTP parser and Express on a fresh in-memory connection per request.
  const server = createServer(app);
  return async function request(path, body, status = 200) {
    let response = "";
    const socket = new Duplex({
      read() {},
      write(chunk, encoding, done) { response += chunk.toString(); done(); }
    });
    const finished = once(socket, "finish");
    server.emit("connection", socket);
    const method = body === undefined ? "GET" : "POST";
    const headers = [
      method + " " + path + " HTTP/1.1", "Host: localhost", "Connection: close",
      "Content-Type: application/json", "Content-Length: " + Buffer.byteLength(body ?? "")
    ];
    socket.push(headers.join("\r\n") + "\r\n\r\n" + (body ?? ""));
    await finished;
    socket.destroy();
    assert.equal(Number(response.split(" ")[1]), status, response);
    const content = response.slice(response.indexOf("\r\n\r\n") + 4);
    if (/Content-Type: text\/html/i.test(response)) return content;
    const json = JSON.parse(content);
    if (status >= 400) assert.ok(json.error);
    return json;
  };
}

describe("HTTP explorer", limits, () => {
  test("serves the interactive homepage and all three destinations", async () => {
    const request = client(createApp());
    assert.equal((await request("/health")).uiAvailable, true);
    const html = await request("/");
    assert.match(html, /<!doctype html>/i);
    for (const id of ["capacity","dispatch","failure"]) {
      assert.ok(html.includes('href="#' + id + '"'));
      assert.ok(html.includes('<section id="' + id + '"'));
    }
    assert.deepEqual(await request("/index.html"), html);
  });
  test("GET and POST agree on scientific notation and invalid inputs", async () => {
    const request = client(createApp());
    const path = "/api/botec/evaluate";
    assert.deepEqual(await request(path+"?activeDrivers=1e6"), await request(path, '{"activeDrivers":1e6}'));
    await request(path+"?preset[]=baseline", undefined, 400);
    await request(path, "", 400);
    await request(path, '{"copies":1.5}', 400);
    await request(path, JSON.stringify({extra:"x".repeat(33000)}), 413);
  });

  test("HTTP parsing, GET/POST parity, overrides and errors without static assets", async () => {
    const request = client(createApp({ staticDir: "missing-test-ui" }));
    assert.equal((await request("/")).uiMounted, false);
    assert.equal((await request("/health")).uiAvailable, false);
    const catalog = await request("/api/presets");
    assert.deepEqual(catalog.flows, Object.values(DISPATCH_FLOWS));
    assert.deepEqual(catalog.baselineEvaluation, evaluateBotec());
    const route = "/api/botec/evaluate";
    for (const preset of Object.keys(PRESETS)) {
      const get = await request(route + "?preset=" + preset + "&pingIntervalSec=2.5");
      const post = await request(route, JSON.stringify({ preset, pingIntervalSec: 2.5 }));
      assert.deepEqual(get, post);
      assert.equal(get.inputs.pingIntervalSec, 2.5);
    }
    for (const query of ["?preset=no", "?shardCount=1&shardCount=2", "?copies=", "?retentionDays=-1"]) {
      await request(route + query, undefined, 400);
    }
    for (const body of ["[]", "{", '{"preset":"bad"}', '{"headroomPct":101}']) {
      await request(route, body, 400);
    }
  });
});
