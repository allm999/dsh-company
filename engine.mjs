import { planNext } from './planner.mjs'
import { runIntent, runTemporaryIntent } from './worker.mjs'

/**
 * 图谱引擎：把 planner / worker 串成 ATX 那种循环。
 *
 * 一轮 tick 的顺序：
 *   有 open 意图 → 领一条交给 worker
 *   有 running 意图 → 等它跑完
 *   都没有       → 交给 planner 判断「目标是否达成 / 要不要补新方向」
 */
export function createEngine({ graph, llm, dsh, workdir, ledger, temporaryModel = () => null, intervalMs = 5000, log = () => {} }) {
  const config = { llm, dsh, workdir, intervalMs };
  let timer = null
  let busy = false
  let currentTaskId = null
  let inFlightTaskId = null
  const state = { running: false, taskId: null, lastTick: null, lastMessage: '', ticks: 0 }

  async function tick() {
    if (busy || !currentTaskId) return
    const taskId = currentTaskId
    busy = true
    inFlightTaskId = taskId
    state.ticks++
    state.lastTick = new Date().toISOString()
    try {
      const snap = graph.snapshot(taskId)
      if (!snap) { stop(); return }
      if (!['open', 'running'].includes(snap.task.status)) {
        state.lastMessage = '任务已结束：' + snap.task.status
        stop()
        return
      }

      // 1) 有 open 意图 → 领一条执行
      const model = temporaryModel()
      const temporary = []
      for (let index = 0; index < 3; index++) {
        const intent = graph.claimIntent(taskId, '临时工', 'temporary')
        if (!intent) break
        temporary.push(runTemporaryIntent({ graph, taskId, intent, model, ledger }))
      }
      if (temporary.length) {
        state.lastMessage = `正在处理 ${temporary.length} 条临时工分析`
        await Promise.allSettled(temporary)
        state.lastMessage = '临时工分析已返回任务'
        return
      }
      const intent = graph.claimIntent(taskId, 'worker-1', 'regular')
      if (intent) {
        state.lastMessage = `执行意图 #${intent.id}：${intent.summary.slice(0, 60)}`
        log(state.lastMessage)
        const result = await runIntent({ graph, taskId, intent, dsh: config.dsh, workdir: config.workdir, ledger, log })
        state.lastMessage = `意图 #${intent.id} → ${result.state}`
        return
      }

      // 2) 还有在跑的 → 等
      if (snap.counts.intentRunning > 0) {
        state.lastMessage = `等待 ${snap.counts.intentRunning} 条进行中的意图`
        return
      }

      // 3) 空了 → 交给 planner
      state.lastMessage = '图谱空闲，交给 planner'
      graph.log(taskId, null, 'planner', 'plan.start', 'Planner 正在读取任务目标和当前执行结果。')
      const plan = await planNext({ graph, taskId, llm: config.llm, ledger, temporaryAvailable: Boolean(model), log })
      state.lastMessage = `planner：${plan.reason || ''}｜新增 ${plan.intents.length} 条意图`
      log(state.lastMessage)
      if (plan.goalReached) {
        graph.setTaskStatus(taskId, 'done')
        graph.log(taskId, null, 'engine', 'task.done', plan.reason || '目标达成')
        state.lastMessage = '目标达成，任务结束'
        stop()
        return
      }
      if (!plan.intents.length) {
        if (plan.reason === '任务已更新，等待重新规划') return
        state.lastMessage = 'Planner 未生成下一步，任务已暂停'
        graph.log(taskId, null, 'engine', 'error', state.lastMessage)
        if (currentTaskId === taskId) {
          graph.schedule(taskId, 'paused')
          stop()
        }
      }
    } catch (error) {
      state.lastMessage = '引擎错误：' + error.message
      log(state.lastMessage)
      graph.log(taskId, null, 'engine', 'error', error.message)
      if (currentTaskId === taskId) {
        graph.schedule(taskId, 'paused')
        stop()
      }
    } finally {
      busy = false
      inFlightTaskId = null
    }
  }

  function start(taskId) {
    if (state.running && currentTaskId === taskId) return
    if (busy) throw new Error('上一轮正在收尾，请稍后启动')
    stop()
    graph.recoverRunningIntents(taskId)
    currentTaskId = taskId
    state.running = true
    state.taskId = taskId
    state.lastMessage = '引擎已启动'
    timer = setInterval(tick, config.intervalMs)
    tick()
    return { started: true, taskId, intervalMs }
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
    state.running = false
    currentTaskId = null
    state.taskId = null
  }

  function status() {
    return { ...state, busy, inFlightTaskId }
  }

  return { start, stop, status, tick, configure(next) { Object.assign(config, next || {}); return config } }
}
