import { launchHarness } from './harness.mjs'
import { callChat, extractJson } from './planner.mjs'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export async function runTemporaryIntent({ graph, taskId, intent, model, ledger }) {
  graph.log(taskId, intent.id, 'worker', 'temporary.start', '临时工 · ' + (model?.model || '模型不可用'));
  try {
    if (!model) throw new Error('临时工模型不可用');
    const { task, recentFacts } = graph.snapshot(taskId);
    const instructions = ['main', 'worker'].flatMap(role => graph.roleNotes(taskId, role, role === 'worker' ? intent.id : null, 'owner.instruction'));
    const llm = { ...model };
    const reply = await callChat(llm, '你是临时研究员。只分析提供的资料，给出建议、依据和仍待核实的问题。不得声称已运行工具、验证或完成外部操作。',
      JSON.stringify({ task, intent, recentFacts, instructions: instructions.map(note => note.summary) }),
      { channel: 'temporary', actor: '临时工', taskId, nodeId: intent.id }, ledger);
    if (!reply.trim()) throw new Error('模型未返回文本');
    const summary = (intent.summary + '：' + reply.trim().replace(/\s+/g, ' ')).slice(0, 300);
    graph.db.exec('BEGIN');
    try {
      graph.addNode(taskId, { kind: 'fact', state: 'done', origin: 'temporary', confidence: 'inferred', summary, detail: reply, parents: [intent.id] });
      graph.finishNode(intent.id, { state: 'done', detail: reply, confidence: 'inferred' });
      graph.log(taskId, intent.id, 'worker', 'temporary.reply', reply, llm.lastTokensIn, llm.lastTokensOut);
      graph.db.exec('COMMIT');
    } catch (error) {
      graph.db.exec('ROLLBACK');
      throw error;
    }
  } catch {
    graph.finishNode(intent.id, { state: 'blocked' });
    graph.log(taskId, intent.id, 'worker', 'temporary.blocked', '临时工未能返回分析，请检查模型配置或连接。');
  }
}

/**
 * worker：领一条意图，用 dsh headless 执行，把结论写回图谱。
 * 照搬 ARTEX worker 的边界：只做这一条、写回才算数、只写真实看到的。
 */

const BOUNDARY = `你是执行者。你领到【一条意图】，唯一职责：完成这一条、把发现写回，然后停止。

边界：
1. 只做你领到的这一条意图。探索时若瞥见本意图之外值得深挖的线索，在 detail 里点一句，不要自己另开方向。
2. 初次受阻不代表探透：把可行手段走完再下结论。
3. 系统提示里若有【操作约束】，那是最高优先级红线，违反即不做（哪怕它落在你领到的意图里）。
4. 只写真实看到的：evidence 写命令/操作 + 最能证明的一两行输出。没做到的写 blocked，不要编。`;

function workerPrompt({ task, intent, constraints }) {
  const lines = [BOUNDARY, ''];
  lines.push(`# 任务目标\n${task.goal}`);
  if (task.description) lines.push(`\n补充说明：${task.description}`);
  if (constraints && constraints.length) {
    lines.push('\n# 操作约束（最高优先级）');
    for (const c of constraints) lines.push(`- [${c.type}] ${c.text}`);
  }
  if (intent.parents && intent.parents.length) lines.push(`\n上游事实节点：#${intent.parents.join(', #')}`);
  lines.push('');
  lines.push('# 你这一条意图');
  lines.push(intent.summary);
  if (intent.detail) lines.push(`\n说明：${intent.detail}`);
  lines.push('');
  lines.push('# 完成后必须做的事');
  lines.push('在回复的最后单独输出一行，格式严格如下（不要加代码块围栏）：');
  lines.push('RESULT_JSON: {"state":"done","summary":"一句话结论","detail":"你做了什么、看到什么","evidence":"命令/操作 + 关键输出","confidence":"observed"}');
  lines.push('做不成时把 state 换成 "blocked"，并在 detail 里写清卡在哪。');
  lines.push('如有交付文件，在 JSON 的 artifacts 数组列出相对于工作区的路径。');
  return lines.join('\n');
}

export async function runIntent({ graph, taskId, intent, dsh, workdir, ledger, log = () => {} }) {
  const started = Date.now();
  graph.log(taskId, intent.id, 'worker', 'intent.start', `开始执行 #${intent.id}：${intent.summary}`);

  const task = graph.getTask(taskId);
  const notes = [...graph.roleNotes(taskId, 'main', null, 'owner.instruction'), ...graph.roleNotes(taskId, 'worker', intent.id, 'owner.instruction')];
  const criteria = graph.acceptance(taskId).map(item => item.text);
  const prompt = workerPrompt({ task, intent, constraints: task.constraints })
    + (criteria.length ? '\n\n任务验收项：\n' + criteria.join('\n') : '')
    + (notes.length ? '\n\n所有者对本意图的补充指令（遵守原操作约束）：\n' + notes.map(n => n.summary).join('\n') : '');

  let output = '';
  let exitCode = null;
  const finishRun = ledger?.start({ channel: 'harness', actor: 'engineer', taskId, nodeId: intent.id, model: dsh.kind || 'dsh' });
  try {
    const r = await executeDsh(dsh, prompt, workdir);
    output = r.stdout;
    exitCode = r.code;
    finishRun?.(exitCode === 0 ? 'done' : 'failed');
    if (r.stderr) log(`dsh stderr: ${r.stderr.slice(0, 400)}`);
  } catch (error) {
    finishRun?.('failed');
    graph.finishNode(intent.id, {
      state: 'blocked',
      summary: intent.summary,
      detail: '执行通道失败：' + error.message,
      confidence: 'inferred',
    });
    graph.log(taskId, intent.id, 'worker', 'intent.blocked', error.message);
    return { state: 'blocked', error: error.message };
  }

  const parsed = extractResult(output);
  const elapsed = Math.round((Date.now() - started) / 1000);

  if (!parsed) {
    graph.finishNode(intent.id, {
      state: 'blocked',
      summary: intent.summary,
      detail: output.slice(-3000),
      evidence: `${dsh.kind || 'dsh'} exit=${exitCode}`,
      confidence: 'inferred',
    });
    graph.log(taskId, intent.id, 'worker', 'intent.blocked', `未产出结构化结论（exit=${exitCode}, ${elapsed}s）`);
    return { state: 'blocked', raw: output.slice(0, 500) };
  }

  const state = ['done', 'blocked'].includes(parsed.state) ? parsed.state : 'done';
  graph.finishNode(intent.id, {
    state,
    summary: String(parsed.summary || intent.summary).slice(0, 300),
    detail: String(parsed.detail || ''),
    evidence: String(parsed.evidence || ''),
    confidence: parsed.confidence === 'observed' ? 'observed' : 'inferred',
  });

  // 结论同时沉淀成 fact 节点，供 planner 下一次读态势
  const factId = graph.addNode(taskId, {
    kind: 'fact',
    state: state === 'done' ? 'done' : 'blocked',
    origin: 'worker',
    summary: String(parsed.summary || intent.summary).slice(0, 300),
    detail: String(parsed.detail || ''),
    evidence: String(parsed.evidence || ''),
    confidence: parsed.confidence === 'observed' ? 'observed' : 'inferred',
    parents: [intent.id],
  });
  if (state === 'done' && Array.isArray(parsed.artifacts)) {
    const root = realpathSync(workdir);
    const files = parsed.artifacts.slice(0, 20).flatMap(path => {
      if (typeof path !== 'string' || !path || path.length > 500 || isAbsolute(path)) return [];
      try {
        const file = realpathSync(resolve(root, path));
        const rel = relative(root, file);
        return rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep) && statSync(file).isFile() ? [rel] : [];
      } catch { return []; }
    });
    if (files.length) graph.artifacts(factId, [...new Set(files)]);
  }

  graph.log(taskId, intent.id, 'worker', 'intent.finish', `#${intent.id} ${state} → fact#${factId}（${elapsed}s）`);
  return { state, factId, summary: parsed.summary, elapsed };
}

function executeDsh(dsh, prompt, workdir) {
  return new Promise((resolve, reject) => {
    const child = launchHarness(dsh, prompt, workdir);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill() } catch { }
      reject(new Error('执行超时（600 秒）'));
    }, 600000);
    child.stdout.on('data', d => { stdout += d.toString() });
    child.stderr.on('data', d => { stderr += d.toString() });
    child.on('error', error => { clearTimeout(timer); reject(error) });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) });
  });
}

/** 从 dsh 的输出里取最后一行 RESULT_JSON */
function extractResult(output) {
  const hits = [...String(output).matchAll(/RESULT_JSON:\s*(\{[\s\S]*?\})\s*$/gm)];
  if (hits.length) {
    const parsed = extractJson(hits[hits.length - 1][1]);
    if (parsed) return parsed;
  }
  // 兜底：整段里找最后一个能解析的 JSON 对象
  return extractJson(output.slice(-1200));
}
