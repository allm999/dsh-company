import { fetchFor } from './net.mjs'
import { readRelayData } from './relay-usage.mjs'

export function createCallLedger(db, billingProfiles) {
  db.exec(`CREATE TABLE IF NOT EXISTS model_calls (
    id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT,
    channel TEXT NOT NULL, actor TEXT, task_id INTEGER, node_id INTEGER, meeting_id TEXT,
    profile_id TEXT, model TEXT, request_ids TEXT DEFAULT '[]',
    tokens_in INTEGER, tokens_out INTEGER, tokens_total INTEGER,
    status TEXT NOT NULL DEFAULT 'running', quota INTEGER
  );`)
  db.prepare("UPDATE model_calls SET status='interrupted' WHERE status='running'").run()
  const insert = db.prepare('INSERT INTO model_calls (started_at,channel,actor,task_id,node_id,meeting_id,profile_id,model) VALUES (?,?,?,?,?,?,?,?)')
  const finish = db.prepare('UPDATE model_calls SET finished_at=?,status=?,request_ids=?,tokens_in=?,tokens_out=?,tokens_total=? WHERE id=?')
  const number = value => Number.isFinite(value) && value >= 0 ? value : null
  function start(meta) {
    const id = insert.run(new Date().toISOString(), meta.channel, meta.actor ?? null, meta.taskId ?? null, meta.nodeId ?? null,
      meta.meetingId ?? null, meta.profileId ?? null, meta.model ?? null).lastInsertRowid
    return (status, response, json) => {
      const ids = [...new Set(['x-new-api-request-id', 'x-oneapi-request-id', 'x-request-id'].map(key => response?.headers.get(key))
        .concat(json?.id).filter(value => typeof value === 'string' && value && value.length < 256))]
      const usage = json?.usage
      finish.run(new Date().toISOString(), status, JSON.stringify(ids), number(usage?.prompt_tokens),
        number(usage?.completion_tokens), number(usage?.total_tokens), id)
    }
  }
  let sync
  let lastSync = 0
  let syncError = ''
  async function reconcile() {
    if (sync) return sync
    if (Date.now() - lastSync < 60000) return
    sync = (async () => {
      syncError = ''
      for (const profile of billingProfiles()) {
        const pending = db.prepare("SELECT id,request_ids FROM model_calls WHERE profile_id=? AND quota IS NULL AND request_ids<>'[]' ORDER BY id DESC LIMIT 500").all(profile.id)
        if (!pending.length) continue
        try {
          const events = await readRelayData(new URL('/api/log/token', profile.baseUrl), { Authorization: 'Bearer ' + profile.apiKey }, profile.proxy)
          const charges = new Map()
          const seen = new Set()
          for (const event of events) {
            if (event.type !== 2 || !event.request_id || !Number.isFinite(event.quota) || event.quota < 0) continue
            if (event.id != null && seen.has(event.id)) continue
            if (event.id != null) seen.add(event.id)
            charges.set(event.request_id, (charges.get(event.request_id) ?? 0) + event.quota)
          }
          const update = db.prepare('UPDATE model_calls SET quota=? WHERE id=?')
          for (const row of pending) {
            const match = JSON.parse(row.request_ids).find(id => charges.has(id))
            if (match) update.run(charges.get(match), row.id)
          }
        } catch {
          syncError = '中转站账单暂不可用，已核对记录仍可查看。'
        }
      }
      lastSync = Date.now()
    })().finally(() => { sync = undefined })
    return sync
  }
  return {
    start,
    async list({ taskId, meetingId, before } = {}) {
      await reconcile()
      const totals = db.prepare(`SELECT COUNT(*) AS calls, SUM(tokens_total) AS tokens, SUM(quota) AS quota,
        COUNT(*) - COUNT(quota) AS unpriced FROM model_calls
        WHERE (? IS NULL OR task_id=?) AND (? IS NULL OR meeting_id=?)`)
        .get(taskId ?? null, taskId ?? null, meetingId ?? null, meetingId ?? null)
      const rows = db.prepare('SELECT * FROM model_calls WHERE (? IS NULL OR task_id=?) AND (? IS NULL OR meeting_id=?) AND (? IS NULL OR id<?) ORDER BY id DESC LIMIT 101')
        .all(taskId ?? null, taskId ?? null, meetingId ?? null, meetingId ?? null, before ?? null, before ?? null)
      return { calls: rows.slice(0, 100).map(row => ({ ...row, request_ids: JSON.parse(row.request_ids) })), more: rows.length > 100, totals, syncError }
    },
  }
}

export async function requestModel(target, options, meta, ledger) {
  const complete = ledger?.start({ ...meta, profileId: target.profileId, model: target.model })
  let response, payload
  try {
    response = await fetchFor(target, target.baseUrl.replace(/\/+$/, '') + '/chat/completions', options)
    payload = await response.json()
  } catch (error) {
    complete?.('failed', response)
    throw error
  }
  complete?.(response.ok && !payload?.error ? 'done' : 'failed', response, payload)
  return { response, payload }
}
