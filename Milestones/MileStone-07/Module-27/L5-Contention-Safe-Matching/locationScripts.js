// One Redis process. All keys are supplied by the caller. A stale owner forces a reread.
export const apply = `
local previous = redis.call('GET',KEYS[1]) or ''
if previous ~= ARGV[1] then return 'retry' end
if ARGV[3]~='open' then
 local t=redis.call('TIME')
 if tonumber(ARGV[6])<=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000) then return 'expired' end
end
if previous ~= '' and (KEYS[3]~=KEYS[4] or ARGV[3]=='open') then
 redis.call('ZREM',KEYS[3],ARGV[2])
end
if ARGV[3]=='open' then
 redis.call('DEL',KEYS[2])
 redis.call('ZREM',KEYS[5],ARGV[2])
else
 redis.call('GEOADD',KEYS[4],ARGV[7],ARGV[8],ARGV[2])
 redis.call('SET',KEYS[2],ARGV[5],'PXAT',ARGV[6])
 redis.call('ZADD',KEYS[5],ARGV[6],ARGV[2])
end
redis.call('SET',KEYS[1],ARGV[4])
if ARGV[3]=='open' then redis.call('EXPIRE',KEYS[1],86400) end
return 'accepted'`;
export const removeExpired = `
if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
if redis.call('EXISTS',KEYS[2])==1 then return 0 end
if redis.call('ZSCORE',KEYS[4],ARGV[2])~=ARGV[3] then return 0 end
redis.call('ZREM',KEYS[3],ARGV[2])
redis.call('EXPIRE',KEYS[1],86400)
return redis.call('ZREM',KEYS[4],ARGV[2])`;
