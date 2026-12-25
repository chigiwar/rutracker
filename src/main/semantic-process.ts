import { existsSync } from 'node:fs'
import { join } from 'node:path'
import model from '../core/semantic/model.json' with { type: 'json' }
import { SemanticService } from '../core/semantic/service.ts'
import type { SearchParams } from '../shared/types.ts'
import { sendEvent, serve } from './rpc.ts'

const [dbPath, modelsDir, devServer] = process.argv.slice(2)
const packed = join(process.resourcesPath, 'llama', 'llama-server')
const service = new SemanticService({
  dbPath, model, modelsDir, server: existsSync(packed) ? packed : devServer,
  bundledDb: join(process.resourcesPath, 'rutracker.db'), onStatus: sendEvent
})

const methods = {
  status: () => service.status(),
  start: () => service.start(),
  pause: () => service.pause(),
  suspend: () => service.suspend(),
  resume: () => service.resume(),
  search: (p: SearchParams) => service.search(p)
}
export type SemanticMethods = typeof methods

serve(methods)
