import { DispatchStore, parse, fail, timeLua } from "./dispatchStore.js";
import { check, identifier } from "./spatial.js";

export const claim =
  timeLua +
  `
local ride,live,owner,offer,due=unpack(KEYS)
if redis.call('GET',ride)~=ARGV[1] then return 'changed' end
local next=cjson.decode(ARGV[2])
if next.untilMs<=now then return 'changed' end
if redis.call('GET',owner) then return 'busy' end
local raw=redis.call('GET',live)
if not raw then return 'refresh' end
local p=cjson.decode(raw)
if p.status~='available' or p.city~=next.pickup.city or p.sessionId~=next.sessionId
  or p.driverId~=next.driverId or p.lat~=tonumber(ARGV[3]) or p.lon~=tonumber(ARGV[4])
  or p.expiresAt<=now then return 'refresh' end
redis.call('ZADD',due,next.untilMs,next.rideId)
redis.call('SET',owner,next.offerId,'PXAT',next.untilMs)
redis.call('SET',ride,ARGV[2])
redis.call('SET',offer,next.rideId,'EX',86460)
return 'won'`;

export const answer =
  timeLua +
  `
local ride,owner,live,due,retry,receipt=unpack(KEYS)
if redis.call('GET',ride)~=ARGV[1] then return 'changed' end
local r=cjson.decode(ARGV[1])
local token=redis.call('GET',owner)
local expired=now>=r.untilMs or now>=r.deadline
local action=ARGV[2]
if action=='expire' and not expired then return 'early' end
if not expired and token~=r.offerId then return 'lost' end
if expired then action='expired' end
if action=='accept' then
  local raw=redis.call('GET',live)
  local p=raw and cjson.decode(raw)
  if not p or p.sessionId~=r.sessionId or p.status~='available'
    or p.city~=r.pickup.city or p.expiresAt<=now then return 'ineligible' end
  r.state='CONFIRMING'
  r.acceptedAt=now
  redis.call('ZADD',due,now,r.rideId)
  redis.call('SET',owner,r.offerId)
  redis.call('EXPIRE',retry,86400)
else
  r.state='SEARCHING'
  r.lastOutcome=action
  r.offerId=nil
  r.driverId=nil
  r.sessionId=nil
  r.untilMs=nil
  r.etaSeconds=nil
  r.degraded=nil
  redis.call('ZADD',due,now,r.rideId)
  if token==ARGV[3] then redis.call('DEL',owner) end
end
redis.call('SET',ride,cjson.encode(r))
redis.call('SET',receipt,ARGV[4]..':'..action,'EX',86400)
return action`;

export class MatchingService extends DispatchStore {
  async reserve(job, client) {
    const { raw, next, keys, p } = job;
    const r = parse(raw);
    check(
      r.state === "SEARCHING" &&
        r.generation < 3 &&
        !Object.hasOwn(r.attempted, p.driverId),
    );
    if (client) return this.watchClaim(client, job);
    const result = await this.redis.eval(
      claim,
      5,
      ...keys,
      raw,
      JSON.stringify(next),
      p.lat,
      p.lon,
    );
    return { result, aborts: 0 };
  }

  async respondToOffer({ offerId, driverId, accepted }) {
    check(typeof accepted === "boolean");
    return this.resolve(
      identifier(offerId),
      identifier(driverId),
      accepted ? "accept" : "decline",
    );
  }

  async resolve(offerId, driverId, action) {
    const id = await this.redis.get(this.key("offer", offerId));
    if (!id) fail(404, "Unknown offer");
    const receipt = this.key("receipt", offerId);
    const raw = await this.read(id),
      r = parse(raw);
    const keys = [
      this.key("ride", id),
      this.key("owner", driverId),
      this.key("live", driverId),
      this.due,
      r.retry,
      receipt,
    ];
    if (
      r.state === "OFFERED" &&
      r.offerId === offerId &&
      r.driverId === driverId
    ) {
      const result = await this.redis.eval(
        answer,
        6,
        ...keys,
        raw,
        action,
        offerId,
        driverId,
      );

      if (action === "expire") return this.view(id);
      if (result === "lost") fail(503, "Reservation missing");
      if (result === "ineligible")
        fail(409, "Driver session or availability changed");
    }
    if (
      action !== "expire" &&
      (await this.redis.get(receipt)) !== driverId + ":" + action
    )
      fail(409, "Expired or conflicting response");
    return this.view(id);
  }
}
