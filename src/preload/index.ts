import { contextBridge } from 'electron'

// The typed IPC surface (window.api) is added by later tasks.
contextBridge.exposeInMainWorld('api', {})
