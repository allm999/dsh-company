import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export function launchHarness(config, prompt, cwd, {chat = false} = {}) {
  const {kind = 'dsh', bin, apiKey, codex, claude, chatPatch} = config
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(CODEX_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$)/i.test(key)) delete env[key]
  }
  let executable, args
  if (kind === 'dsh') {
    if (!existsSync(bin) || !apiKey) throw new Error('本地 DSH 未安装，或设置中没有可用的 DeepSeek 官方档案。')
    env.DSH_HOME ||= join(homedir(), '.dsh')
    env.DEEPSEEK_API_KEY = apiKey
    executable = process.execPath
    args = [bin, '--profile', 'headless', ...(chat ? ['--patch', chatPatch] : []), '-']
  } else if (kind === 'codex' && codex) {
    executable = codex
    args = ['exec', '--skip-git-repo-check', '--sandbox', chat ? 'read-only' : 'workspace-write', '-']
  } else if (kind === 'claude' && claude) {
    executable = claude
    args = ['--print', ...(chat ? ['--tools', ''] : ['--permission-mode', 'default'])]
  } else {
    throw new Error('所选 Harness 未安装。')
  }
  const child = spawn(executable, args, { cwd, env, windowsHide: true })
  child.stdin.on('error', () => {})
  child.stdin.end(prompt, 'utf8')
  return child
}
