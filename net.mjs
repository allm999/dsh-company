import { ProxyAgent, fetch as undiciFetch } from 'undici'

/** 按 profile 的 proxy 字段发请求；没配代理就走直连 */
export function fetchFor(profile, url, options = {}) {
  const proxy = typeof profile === 'string' ? profile : profile?.proxy
  if (!proxy) return fetch(url, options)
  return undiciFetch(url, { ...options, dispatcher: new ProxyAgent(proxy) })
}
