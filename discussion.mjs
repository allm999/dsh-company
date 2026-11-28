import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { requestModel } from './call-ledger.mjs'

const defaultModels = ['gpt-6.2-sol', 'claude-sonnet-5-5', 'deepseek-v4.1-flash', 'gpt-6.2-astra', 'gpt-6-astra', 'gpt-6.1-sol']

export function createDiscussions(directory, config, profiles, defaultModel, ledger) {
  mkdirSync(directory, { recursive: true })
  const configuredModels = config.COMPANY_DISCUSSION_MODELS?.split(',').map(model => model.trim()).filter(Boolean)
  const models = [...new Set(configuredModels?.length ? configuredModels : defaultModels)].slice(0, 6)
  function candidates() {
    if (!profiles) return models.filter(() => config.API_KEY && config.API_BASE_URL).map(model => ({
      id: model, model, label: model, baseUrl: config.API_BASE_URL, apiKey: config.API_KEY,
    }))
    const settings = profiles.list()
    const preferred = settings.assignments.ceo
    return settings.profiles.flatMap(profile => {
      if (!profile.enabled || !profile.hasKey || profile.lastTest?.ok === false) return []
      if (!['openai', 'custom'].includes(profile.type)) return []
      const raw = profiles.find(profile.id)
      if (!raw?.apiKey || !raw.baseUrl) return []
      const assigned = Object.values(settings.assignments).filter(item => item?.profileId === profile.id).map(item => item.model)
      const ids = [...new Set([...profile.models, ...assigned, ...(profile.id === 'p_main' && !profile.models.length ? models : [])])].filter(Boolean)
      return ids.map(model => ({
        id: profile.id + ':' + model, model, label: profile.name + ' · ' + model, profileId: profile.id,
        preferred: preferred?.profileId === profile.id && preferred.model === model,
        baseUrl: raw.baseUrl, apiKey: raw.apiKey, proxy: raw.proxy,
      }))
    }).sort((a, b) => Number(b.preferred) - Number(a.preferred))
  }
  function employeeChoices(taskId) {
    const settings = profiles?.list()
    const options = candidates()
    return (settings?.employees || []).filter(employee => !employee.taskId || employee.taskId === taskId).flatMap(employee => {
      const binding = settings.assignments[employee.id]
      const model = binding?.profileId && binding.model
        ? options.find(option => option.profileId === binding.profileId && option.model === binding.model)
        : employee.builtin ? defaultModel?.() : null
      if (!model) return []
      return [{ ...model, id: employee.id, employee, label: employee.role + ' · ' + model.model }]
    })
  }
  let active
  let activeMeeting
  const replying = new Set()
  const file = id => join(directory, id + '.json')
  function save(meeting) {
    const filename = file(meeting.id)
    writeFileSync(filename + '.tmp', JSON.stringify(meeting), 'utf8')
    renameSync(filename + '.tmp', filename)
  }
  function get(id) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return null
    try {
      const meeting = JSON.parse(readFileSync(file(id), 'utf8'))
      if (meeting.status === 'running' && active !== id) {
        meeting.status = 'interrupted'
      }
      return meeting
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }
  async function complete(target, instruction, text, meeting, channel = 'meeting') {
    const {model, apiKey} = target
    const {response, payload} = await requestModel(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: instruction }, { role: 'user', content: text }],
        max_tokens: 1200,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(90000),
    }, { channel, taskId: meeting.taskId, meetingId: meeting.id, actor: target.employee?.id ?? (target.seat ? 'seat-' + target.seat : null) }, ledger)
    if (!response.ok) throw new Error('中转站 HTTP ' + response.status)
    const answer = payload.choices?.[0]?.message?.content
    if (typeof answer !== 'string' || !answer.trim()) throw new Error('中转站返回空内容')
    return { content: answer.trim(), tokens: Number.isFinite(payload.usage?.total_tokens) ? payload.usage.total_tokens : null }
  }
  function remarks(meeting) {
    return (meeting.remarks || []).slice(-12).map(entry => entry.author + '：' + entry.text).join('\n\n')
  }
  async function run(meeting, choices) {
    try {
      let participants = choices.map((choice, index) => ({ ...choice, seat: index + 1 }))
      for (const round of [1, 2]) {
        const context = meeting.messages.filter(message => message.content).map(message => '席位 ' + message.seat + ' ' + message.model + '：' + message.content.slice(0, 2500)).join('\n\n')
        const results = await Promise.all(participants.map(async participant => {
          const { model, seat, profileId, employee } = participant
          const identity = employee ? '你以员工「' + employee.role + '」参会。职责：' + employee.goal + '\n' : ''
          let result
          try {
            const reply = await complete(participant,
              identity + (round === 1 ? '独立分析议题，提出建议、关键依据和风险。用中文简洁回答。' : '评议其他员工的观点，指出分歧和不确定性，并修订建议。用中文简洁回答。'),
              '议题：' + meeting.topic + (context ? '\n\n上一轮发言：\n' + context : '') + '\n\n参会人补充：\n' + remarks(meeting), meeting)
            result = { model, seat, profileId, round, ...reply }
          } catch (error) {
            result = { model, seat, profileId, round, error: /^中转站/.test(error.message) ? error.message : '调用超时或连接失败' }
          }
          meeting.messages.push({ ...result, employeeId: employee?.id, employeeName: employee?.role })
          save(meeting)
          return result
        }))
        const healthy = participants.filter(participant => results.some(result => result.seat === participant.seat && result.content))
        if (healthy.length) participants = healthy
        else if (round === 1) throw new Error('所选模型均未成功回复，请检查中转站配置。')
      }
      const transcript = meeting.messages.filter(message => message.content).map(message =>
        '第 ' + message.round + ' 轮 · 席位 ' + message.seat + ' ' + message.model + '：' + message.content.slice(0, 2500)).join('\n\n')
      for (const participant of new Map(participants.map(item => [item.id, item])).values()) {
        try {
          const synthesis = await complete(participant,
            '综合讨论，输出共识、仍有分歧、风险和建议的后续步骤。保留不确定性，不虚构证据。用中文回答。',
            '议题：' + meeting.topic + '\n\n' + transcript + '\n\n参会人补充：\n' + remarks(meeting), meeting, 'meeting-summary')
          meeting.consensus = synthesis.content
          meeting.synthesis = { model: participant.model, profileId: participant.profileId, tokens: synthesis.tokens }
          break
        } catch {
          // A different available model may still produce the synthesis.
        }
      }
      if (!meeting.consensus) throw new Error('模型发言已保存，但共识生成失败。')
      meeting.status = 'done'
    } catch (error) {
      meeting.status = 'failed'
      meeting.error = error.code ? '无法保存讨论，请检查本机数据目录。' : error.message
    } finally {
      try { save(meeting) } finally { active = undefined; activeMeeting = undefined }
    }
  }
  return {
    catalog: () => candidates().map(({ id, model, label }) => ({ id, model, label })),
    employeeCatalog: taskId => employeeChoices(taskId).map(({ id, label, model }) => ({ id, label, model })),
    chatTarget: (mode, id) => (mode === 'employee' ? employeeChoices() : candidates()).find(item => item.id === id),
    list() {
      return readdirSync(directory).filter(name => /^[a-f0-9-]{36}\.json$/.test(name))
        .map(name => ({ id: name.slice(0, -5), updated: statSync(join(directory, name)).mtimeMs }))
        .sort((a, b) => b.updated - a.updated).slice(0, 100)
        .map(({ id }) => get(id)).filter(Boolean)
        .map(({ id, topic, createdAt, status, taskId }) => ({ id, topic, createdAt, status, taskId }))
    },
    get,
    async participate(body) {
      const id = body?.id
      const text = typeof body?.text === 'string' ? body.text.trim() : ''
      const meeting = activeMeeting?.id === id ? activeMeeting : get(id)
      if (!meeting || !text || text.length > 4000) throw new Error('请选择会议并输入 1 到 4000 字符。')
      const entry = { author: '你', text, createdAt: new Date().toISOString() }
      if (body.mode === 'remark') {
        if (meeting.status !== 'running') throw new Error('本轮会议已结束，请改用会后追问。')
        const history = (meeting.remarks ||= [])
        history.push(entry)
        save(meeting)
        return { message: '发言已记录，后续发出的模型请求会读取。' }
      }
      if (body.mode !== 'followup' || meeting.status === 'running') throw new Error('请在本轮会议结束后追问。')
      if (replying.has(id)) throw new Error('本场会议正在生成回复。')
      if (meeting.employees?.length && !meeting.employees.some(employee => employee.id === body.employeeId)) {
        throw new Error('请选择本场会议的参会员工。')
      }
      const choice = body.employeeId
        ? employeeChoices(meeting.taskId).find(item => item.id === body.employeeId)
        : candidates().find(item => item.id === body.modelId)
      if (!choice) throw new Error('请选择可用的回复模型。')
      replying.add(id)
      try {
        const transcript = meeting.messages.filter(item => item.content).slice(-12)
          .map(item => item.model + '：' + item.content.slice(0, 2000)).join('\n\n')
        const identity = choice.employee ? '你的员工身份为「' + choice.employee.role + '」，职责：' + choice.employee.goal + '\n' : ''
        const reply = await complete(choice, identity + '你是会议参与者。根据会议记录回答最新追问，指出记录中的不确定性。用中文回答。',
          '议题：' + meeting.topic + '\n\n发言：\n' + transcript + '\n\n原会议结论：\n' + meeting.consensus
          + '\n\n此前追问和补充：\n' + remarks(meeting) + '\n\n最新追问：\n' + text, meeting, 'meeting-followup')
        const history = (meeting.remarks ||= [])
        history.push(entry, { author: choice.label, text: reply.content, tokens: reply.tokens, createdAt: new Date().toISOString() })
        save(meeting)
        return { message: '追问和回复已保存。' }
      } finally {
        replying.delete(id)
      }
    },
    start(body) {
      if (active) throw new Error('已有一场讨论正在进行，请在历史中打开它。')
      const employeeMode = Array.isArray(body?.employeeIds)
      const available = new Map((employeeMode ? employeeChoices(body.taskId) : candidates()).map(option => [option.id, option]))
      const topic = typeof body?.topic === 'string' ? body.topic.trim() : ''
      const selected = employeeMode ? [...new Set(body.employeeIds)] : Array.isArray(body?.models) ? body.models : []
      if (!topic || topic.length > 6000) throw new Error('请输入 1 到 6000 字符的议题。')
      if (selected.length < 2 || selected.length > 6 || selected.some(id => !available.has(id))) throw new Error('请选择 2 到 6 名配置了可用模型的参会者。')
      const choices = selected.map(id => available.get(id))
      const meeting = { id: randomUUID(), createdAt: new Date().toISOString(), topic, taskId: body.taskId, employees: employeeMode ? choices.map(({ employee, model }) => ({ id: employee.id, role: employee.role, model })) : [], models: choices.map(choice => choice.model), messages: [], consensus: '', status: 'running' }
      save(meeting)
      active = meeting.id
      activeMeeting = meeting
      void run(meeting, choices).catch(error => console.error('[company discussion]', error.code || error.name))
      return meeting
    }
  }
}
