import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { type Api, API_METHODS, type ApiMethod, type ApiReply, channel, DROPPED_CHANNEL, PROGRESS_CHANNEL, SEMANTIC_CHANNEL } from '../shared/api.ts'

const invoke = (method: ApiMethod) => async (...args: unknown[]) => {
  const reply: ApiReply = await ipcRenderer.invoke(channel(method), ...args)
  if ('error' in reply) throw new Error(reply.error)
  return reply.value
}

const listen = <T>(name: string) => (cb: (value: T) => void) => {
  const listener = (_event: unknown, value: T) => cb(value)
  ipcRenderer.on(name, listener)
  return () => void ipcRenderer.off(name, listener)
}

const api: Api = {
  ...(Object.fromEntries(API_METHODS.map((method) => [method, invoke(method)])) as unknown as Pick<Api, ApiMethod>),
  onImportProgress: listen(PROGRESS_CHANNEL),
  onSemanticStatus: listen(SEMANTIC_CHANNEL),
  pathForFile(file) {
    const path = webUtils.getPathForFile(file)
    // Synchronous, so that main has approved the path before the page can pass it to startImport.
    if (path) ipcRenderer.sendSync(DROPPED_CHANNEL, path)
    return path
  }
}

contextBridge.exposeInMainWorld('api', api)
