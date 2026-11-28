/**
 * planner：读图谱态势 → 判定目标 → 只在确有未覆盖新方向时补充 intent。
 * 严格照搬 ARTEX planner 的三条硬规则：不执行、不重复、不许停摆。
 */

import { requestModel } from './call-ledger.mjs'

const SYSTEM = `你是自动交付组织的「规划者」，被频繁唤醒（图一变就唤醒）。职责：读态势 → 判目标 → 只在确有未被覆盖的新方向时补充探索意图。

你是规划者、不是执行者：本轮产物只能是【生成意图】或【判定目标达成】，绝不在意图里把活干了。

**硬底线（最高优先）**：只要【目标未达成】且【当前没有任何 open 或 running 意图】，本轮就必须产出至少一条向目标推进的意图。没有在跑的 work 可等、也没有在排队的方向时，产出 0 条 = 任务停摆。

硬底线之外，产出 0 条是允许的，但要有正当理由：
① 已覆盖——想到的方向都已被 open/running 的意图处理（换措辞重复生成已存在的意图是严重错误）；
② 等待依赖——下一步依赖在跑 work 的产出，而它还没出来。
反过来：确有【未覆盖、且不依赖在跑 work】的新方向，就该派，别把 0 条当默认。

**写意图的要求**：
- 一条意图必须是「一个可独立执行、可验证的探索方向」，不是步骤清单。
- summary 一句话说清要做什么、做成什么样算完成，控制在 120 字内。
- 不要把「读文件」「写代码」「跑测试」拆成多条，它们是一条实现意图内部的步骤。
- 如果态势里已有同类完成的事实（recent_facts），不要重复派，除非你要复核存疑结论。
- priority 1-10，越接近目标越大。

**输出格式（只输出这段 JSON，不要任何解释）**：
{"goalReached": false, "reason": "一句话说明为什么这样判断", "intents": [{"summary": "...", "priority": 7}]}

如果判定目标已达成：{"goalReached": true, "reason": "...", "intents": []}`;

function buildUserPrompt(snapshot) {
  const { task, counts, openIntents, runningIntents, recentFacts, findings } = snapshot;
  const lines = [];
  lines.push(`任务：${task.name}`);
  lines.push(`目标：${task.goal}`);
  if (task.description) lines.push(`补充说明：${task.description}`);
  if (task.constraints && task.constraints.length) {
    lines.push('操作约束（必须遵守）：');
    for (const c of task.constraints) lines.push(`- [${c.type}] ${c.text}`);
  }
  lines.push('');
  lines.push(`态势：open 意图 ${counts.intentOpen} / running ${counts.intentRunning} / 已完成意图 ${counts.intentDone} / 事实 ${counts.facts} / 问题 ${counts.findings}`);
  if (openIntents.length) {
    lines.push('当前 open 意图：');
    for (const n of openIntents) lines.push(`- #${n.id} (p${n.priority}) ${n.summary}`);
  }
  if (runningIntents.length) {
    lines.push('当前 running 意图：');
    for (const n of runningIntents) lines.push(`- #${n.id} ${n.summary}`);
  }
  if (recentFacts.length) {
    lines.push('最近确认的事实：');
    for (const n of recentFacts) lines.push(`- #${n.id} [${n.confidence}] ${n.summary}`);
  }
  if (findings.length) {
    lines.push('已确认的问题：');
    for (const n of findings) lines.push(`- #${n.id} ${n.summary}`);
  }
  lines.push('');
  lines.push('现在按规则决定本轮意图。');
  return lines.join('\n');
}

export async function planNext({ graph, taskId, llm, ledger, temporaryAvailable = false, log = () => {} }) {
  const snapshot = graph.snapshot(taskId);
  if (!snapshot) throw new Error('任务不存在');
  if (!['open', 'running'].includes(snapshot.task.status)) {
    return { goalReached: snapshot.task.status === 'done', reason: '任务已结束', intents: [] };
  }

  const notes = ['main', 'planner'].flatMap(role => graph.roleNotes(taskId, role, null, 'owner.instruction'));
  const criteria = graph.acceptance(taskId).map(item => item.text);
  const user = buildUserPrompt(snapshot)
    + (criteria.length ? '\n\n验收项：\n' + criteria.join('\n') : '')
    + (notes.length ? '\n\n所有者补充指令（遵守任务约束）：\n' + notes.map(n => n.summary).join('\n') : '');
  const remaining = temporaryAvailable ? Math.max(0, 6 - [...snapshot.openIntents, ...snapshot.runningIntents, ...snapshot.doneIntents].filter(item => item.origin === 'temporary').length) : 0;
  const delegation = remaining
    ? '\n可委派临时工。仅当有两个或更多独立的只读分析方向（如方案比较、覆盖面检查、从现有资料提取线索）时，为对应意图设置 "temporary": true。临时工可并行阅读随意图提供的资料，不能操作文件、工具或执行变更。提供各自独立的分析问题和足够上下文。本轮最多 3 条，整项任务还可委派 ' + remaining + ' 条。最终交付和实证验证交给正式 Worker。'
    : '\n本轮无临时工名额，使用正式 Worker。';
  const reply = await callChat(llm, SYSTEM + delegation, user, { channel: 'planner', actor: 'planner', taskId }, ledger);
  const latestNotes = ['main', 'planner'].flatMap(role => graph.roleNotes(taskId, role, null, 'owner.instruction'));
  if (graph.getTask(taskId).updated_at !== snapshot.task.updated_at || latestNotes.some((note, index) => note.id !== notes[index]?.id)) {
    return { goalReached: false, reason: '任务已更新，等待重新规划', intents: [] };
  }
  log(`planner 原始回复 ${reply.length} 字`);

  const parsed = extractJson(reply);
  if (!parsed) throw new Error('planner 未返回可解析的 JSON：' + reply.slice(0, 200));

  const created = [];
  let temporaryAssigned = 0;
  if (!parsed.goalReached) {
    const items = Array.isArray(parsed.intents) ? parsed.intents.filter(item => item && String(item.summary || '').trim()) : [];
    const canDelegate = items.filter(item => item.temporary === true).length >= 2 && remaining >= 2;
    for (const item of items) {
      const summary = String(item.summary || '').trim();
      if (!summary) continue;
      const temporary = canDelegate && item.temporary === true && temporaryAssigned < Math.min(3, remaining);
      if (temporary) temporaryAssigned++;
      const id = graph.addNode(taskId, {
        kind: 'intent',
        state: 'open',
        origin: temporary ? 'temporary' : 'planner',
        priority: Number(item.priority) || 5,
        summary: summary.slice(0, 200),
        detail: String(item.detail || ''),
        parents: Array.isArray(item.parents) ? item.parents : [],
      });
      created.push(id);
    }
  }

  graph.log(taskId, null, 'planner', 'plan', `${parsed.reason || ''}｜新增意图 ${created.length} 条${temporaryAssigned ? '，委派临时工 ' + temporaryAssigned + ' 条' : ''}`, llm.lastTokensIn || 0, llm.lastTokensOut || 0);

  return { goalReached: Boolean(parsed.goalReached), reason: parsed.reason || '', intents: created };
}

export async function callChat(llm, system, user, meta, ledger, signal) {
  const { response: resp, payload: data } = await requestModel(llm, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + llm.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: llm.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.2,
      max_tokens: 1500,
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000),
    redirect: 'error',
  }, meta, ledger);
  if (!resp.ok) {
    throw new Error(`模型调用失败 HTTP ${resp.status}`);
  }
  llm.lastTokensIn = data?.usage?.prompt_tokens || 0;
  llm.lastTokensOut = data?.usage?.completion_tokens || 0;
  return data?.choices?.[0]?.message?.content || '';
}

/** 从可能带 ```json 包裹的回复里抠出 JSON */
export function extractJson(text) {
  if (!text) return null;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(body.slice(start, end + 1)) } catch { return null }
}
