import { runImport } from '../core/importer.ts'
import { sendEvent, serve } from './rpc.ts'

const abort = new AbortController()

/** Main starts this process anew for every import. */
const methods = {
  run: (xzPath: string, dbPath: string, allowOlder: boolean) =>
    runImport({ xzPath, dbPath, allowOlder, signal: abort.signal, onProgress: sendEvent }),
  cancel: () => abort.abort()
}
export type ImporterMethods = typeof methods

serve(methods)
