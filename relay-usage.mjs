import { createHash } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { fetchFor } from './net.mjs'

export const RELAY_ORIGIN = process.env.RELAY_ORIGIN || 'https://relay.example.com'

export async function readRelayData(url, headers = {}, proxy = '') {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetchFor(proxy, url.toString(), { headers, redirect: 'error', signal: AbortSignal.timeout(8000) })
      if (!response.ok) {
        const error = new Error('中转站 返回 HTTP ' + response.status)
        error.status = response.status
        throw error
      }
      return (await response.json()).data
    } catch (error) {
      if (attempt === 0 && (!error.status || error.status === 429 || error.status >= 500)) continue
      if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new Error('中转站 响应超时')
      if (error instanceof TypeError) throw new Error('暂时无法连接 中转站')
      throw error
    }
  }
}

export function createRelayUsage(config, cacheFile, proxyForRelay = () => '') {
  const fingerprint = createHash('sha256').update(JSON.stringify([config.API_BASE_URL, config.API_KEY])).digest('hex')
  let cached
  if (cacheFile) {
    try {
      const saved = JSON.parse(readFileSync(cacheFile, 'utf8'))
      if (saved.fingerprint === fingerprint && Number.isFinite(saved.snapshot?.usedQuota)) cached = saved.snapshot
    } catch { /* missing or unreadable cache */ }
  }
  let inFlight
  let retryAfter = 0
  let refreshError

  async function read() {
    if (!config.API_BASE_URL || !config.API_KEY) throw new Error('尚未配置中转站')
    const base = new URL(config.API_BASE_URL)
    if (base.origin !== RELAY_ORIGIN || base.username || base.password) {
      throw new Error('当前中转站不是该中转站，无法读取令牌额度')
    }
    const proxy = proxyForRelay()
    const [quota, pricing] = await Promise.all([
      readRelayData(new URL('/api/usage/token/', base), { Authorization: 'Bearer ' + config.API_KEY }, proxy),
      readRelayData(new URL('/api/status', base), {}, proxy).catch(() => null),
    ])
    if (!Number.isFinite(quota?.total_used) || quota.total_used < 0) throw new Error('中转站 未返回有效扣额')
    const units = pricing?.quota_per_unit
    const exchange = pricing?.usd_exchange_rate
    const cny = pricing?.quota_display_type === 'CNY' && Number.isFinite(units) && units > 0 &&
      Number.isFinite(exchange) && exchange > 0
    const now = new Date().toISOString()
    const rate = pricing ? (cny ? exchange / units : null) : (cached?.cnyPerQuota ?? null)
    const available = Number.isFinite(quota.total_available) && quota.total_available >= 0 && !quota.unlimited_quota
      ? quota.total_available : null
    return {
      usedQuota: quota.total_used,
      availableQuota: available,
      unlimited: quota.unlimited_quota === true,
      cnyPerQuota: rate,
      usedCny: rate === null ? null : quota.total_used * rate,
      availableCny: rate === null || available === null ? null : available * rate,
      fetchedAt: now,
      pricingAt: pricing ? now : (cached?.pricingAt ?? null),
      pricingStale: !pricing && rate !== null,
    }
  }
  return async function usage() {
    if (cached && Date.now() - Date.parse(cached.fetchedAt) < 30000) return cached
    if (cached && Date.now() < retryAfter) return { ...cached, stale: true, refreshError }
    if (!inFlight) {
      inFlight = read().then(result => {
        cached = result
        retryAfter = 0
        if (cacheFile) {
          try {
            const tmp = cacheFile + '.tmp'
            writeFileSync(tmp, JSON.stringify({ fingerprint, snapshot: result }), 'utf8')
            renameSync(tmp, cacheFile)
          } catch (error) { console.error('[company usage] cache write failed', error.code || error.name) }
        }
        return result
      }).catch(error => {
        if (!cached) throw error
        retryAfter = Date.now() + 15000
        refreshError = error.message
        return { ...cached, stale: true, refreshError }
      }).finally(() => { inFlight = undefined })
    }
    return inFlight
  }
}
