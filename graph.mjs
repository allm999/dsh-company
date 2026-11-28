import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * 目标图谱存储（借鉴 ARTEX 的 exploration_nodes 模型）
 *
 * task   —— 一次交付目标
 * node   —— 图上的节点：intent（待执行的方向）/ fact（已确认的结论）/ finding（可复现的问题）
 * activity —— 每一轮动作的流水，带 token 统计
 */
export function createGraph(file) {
  mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      goal TEXT NOT NULL,
      description TEXT DEFAULT '',
      constraints TEXT DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS nodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open',
      origin TEXT NOT NULL DEFAULT 'planner',
      owner TEXT,
      priority INTEGER NOT NULL DEFAULT 5,
      summary TEXT NOT NULL DEFAULT '',
      detail TEXT DEFAULT '',
      evidence TEXT DEFAULT '',
      confidence TEXT DEFAULT 'inferred',
      parents TEXT DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      node_id INTEGER,
      actor TEXT,
      kind TEXT,
      summary TEXT,
      tokens_in INTEGER DEFAULT 0,
      tokens_out INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_nodes_task ON nodes(task_id, kind, state);
    CREATE TABLE IF NOT EXISTS task_queue (
      task_id INTEGER PRIMARY KEY, state TEXT NOT NULL, entered_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_acceptance (
      task_id INTEGER PRIMARY KEY, items TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS node_artifacts (
      node_id INTEGER PRIMARY KEY, paths TEXT NOT NULL
    );
  `)

  const now = () => new Date().toISOString()

  function schedule(taskId, state) {
    db.prepare('INSERT INTO task_queue VALUES (?,?,?) ON CONFLICT(task_id) DO UPDATE SET state=excluded.state, entered_at=CASE WHEN state=excluded.state THEN entered_at ELSE excluded.entered_at END')
      .run(taskId, state, now())
  }

  function queue() {
    return db.prepare("SELECT q.* FROM task_queue q JOIN tasks t ON t.id=q.task_id WHERE t.status IN ('open','running') ORDER BY q.entered_at,q.task_id").all()
  }

  function acceptance(taskId, items) {
    if (items !== undefined) {
      db.prepare('INSERT INTO task_acceptance VALUES (?,?) ON CONFLICT(task_id) DO UPDATE SET items=excluded.items').run(taskId, JSON.stringify(items))
    }
    return safeJson(db.prepare('SELECT items FROM task_acceptance WHERE task_id=?').get(taskId)?.items, [])
  }

  function retryBlocked(taskId) {
    return db.prepare("UPDATE nodes SET state='open',owner=NULL,completed_at=NULL,updated_at=? WHERE task_id=? AND kind='intent' AND state='blocked'").run(now(),taskId).changes
  }

  function artifacts(nodeId, paths) {
    if (paths !== undefined) db.prepare('INSERT OR REPLACE INTO node_artifacts VALUES (?,?)').run(nodeId, JSON.stringify(paths))
    return safeJson(db.prepare('SELECT paths FROM node_artifacts WHERE node_id=?').get(nodeId)?.paths, [])
  }

  function createTask({ name, goal, description = '', constraints = [] }) {
    const at = now()
    const info = db.prepare(
      'INSERT INTO tasks (name, goal, description, constraints, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
    ).run(name, goal, description, JSON.stringify(constraints), 'open', at, at)
    return Number(info.lastInsertRowid)
  }

  function listTasks() {
    return db.prepare('SELECT * FROM tasks ORDER BY id DESC').all().map(row => ({
      ...row,
      constraints: safeJson(row.constraints, []),
    }))
  }

  function getTask(id) {
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    if (!row) return null
    return { ...row, constraints: safeJson(row.constraints, []) }
  }

  function setTaskStatus(id, status) {
    const at = now()
    const completed = ['done', 'failed'].includes(status) ? at : null
    db.prepare('UPDATE tasks SET status=?, updated_at=?, completed_at=COALESCE(?, completed_at) WHERE id=?')
      .run(status, at, completed, id)
  }

  function updateTask(id, { name, goal, description }) {
    db.prepare('UPDATE tasks SET name=?, goal=?, description=?, updated_at=? WHERE id=?')
      .run(name, goal, description, now(), id)
  }

  function roleNotes(taskId, actor, nodeId, kind, limit = 12) {
    return db.prepare('SELECT * FROM activity WHERE task_id=? AND actor=? AND node_id IS ? AND kind LIKE ? ORDER BY id DESC LIMIT ?')
      .all(taskId, actor, nodeId, kind, limit).reverse()
  }

  function addNode(taskId, node) {
    const at = now()
    const info = db.prepare(
      `INSERT INTO nodes (task_id, kind, state, origin, owner, priority, summary, detail, evidence, confidence, parents, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      taskId,
      node.kind,
      node.state || 'open',
      node.origin || 'planner',
      node.owner || null,
      Number.isFinite(node.priority) ? node.priority : 5,
      node.summary || '',
      node.detail || '',
      node.evidence || '',
      node.confidence || 'inferred',
      JSON.stringify(node.parents || []),
      at, at,
    )
    return Number(info.lastInsertRowid)
  }

  function listNodes(taskId, { kind, state, limit = 200 } = {}) {
    const where = ['task_id = ?']
    const args = [taskId]
    if (kind) { where.push('kind = ?'); args.push(kind) }
    if (state) { where.push('state = ?'); args.push(state) }
    args.push(limit)
    return db.prepare(
      `SELECT * FROM nodes WHERE ${where.join(' AND ')} ORDER BY priority DESC, id ASC LIMIT ?`,
    ).all(...args).map(row => ({ ...row, parents: safeJson(row.parents, []) }))
  }

  /** 原子领取一条意图，避免多 worker 抢同一条 */
  function claimIntent(taskId, owner, origin) {
    const selector = origin === 'temporary' ? " AND origin='temporary'" : origin === 'regular' ? " AND origin<>'temporary'" : ''
    const candidate = db.prepare(
      "SELECT * FROM nodes WHERE task_id=? AND kind='intent' AND state='open'" + selector + " ORDER BY priority DESC, id ASC LIMIT 1",
    ).get(taskId)
    if (!candidate) return null
    const info = db.prepare(
      "UPDATE nodes SET state='running', owner=?, updated_at=? WHERE id=? AND state='open'",
    ).run(owner, now(), candidate.id)
    if (info.changes === 0) return null
    return { ...candidate, owner, state: 'running', parents: safeJson(candidate.parents, []) }
  }

  function finishNode(id, patch) {
    const at = now()
    db.prepare(
      `UPDATE nodes SET state=?, summary=COALESCE(?, summary), detail=COALESCE(?, detail),
        evidence=COALESCE(?, evidence), confidence=COALESCE(?, confidence), updated_at=?, completed_at=?
       WHERE id=?`,
    ).run(
      patch.state || 'done',
      patch.summary ?? null,
      patch.detail ?? null,
      patch.evidence ?? null,
      patch.confidence ?? null,
      at, at, id,
    )
  }

  function recoverRunningIntents(taskId) {
    const pending = db.prepare("SELECT id FROM nodes WHERE task_id=? AND kind='intent' AND state='running'").all(taskId)
    for (const { id } of pending) {
      finishNode(id, { state: 'blocked' })
      log(taskId, id, 'worker', 'intent.blocked', '服务中断，结果未写回。请检查产物后再重试。')
    }
  }

  function log(taskId, nodeId, actor, kind, summary, tokensIn = 0, tokensOut = 0) {
    db.prepare(
      'INSERT INTO activity (task_id, node_id, actor, kind, summary, tokens_in, tokens_out, created_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(taskId, nodeId ?? null, actor, kind, String(summary ?? '').slice(0, 4000), tokensIn, tokensOut, now())
  }

  function listActivity(taskId, limit = 40) {
    return db.prepare('SELECT * FROM activity WHERE task_id=? ORDER BY id DESC LIMIT ?').all(taskId, limit)
  }

  /** 给 planner 的态势快照 */
  function snapshot(taskId) {
    const task = getTask(taskId)
    if (!task) return null
    const intents = listNodes(taskId, { kind: 'intent', limit: 500 })
    const facts = listNodes(taskId, { kind: 'fact', limit: 500 })
    const findings = listNodes(taskId, { kind: 'finding', limit: 500 })
    return {
      task,
      counts: {
        intentOpen: intents.filter(n => n.state === 'open').length,
        intentRunning: intents.filter(n => n.state === 'running').length,
        intentDone: intents.filter(n => ['done', 'blocked'].includes(n.state)).length,
        facts: facts.length,
        findings: findings.length,
      },
      openIntents: intents.filter(n => n.state === 'open').map(brief),
      doneIntents: intents.filter(n => ['done', 'blocked'].includes(n.state)).sort((a, b) => b.id - a.id).map(brief),
      runningIntents: intents.filter(n => n.state === 'running').map(brief),
      recentFacts: facts.filter(n => n.state === 'done').sort((a, b) => b.id - a.id).slice(0, 12).map(brief),
      findings: findings.map(brief),
    }
  }

  function brief(node) {
    return {
      id: node.id,
      summary: String(node.summary || '').slice(0, 300),
      state: node.state,
      priority: node.priority,
      confidence: node.confidence,
      origin: node.origin,
      owner: node.owner,
      detail: String(node.detail || '').slice(0, 3000),
      evidence: String(node.evidence || '').slice(0, 3000),
      ...(node.kind === 'fact' ? { artifacts: artifacts(node.id) } : {}),
      parents: node.parents,
    }
  }

  return {
    db, createTask, listTasks, getTask, setTaskStatus, updateTask, roleNotes, schedule, queue, acceptance, retryBlocked,
    addNode, listNodes, claimIntent, finishNode, recoverRunningIntents, artifacts,
    log, listActivity, snapshot,
  }
}

function safeJson(text, fallback) {
  try { return JSON.parse(text) } catch { return fallback }
}
