import pg from "pg";
import Redis from "ioredis";
import { isIPv4 } from "node:net";
import { execFileSync } from "node:child_process";

async function echo(name, size) {
  const input = "x".repeat(size);
  if (name === "redis") {
    const r = new Redis(process.env.REDIS_URL, {
      connectTimeout: 3000,
      commandTimeout: 3000,
      enableReadyCheck: false,
      disableClientInfo: true,
      retryStrategy: () => null,
    });
    r.on("error", () => {});
    try {
      return (await r.echo(input)).length;
    } finally {
      r.disconnect();
    }
  }
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 4000,
    query_timeout: 4000,
    statement_timeout: 4000,
  });
  client.on("error", () => {});
  try {
    await client.connect();
    return (await client.query("SELECT $1::text AS payload", [input])).rows[0]
      .payload.length;
  } finally {
    await client.end().catch(() => {});
  }
}
async function probe(name) {
  const url = process.env[name === "redis" ? "REDIS_URL" : "DATABASE_URL"];
  if (!url) throw Error("Missing connection for " + name);
  const host = new URL(url).hostname;
  console.log(name, host);
  let route = "";
  if (isIPv4(host)) {
    try {
      route = execFileSync("ip", ["route", "get", host], { encoding: "utf8" });
      console.log(route.trim());
    } catch {
      console.log("Route unavailable");
    }
  }
  const values = [];
  for (const size of [100, 1000, 1300, 5000]) {
    try {
      values.push(await echo(name, size));
    } catch (e) {
      values.push(
        /timeout|timed out/i.test(e.message) ? "timeout" : (e.code ?? "failed"),
      );
    }
    console.log(name, size, values.at(-1));
  }
  if (values.join() === "100,1000,1300,5000") return;
  process.exitCode = 1;
  if (
    values.join() === "100,1000,timeout,timeout" &&
    route.includes(" dev wt0 ") &&
    !route.includes(" via ") &&
    !route.includes("mtu 1040")
  )
    console.log(
      "Check for an existing host route first: ip route show " +
        host +
        "/32\nTemporary option: sudo ip route add " +
        host +
        "/32 dev wt0 mtu 1040 advmss 1000",
    );
}
for (const name of ["redis", "postgres"]) await probe(name);
