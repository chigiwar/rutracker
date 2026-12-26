/** Folder of llama-server in vendor/llama. electron-builder.yml writes it as `${os}-${arch}`, so macOS is `mac`. */
export const llamaFolder = (platform: string, arch: string): string => `${platform === 'darwin' ? 'mac' : platform}-${arch}`
