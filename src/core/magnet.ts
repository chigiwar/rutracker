export function buildMagnet({ hash, title, trackerId }: { hash: string; title: string; trackerId: number }): string {
  const magnet = `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(title.toWellFormed())}`
  if (trackerId === 0) return magnet
  const host = trackerId === 1 ? 'bt' : `bt${trackerId}`
  return `${magnet}&tr=${encodeURIComponent(`http://${host}.t-ru.org/ann?magnet`)}`
}
