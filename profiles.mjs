import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * 多 API 档案管理：一个工作台可以挂任意多个官方 / 中转站端点，
 * 每个岗位绑定到其中一个档案 + 模型。
 * 档案改动对 relay 立即可见，不需要重启组织。
 */
export const RELAY_ROLES = ['ceo', 'analyst', 'engineer', 'qa', 'operations']

const DEFAULT_PROFILE_NAME = '默认端点'
const BUILTIN_NAMES = ['CEO', 'Analyst', 'Engineer', 'QA', 'Operations']

export function createProfiles({ file, fallback = {} }) {
  let cached = null
  let cachedAt = 0

  function load() {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (!data || typeof data !== 'object') return null
      if (!Array.isArray(data.profiles)) data.profiles = []
      if (!data.assignments || typeof data.assignments !== 'object') data.assignments = {}
      return data
    } catch {
      return null
    }
  }

  function save(data) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
    cached = data
    cachedAt = Date.now()
  }

  function bootstrap() {
    let data = load()
    if (data) return data
    data = { version: 1, profiles: [], assignments: {} }
    if (fallback.baseUrl && fallback.apiKey) {
      const id = 'p_main'
      data.profiles.push({
        id,
        name: fallback.name || DEFAULT_PROFILE_NAME,
        type: 'openai',
        baseUrl: fallback.baseUrl,
        apiKey: fallback.apiKey,
        models: fallback.models || [],
        enabled: true,
      })
      for (const role of RELAY_ROLES) data.assignments[role] = { profileId: id, model: fallback.model || '' }
    }
    save(data)
    return data
  }

  function data() {
    // 档案很小，直接读盘，保证外部改动即时生效
    return load() || bootstrap()
  }

  function find(id) {
    return data().profiles.find(profile => profile.id === id) || null
  }

  function resolve(actor) {
    const all = data()
    const assignment = all.assignments[actor]
    if (!assignment || !assignment.profileId) return null
    const profile = all.profiles.find(item => item.id === assignment.profileId)
    if (!profile || !profile.enabled) return null
    if (!profile.baseUrl || !profile.apiKey) return null
    return {
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
      model: assignment.model || '',
      proxy: profile.proxy || '',
      profileName: profile.name,
      profileId: profile.id,
    }
  }

  function list() {
    const all = data()
    return {
      profiles: all.profiles.map(profile => ({
        id: profile.id,
        name: profile.name,
        type: profile.type || 'openai',
        baseUrl: profile.baseUrl,
        proxy: profile.proxy || '',
        apiKeyMask: mask(profile.apiKey),
        hasKey: Boolean(profile.apiKey),
        models: profile.models || [],
        enabled: profile.enabled !== false,
        lastTest: profile.lastTest || null,
      })),
      assignments: all.assignments,
      roles: RELAY_ROLES,
      employees: roster(all),
    }
  }

  function roster(all) {
    const stored = all.employees || {}
    return [
      ...RELAY_ROLES.map((id, index) => ({ id, role: BUILTIN_NAMES[index], reportsTo: id === 'ceo' ? null : 'ceo', ...stored[id], builtin: true })),
      ...Object.values(stored).filter(employee => !RELAY_ROLES.includes(employee.id)),
    ]
  }

  function saveEmployee(input) {
    const all = data()
    const employees = roster(all)
    const previous = employees.find(employee => employee.id === input.id)
    if (input.id && !previous) throw new Error('员工不存在')
    const id = previous?.id || 'employee-' + randomUUID()
    const role = String(input.role || '').trim().slice(0, 80)
    const goal = String(input.goal || '').trim().slice(0, 3000)
    const reportsTo = input.reportsTo || null
    if (!role) throw new Error('请输入员工名称或岗位')
    const byId = new Map(employees.map(employee => [employee.id, employee]))
    const seen = new Set([id])
    for (let manager = reportsTo; manager; manager = byId.get(manager).reportsTo) {
      if (seen.has(manager) || !byId.has(manager)) throw new Error('汇报对象无效或形成循环')
      seen.add(manager)
    }
    const profileId = String(input.profileId || '')
    const model = String(input.model || '').trim().slice(0, 120)
    if (profileId && !all.profiles.some(profile => profile.id === profileId)) throw new Error('模型档案不存在')
    if (!previous?.builtin && (!profileId || !model)) throw new Error('请为自定义员工指定模型档案和模型')
    const temporary = !previous?.builtin && Boolean(input.temporary)
    const taskId = temporary ? (input.taskId ?? null) : null
    const employee = { id, role, goal, reportsTo, temporary, taskId }
    ;(all.employees ||= {})[id] = employee
    all.assignments[id] = { profileId, model }
    save(all)
    return employee
  }

  function temporaryModel(input) {
    const all = data()
    if (input !== undefined) {
      if (!input || typeof input !== 'object') throw new Error('无效的临时工模型配置')
      const profileId = String(input.profileId || '')
      const model = String(input.model || '').trim().slice(0, 120)
      if (profileId && (!model || !all.profiles.some(profile => profile.id === profileId && profile.enabled && profile.apiKey && ['openai', 'custom', undefined].includes(profile.type)))) {
        throw new Error('请选择已启用的兼容模型档案，并填写模型 ID')
      }
      all.temporaryModel = profileId ? { profileId, model } : { profileId: '', model: 'deepseek-flash' }
      save(all)
    }
    return all.temporaryModel || { profileId: '', model: 'deepseek-flash' }
  }

  function upsert(input) {
    const all = data()
    const id = typeof input.id === 'string' && input.id ? input.id : 'p_' + randomUUID().slice(0, 8)
    const index = all.profiles.findIndex(profile => profile.id === id)
    const prev = index >= 0 ? all.profiles[index] : null
    const baseUrl = String(input.baseUrl ?? prev?.baseUrl ?? '').trim()
    if (!baseUrl) throw new Error('Base URL 不能为空')
    let parsed
    try { parsed = new URL(baseUrl) } catch { throw new Error('Base URL 格式无效') }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Base URL 必须是 http/https')
    if (parsed.username || parsed.password) throw new Error('Base URL 不能包含账号密码')

    const rawKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    if (rawKey && (rawKey.length < 8 || /\s/.test(rawKey))) throw new Error('API Key 格式无效')

    const profile = {
      id,
      name: String(input.name ?? prev?.name ?? '端点').trim().slice(0, 40) || '端点',
      type: ['openai', 'anthropic', 'gemini', 'custom'].includes(input.type) ? input.type : (prev?.type || 'openai'),
      baseUrl,
      apiKey: rawKey || prev?.apiKey || '',
      models: Array.isArray(input.models) ? input.models.filter(m => typeof m === 'string' && m).slice(0, 300) : (prev?.models || []),
      proxy: (() => {
        const raw = typeof input.proxy === 'string' ? input.proxy.trim() : (prev?.proxy || '');
        if (!raw) return '';
        let parsed;
        try { parsed = new URL(raw) } catch { throw new Error('代理地址格式无效（例：http://127.0.0.1:7890）') }
        if (!['http:', 'https:', 'socks5:'].includes(parsed.protocol)) throw new Error('代理只支持 http/https/socks5');
        return raw;
      })(),
      enabled: input.enabled === undefined ? (prev?.enabled !== false) : Boolean(input.enabled),
      lastTest: prev?.lastTest || null,
    }
    if (index >= 0) all.profiles[index] = profile
    else all.profiles.push(profile)
    save(all)
    return { profile: { ...profile, apiKey: undefined, apiKeyMask: mask(profile.apiKey), hasKey: Boolean(profile.apiKey) } }
  }

  function remove(id) {
    const all = data()
    const index = all.profiles.findIndex(profile => profile.id === id)
    if (index < 0) throw new Error('档案不存在')
    all.profiles.splice(index, 1)
    for (const role of Object.keys(all.assignments)) {
      if (all.assignments[role]?.profileId === id) all.assignments[role] = { profileId: '', model: '' }
    }
    save(all)
    return { removed: id }
  }

  function assign(input) {
    if (!input || typeof input !== 'object') throw new Error('无效的岗位绑定')
    const all = data()
    for (const [role, value] of Object.entries(input)) {
      if (!RELAY_ROLES.includes(role)) throw new Error('未知岗位：' + role)
      const profileId = typeof value?.profileId === 'string' ? value.profileId : ''
      const model = typeof value?.model === 'string' ? value.model.trim().slice(0, 120) : ''
      if (profileId && !all.profiles.some(profile => profile.id === profileId)) throw new Error('档案不存在：' + profileId)
      all.assignments[role] = { profileId, model }
    }
    save(all)
    return { assignments: all.assignments }
  }

  function recordTest(id, result) {
    const all = data()
    const profile = all.profiles.find(item => item.id === id)
    if (!profile) return
    profile.lastTest = { ...result, at: new Date().toISOString() }
    if (Array.isArray(result.models) && result.models.length) {
      profile.models = [...new Set([...(profile.models || []), ...result.models])].slice(0, 300)
    }
    save(all)
  }

  function candidates() {
    const all = data()
    const set = new Set()
    for (const profile of all.profiles) for (const model of profile.models || []) set.add(model)
    for (const assignment of Object.values(all.assignments)) if (assignment?.model) set.add(assignment.model)
    return [...set]
  }

  return { list, resolve, upsert, remove, assign, saveEmployee, temporaryModel, recordTest, find, candidates, path: file }
}

function mask(key) {
  if (!key) return ''
  if (key.length <= 12) return '****'
  return key.slice(0, 6) + '…' + key.slice(-6)
}
