import type { Embedder } from '../../src/core/semantic/embedder.ts'
import { stemWord, tokenize } from '../../src/core/text.ts'

export const FAKE_DIMS = 64
export const fakeModel = { id: 'fake', dims: FAKE_DIMS, mean: new Array<number>(FAKE_DIMS).fill(0) }

/** Texts with the same words, or with synonyms, get close vectors. Remembers what it was given. */
export function fakeEmbedder(synonyms: Record<string, string> = {}): Embedder & { texts: string[] } {
  const same = new Map(Object.entries(synonyms).map(([a, b]) => [stemWord(a), stemWord(b)]))
  const texts: string[] = []
  return {
    texts,
    async embed(batch) {
      texts.push(...batch)
      return batch.map((text) => {
        const v = new Float32Array(FAKE_DIMS)
        for (const word of tokenize(text).map(stemWord)) {
          let hash = 2166136261
          for (const char of same.get(word) ?? word) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619) >>> 0
          v[hash % FAKE_DIMS] += 1
          v[(hash >>> 8) % FAKE_DIMS] -= 0.5
        }
        const norm = Math.hypot(...v) || 1
        return v.map((x) => x / norm)
      })
    },
    async close() {}
  }
}
