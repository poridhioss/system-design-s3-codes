import { randomUUID } from "node:crypto";
import { connect, clearOwned } from "./redisClient.js";
import { database, init } from "./dbClient.js";
import { LocationStore } from "./locationStore.js";
const db = database(),
  r = connect(),
  prefix = "loc27:" + randomUUID() + ":";
try {
  const store = new LocationStore(r, prefix);
  await store.open("probe", "probe", "dhaka");
  const key = store.key("geo", "probe");
  await r.geoadd(key, 90.43, 23.73, "B");
  const hits = await r.geosearch(
    key,
    "FROMLONLAT",
    90.43,
    23.73,
    "BYRADIUS",
    1,
    "km",
  );
  if (!hits.includes("B")) throw Error("Check Redis Geo permissions");
  const [seconds] = await r.time();
  if (Math.abs(Date.now() - Number(seconds) * 1000) > 2000)
    throw Error("Check Redis and VM clocks");
  console.log({ redisGeo: true, lua: true, ...(await init(db)) });
} finally {
  try {
    await clearOwned(r, prefix);
  } finally {
    r.disconnect();
    await db.end();
  }
}
