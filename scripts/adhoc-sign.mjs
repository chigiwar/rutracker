import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/** electron-builder hook: signs the macOS app without a certificate. */
export default function ({ appOutDir, packager, electronPlatformName }) {
  if (electronPlatformName !== 'darwin') return
  const app = join(appOutDir, `${packager.appInfo.productFilename}.app`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
}
