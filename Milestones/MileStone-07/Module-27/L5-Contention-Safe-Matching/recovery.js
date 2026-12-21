import { clock, parse } from "./dispatchStore.js";
import { bounded } from "./spatial.js";

export async function recover(service) {
  const { redis, due } = service;
  const ids = await redis.zrangebyscore(due, "-inf", await clock(redis), "LIMIT", 0, 32);
  return bounded(ids, 4, async id => {
    const r = parse(await service.read(id));
    if (r.state === "OFFERED") return service.resolve(r.offerId, r.driverId, "expire");
    if (r.state === "SEARCHING") return service.dispatch(id);
    return service.view(id);
  });
}
