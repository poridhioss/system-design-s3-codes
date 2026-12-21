import { apply, removeExpired } from "./locationScripts.js";
import Redis from "ioredis";
export function connect(url = process.env.REDIS_URL) {
  if (!url) throw Error("Set REDIS_URL first");
  const r = new Redis(url, {
    enableReadyCheck: false,
    disableClientInfo: true,
    commandTimeout: 10000,
    connectTimeout: 10000,
    maxRetriesPerRequest: 1,
    retryStrategy: (n) => (n <= 2 ? 200 : null),
    enableAutoPipelining: true,
  });
  r.defineCommand("applyLocation", { numberOfKeys: 5, lua: apply });
  r.defineCommand("expireLocation", { numberOfKeys: 4, lua: removeExpired });
  r.on("error", (e) => console.error("Redis connection:", e.message));
  return r;
}
export async function clearOwned(r, prefix) {
  if (!/^loc27:[a-f0-9-]{36}:$/.test(prefix))
    throw Error("Expected a private run ID");
  let cursor = "0";
  do {
    const [next, keys] = await r.scan(
      cursor,
      "MATCH",
      prefix + "*",
      "COUNT",
      100,
    );
    if (keys.length) await r.unlink(...keys);
    cursor = next;
  } while (cursor !== "0");
}
