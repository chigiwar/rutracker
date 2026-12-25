// Vectors are kept twice: as one bit for each number, to look through all of them quickly, and as
// 8-bit numbers, to put the best of those in order.

/** Scaled by the largest number of the vector, so only the direction is kept. */
export function toInt8(v: Float32Array): Int8Array {
  let max = 0
  for (const x of v) max = Math.max(max, Math.abs(x))
  return Int8Array.from(v, (x) => (max ? Math.round((x / max) * 127) : 0))
}

/** `a` has to be normalised. */
export function cosine(a: Float32Array, b: Int8Array): number {
  let dot = 0
  let square = 0
  for (let i = 0; i < b.length; i++) {
    dot += a[i] * b[i]
    square += b[i] * b[i]
  }
  return square ? dot / Math.sqrt(square) : 0
}

/** Bit `i` tells whether number `i` is above the usual one. */
export function toBits(v: Float32Array, mean: ArrayLike<number>): Uint32Array {
  const bits = new Uint32Array(Math.ceil(v.length / 32))
  for (let i = 0; i < v.length; i++) if (v[i] > mean[i]) bits[i >>> 5] |= 1 << (i & 31)
  return bits
}

/** Positions of the `k` codes in `codes` closest to `query`, in no order, among those `keep` allows. */
export function scanBits(codes: Uint32Array, query: Uint32Array, k: number, keep: (pos: number) => boolean): Uint32Array {
  const words = query.length
  const count = codes.length / words
  const SKIPPED = 0xffff
  const distances = new Uint16Array(count)
  const histogram = new Uint32Array(words * 32 + 1)
  for (let pos = 0, at = 0; pos < count; pos++, at += words) {
    if (!keep(pos)) {
      distances[pos] = SKIPPED
      continue
    }
    let distance = 0
    for (let i = 0; i < words; i++) {
      let x = codes[at + i] ^ query[i]
      x -= (x >>> 1) & 0x55555555
      x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
      distance += Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24
    }
    distances[pos] = distance
    histogram[distance]++
  }
  // Everything closer than `limit` fits, and `atLimit` more of those exactly at it.
  let limit = 0
  let total = 0
  while (limit < histogram.length && total + histogram[limit] <= k) total += histogram[limit++]
  let atLimit = limit < histogram.length ? k - total : 0
  const found = new Uint32Array(total + atLimit)
  let n = 0
  for (let pos = 0; pos < count && n < found.length; pos++) {
    if (distances[pos] < limit) found[n++] = pos
    else if (distances[pos] === limit && atLimit > 0) {
      atLimit--
      found[n++] = pos
    }
  }
  return found
}
