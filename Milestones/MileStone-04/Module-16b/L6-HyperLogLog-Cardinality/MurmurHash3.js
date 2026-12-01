/**
 * MurmurHash3 Implementation (32-Bit and Dual 32-Bit 64-Bit Variant).
 * Produces uniform 32-bit and 64-bit unsigned hashes from string inputs.
 * Uses Math.imul for C-level 32-bit integer multiplication in V8.
 */

export function murmur3(key, seed = 0) {
  const str = String(key);
  let remainder = str.length & 3;
  let bytes = str.length - remainder;
  let h1 = seed >>> 0;
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  let i = 0;

  while (i < bytes) {
    let k1 =
      (str.charCodeAt(i) & 0xff) |
      ((str.charCodeAt(++i) & 0xff) << 8) |
      ((str.charCodeAt(++i) & 0xff) << 16) |
      ((str.charCodeAt(++i) & 0xff) << 24);
    ++i;

    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);

    h1 ^= k1;
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) >>> 0;
  }

  let k1 = 0;
  switch (remainder) {
    case 3:
      k1 ^= (str.charCodeAt(i + 2) & 0xff) << 16;
    case 2:
      k1 ^= (str.charCodeAt(i + 1) & 0xff) << 8;
    case 1:
      k1 ^= str.charCodeAt(i) & 0xff;
      k1 = Math.imul(k1, c1);
      k1 = (k1 << 15) | (k1 >>> 17);
      k1 = Math.imul(k1, c2);
      h1 ^= k1;
  }

  h1 ^= str.length;

  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  return h1 >>> 0;
}

/**
 * 64-Bit Hash Generator using dual-seeded MurmurHash3 passes.
 * Returns an array of two 32-bit unsigned integers [h1, h2].
 */
export function murmur3_64(key, seed = 0) {
  const h1 = murmur3(key, seed);
  const h2 = murmur3(key, (seed ^ 0x5bd1e995) >>> 0);
  return [h1, h2];
}

export default { murmur3, murmur3_64 };
