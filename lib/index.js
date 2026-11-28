import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'company'

export function apply(ctx, config = {}) {
  if (config.enabled === false) return

  ctx.effect(() => {
    let disposed = false
    let child
    void (async () => {
      try {
        await fetch('http://127.0.0.1:3847/', { signal: AbortSignal.timeout(1000) })
        return
      } catch {
        if (disposed) return
      }
      const cwd = config.root ? resolve(config.root, 'genesis') : fileURLToPath(new URL('../', import.meta.url))
      child = spawn(config.node || 'node', ['server.mjs', '--no-open'], {
        cwd, windowsHide: true, stdio: 'ignore',
      })
      child.on('error', error => console.error('[dsh-company]', error.message))
    })()
    return () => {
      disposed = true
      child?.kill()
    }
  }, 'dsh-company: local workbench')
}
