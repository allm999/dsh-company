import { readFileSync, appendFileSync, existsSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { readRelayData, RELAY_ORIGIN } from './relay-usage.mjs'
import { requestModel } from './call-ledger.mjs'

/** 会经由本工作台转发模型请求的岗位（engineer 默认走本地 Codex，不在此列也可用） */
export const relayActors = ['ceo', 'analyst', 'engineer', 'qa', 'operations']

/**
 * 员工模型转发。resolve(actor) 返回该岗位当前绑定的 API 档案：
 *   { baseUrl, apiKey, model } —— 档案改动即时生效，不需要重启组织。
 */
export function createEmployeeRelay({ resolve, secret, file, ledger }) {
  let lastSync = 0
  let sync
  const append = row => appendFileSync(file, JSON.stringify(row) + '\n', 'utf8')

  function records() {
    const rows = new Map()
    if (!existsSync(file)) return rows
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue
      try {
        const row = JSON.parse(line)
        rows.set(row.id, { ...rows.get(row.id), ...row })
      } catch { /* 截断记录忽略 */ }
    }
    return rows
  }

  function matchesSecret(value) {
    const expected = Buffer.from('Bearer ' + secret)
    const provided = Buffer.from(value || '')
    return expected.length === provided.length && timingSafeEqual(expected, provided)
  }

  function billingEndpoint() {
    const target = relayActors.map(role => resolve(role)).find(item => item && new URL(item.baseUrl).origin === RELAY_ORIGIN)
    return target || null
  }

  async function forward(actor, authorization, body) {
    if (!relayActors.includes(actor) || !matchesSecret(authorization)) {
      return { status: 403, payload: { error: { message: '无效的本地模型授权' } } }
    }
    const target = resolve(actor)
    if (!target) {
      return { status: 503, payload: { error: { message: '岗位 ' + actor + ' 尚未绑定可用的 API 档案，请到「设置」里配置' } } }
    }
    if (body?.stream || typeof body?.model !== 'string' || !Array.isArray(body.messages)) {
      return { status: 400, payload: { error: { message: '无效的员工模型请求' } } }
    }
    // 档案里指定的模型优先，这样换模型不必重启组织
    const model = target.model || body.model
    const { response, payload } = await requestModel({ ...target, model }, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + target.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, model }),
      redirect: 'error',
      signal: AbortSignal.timeout(85000),
    }, { channel: 'employee-relay', actor }, ledger)
    const ids = [...new Set([
      response.headers.get('x-new-api-request-id'),
      response.headers.get('x-oneapi-request-id'),
      response.headers.get('x-request-id'),
      payload?.id,
    ].filter(id => typeof id === 'string' && id.length < 256))]
    if (ids.length) {
      try { append({ id: ids[0], ids, actor, model, profile: target.profileName, ts: new Date().toISOString() }) }
      catch (error) { console.error('[company billing] failed to record request', error.code || error.name) }
    }
    return { status: response.status, payload }
  }

  async function reconcile() {
    if (Date.now() - lastSync < 30000) return
    const target = billingEndpoint()
    if (!target) return
    if (!sync) {
      sync = (async () => {
        const rows = records()
        if (!rows.size) return
        const data = await readRelayData(new URL('/api/log/token', new URL(target.baseUrl)), { Authorization: 'Bearer ' + target.apiKey }, target.proxy)
        if (!Array.isArray(data)) throw new Error('对账端点未返回可读日志')
        const charged = new Map()
        for (const event of data) {
          if (event.type !== 2 || !event.request_id || !Number.isFinite(event.quota) || event.quota < 0) continue
          const entry = charged.get(event.request_id) || { quota: 0, ids: new Set() }
          if (event.id != null && entry.ids.has(event.id)) continue
          entry.ids.add(event.id)
          entry.quota += event.quota
          charged.set(event.request_id, entry)
        }
        for (const row of rows.values()) {
          const match = row.ids?.find(id => charged.has(id))
          if (!match) continue
          const quota = charged.get(match).quota
          if (quota !== row.quota) append({ id: row.id, quota })
        }
        lastSync = Date.now()
      })().finally(() => { sync = undefined })
    }
    await sync
  }

  async function usage() {
    let error
    try { await reconcile() } catch { error = '对账日志暂不可用，显示上次已核对记录。' }
    const totals = new Map()
    for (const row of records().values()) {
      const key = JSON.stringify([row.actor, row.model, row.profile || ''])
      const item = totals.get(key) || { actor: row.actor, model: row.model, profile: row.profile || '', matched: 0, pending: 0, quota: 0 }
      if (Number.isFinite(row.quota)) {
        item.matched++
        item.quota += row.quota
      } else item.pending++
      totals.set(key, item)
    }
    return { totals: [...totals.values()], error }
  }

  return { forward, usage }
}
