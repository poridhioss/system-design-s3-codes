// Only the exact offer may release a driver. SQL remains authoritative.
export const project = `
local owner,ride,due=unpack(KEYS)
local token=redis.call('GET',owner)
local raw=redis.call('GET',ride)
local t=cjson.decode(ARGV[1])
if raw then
 local current=cjson.decode(raw)
 if (current.version or 0)>t.version then return 'newer' end
end
if ARGV[2]=='busy' then
 if token and token~=ARGV[3] then return 'conflict' end
 redis.call('SET',owner,ARGV[3])
 redis.call('SET',ride,ARGV[1])
else
 if token==ARGV[3] then redis.call('DEL',owner) end
 redis.call('SET',ride,ARGV[1],'EX',86400)
end
redis.call('ZREM',due,t.rideId)
return 'ok'`;

export async function reconcile(app, t) {
  const { redis, db, run, match } = app;
  const busy = ["DRIVER_ASSIGNED", "IN_PROGRESS"].includes(t.state);
  const result = await redis.eval(
    project,
    3,
    match.key("owner", t.driverId ?? ""),
    match.key("ride", t.rideId),
    match.due,
    JSON.stringify(t),
    busy ? "busy" : "done",
    t.offerId ?? "",
  );
  if (result !== "ok") throw Error("Ownership requires inspection");
  await db.query(
    "UPDATE cab_trip SET dirty=false WHERE run=$1 AND id=$2 AND version=$3",
    [run, t.rideId, t.version],
  );
}
