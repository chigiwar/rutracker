import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { type Api, API_METHODS, type ApiMethod, type ApiReply, channel, PROGRESS_CHANNEL } from '../shared/api.ts'
import type { ImportProgress } from '../shared/types.ts'

const invoke = (method: ApiMethod) => async (...args: unknown[]) => {
  const reply: ApiReply = await ipcRenderer.invoke(channel(method), ...args)
  if ('error' in reply) throw new Error(reply.error)
  return reply.value
}

const api: Api = {
  ...(Object.fromEntries(API_METHODS.map((method) => [method, invoke(method)])) as unknown as Pick<Api, ApiMethod>),
  onImportProgress(cb) {
    const listener = (_event: unknown, progress: ImportProgress) => cb(progress)
    ipcRenderer.on(PROGRESS_CHANNEL, listener)
    return () => void ipcRenderer.off(PROGRESS_CHANNEL, listener)
  },
  pathForFile: (file) => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('api', api)
