'use strict';

// Task-specific UI actions are intentionally data-only. The daemon supplies the
// renderer implementation and this module remains responsible for the safe
// refresh -> accept -> perform -> verify -> claim state machine.
const GROWTH_ACTIONS = Object.freeze({
  chat_5: Object.freeze({ kind: 'chat', waitForFullReply: true, stopOnProgress: true, message: '1+1=', label: '发送 1+1=，服务端计数后立即停止' }),
  RichMeow_Chat: Object.freeze({ kind: 'chat', waitForFullReply: true, neverStop: true, message: 'hello', label: '发送 hello 并等待完整回复（绝不停止）' }),
  first_buddy: Object.freeze({ kind: 'chat', waitForFullReply: true, neverStop: true, message: 'hello', label: '发送 hello 并等待完整回复（绝不停止）' }),
  playbook_prompt: Object.freeze({ kind: 'playbook', label: '从灵感社区做同款并停止生成' }),
  Library_read: Object.freeze({ kind: 'library', label: '打开资料库并滚动阅读' }),
  Expert_lighthouse: Object.freeze({ kind: 'expert-search', query: '腾讯轻量云', label: '搜索并召唤腾讯轻量云专家' }),
  WorkBuddy_Valorant: Object.freeze({ kind: 'expert-search', query: '无畏契约拼豆', label: '搜索并召唤无畏契约专家' }),
  expert_use_maidehao: Object.freeze({ kind: 'expert-deeplink', expertId: 'ex_GDl31WahyIH0', label: '召唤中国电商运营专家' }),
  expert_use_douyinyin: Object.freeze({ kind: 'expert-deeplink', expertId: 'ex_FbY5nlWTqDod', label: '召唤抖音策略师' }),
  expert_use_shangjia_xuanchuan: Object.freeze({ kind: 'expert-deeplink', expertId: 'ex_Weo3x2EZuSDm', label: '召唤商家宣传设计师' }),
  expert_use_bowangwang: Object.freeze({ kind: 'expert-deeplink', expertId: 'ex_WZY136wV5aMt', label: '召唤直播电商教练' }),
  Expert_team_use_3: Object.freeze({ kind: 'expert-team', label: '召唤一次专家团' }),
  expert_5: Object.freeze({ kind: 'expert-any', label: '召唤一位专家' }),
  skill_1: Object.freeze({ kind: 'skill', waitForFullReply: true, stopOnProgress: true, label: '安装技能，服务端计数后立即停止' }),
  // 官方 2026-11 新增的成长任务：只复制链接到剪贴板，不向任何好友发送消息。
  // 服务端计数由状态机在动作后重新读取进度确认，失败即停止，绝不重复点击。
  skill_share: Object.freeze({ kind: 'skill-share', label: '打开技能详情分享并复制链接，服务端计数后立即停止' }),
  template_5: Object.freeze({ kind: 'template', waitForFullReply: true, stopOnProgress: true, label: '使用模板，服务端计数后立即停止' }),
  automation_1: Object.freeze({ kind: 'automation', label: '创建一个官方自动化任务' }),
  Buddy_App: Object.freeze({ kind: 'discover-app', label: '打开一次发现应用' }),
  Buddy_App_QQ: Object.freeze({ kind: 'discover-app', label: '打开一次发现应用' }),
  wb_wechat_oa_subscribe_task: Object.freeze({ kind: 'wait', label: '关注公众号满 24 小时后由服务端完成' }),
  Hp_Appearance: Object.freeze({ kind: 'manual', label: '暂未开放稳定的自动完成链路' }),
  'Model_chat_GLM5.2': Object.freeze({ kind: 'manual', label: '暂未开放稳定的自动完成链路' }),
  black_cat: Object.freeze({ kind: 'manual', label: '暂未开放稳定的自动完成链路' }),
  create_canvas: Object.freeze({ kind: 'manual', label: '暂未开放稳定的自动完成链路' }),
});

// 新账号开出的新手任务不是两个，而是四个（服务端实测）：
//   RichMeow_Chat 桌面端对话1次 / first_buddy 领取一只 Buddy
//   Library_read 体验「资料库」 / wb_wechat_oa_subscribe_task 关注公众号(满 24h)
// 两个对话类必须先跑，否则后续任务失败会让人误以为初始对话被跳过；
// 资料库与公众号同样属于新手期，未完成前不应去做成长任务。
// 公众号这类只是「等时间」的任务由闸门放行，不会把整轮卡死。
const ONBOARDING_TASK_ORDER = Object.freeze([
  'RichMeow_Chat',
  'first_buddy',
  'Library_read',
  'wb_wechat_oa_subscribe_task',
]);

function boundedText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function futureTime(value, now) {
  if (!value) return 0;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) && parsed > now ? parsed : 0;
}

function remainingUnits(task) {
  const current = Math.max(0, Number(task && task.current) || 0);
  const target = Math.max(0, Number(task && task.target) || 0);
  return Math.max(0, target - current);
}

function classifyGrowthTask(task, options = {}) {
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  if (!task || !task.taskCode) return { status: 'manual', reason: '任务码无效，未执行任何操作' };
  if (task.state === 'claimed') return { status: 'claimed', reason: '奖励已领取' };
  if (task.state === 'completed') return { status: 'completed', reason: '任务已完成，等待服务端奖励状态刷新' };
  if (task.locked === true) return { status: 'waiting', reason: '任务尚未解锁' };
  const unlockAt = futureTime(task.unlockAt, now);
  if (unlockAt) return { status: 'waiting', reason: '任务将在 ' + new Date(unlockAt).toLocaleString('zh-CN') + ' 解锁' };
  const action = GROWTH_ACTIONS[task.taskCode];
  if (!action) return { status: 'manual', reason: '该任务没有已验证的自动完成链路' };
  if (action.kind === 'wait') return { status: 'waiting', reason: action.label };
  if (action.kind === 'manual') return { status: 'manual', reason: action.label };
  if (remainingUnits(task) <= 0) return { status: 'completed', reason: '服务端进度已达标' };
  return { status: 'automatable', action, remaining: remainingUnits(task) };
}

function publicTask(task, extra = {}) {
  return {
    taskCode: boundedText(task && task.taskCode, 96),
    title: boundedText(task && task.title, 80) || boundedText(task && task.taskCode, 96) || '未识别任务',
    ...extra,
  };
}

function growthTaskOrder(tasks) {
  const rank = new Map(ONBOARDING_TASK_ORDER.map((code, index) => [code, index]));
  return (Array.isArray(tasks) ? tasks : [])
    .map((task, index) => ({ task, index }))
    .sort((left, right) => {
      const leftRank = rank.has(left.task && left.task.taskCode) ? rank.get(left.task.taskCode) : ONBOARDING_TASK_ORDER.length;
      const rightRank = rank.has(right.task && right.task.taskCode) ? rank.get(right.task.taskCode) : ONBOARDING_TASK_ORDER.length;
      return leftRank - rightRank || left.index - right.index;
    })
    .map((item) => item.task);
}

function normalizeTemplateActions(actions) {
  return (Array.isArray(actions) ? actions : [])
    .filter((item) => item && boundedText(item.text, 80) && !boundedText(item.text, 80).includes('定时任务'))
    .map((item, position) => ({
      index: Number.isSafeInteger(item.index) && item.index >= 0 ? item.index : position,
      text: boundedText(item.text, 80),
    }));
}

// Growth counters treat each distinct template name as one unit. History cannot
// tell us which names the server already counted for this task period, so rotate
// through distinct templates starting at the current attempt instead of failing
// on the first already-used name.
function selectTemplateByAttempt(actions, attempt) {
  const items = normalizeTemplateActions(actions);
  if (!items.length) return null;
  const offset = Math.max(0, (Number(attempt) || 1) - 1) % items.length;
  return items[offset];
}

// The server counts distinct template names per task period, and "current"
// tells us how many have already been counted. Start from that offset so a
// rerun continues with a fresh name instead of retrying the same one.
function selectTemplateForProgress(actions, alreadyCounted, attempt) {
  const items = normalizeTemplateActions(actions);
  if (!items.length) return null;
  const base = Math.max(0, Number(alreadyCounted) || 0);
  const extra = Math.max(0, (Number(attempt) || 1) - 1);
  return items[(base + extra) % items.length];
}

function selectTemplateCandidates(actions, attempt, limit = 4) {
  const items = normalizeTemplateActions(actions);
  if (!items.length) return [];
  const offset = Math.max(0, (Number(attempt) || 1) - 1) % items.length;
  const count = Math.max(1, Math.min(Number(limit) || 4, items.length));
  return Array.from({ length: count }, (_, i) => items[(offset + i) % items.length]);
}

function selectUnusedTemplate(actions, history) {
  const items = normalizeTemplateActions(actions);
  const titles = (Array.isArray(history) ? history : [])
    .map((title) => boundedText(title, 240))
    .filter(Boolean);
  return items.find((item) => !titles.some((title) => title.includes(item.text))) || null;
}

function summarizeTasks(tasks) {
  const summary = {
    total: tasks.length,
    completed: 0,
    claimed: 0,
    remaining: 0,
    waiting: [],
    manual: [],
    failed: [],
  };
  for (const task of tasks) {
    if (task.state === 'claimed') summary.claimed += 1;
    else if (task.state === 'completed') summary.completed += 1;
    else summary.remaining += 1;
  }
  return summary;
}

async function runGrowthPlane(deps, options = {}) {
  if (!deps || typeof deps.loadTasks !== 'function') throw new Error('成长任务执行器缺少任务查询能力');
  if (typeof deps.acceptTasks !== 'function') throw new Error('成长任务执行器缺少接取能力');
  if (typeof deps.claimTask !== 'function') throw new Error('成长任务执行器缺少领奖能力');
  if (typeof deps.performTask !== 'function') throw new Error('成长任务执行器缺少页面操作能力');
  const isCancelled = typeof deps.isCancelled === 'function' ? deps.isCancelled : () => false;
  const wait = typeof deps.wait === 'function' ? deps.wait : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const onProgress = typeof deps.onProgress === 'function' ? deps.onProgress : () => {};
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const requestedPollDelayMs = options.pollDelayMs == null ? 800 : Number(options.pollDelayMs);
  const pollDelayMs = Math.max(0, Math.min(10000, Number.isFinite(requestedPollDelayMs) ? requestedPollDelayMs : 800));
  const verifyTimeoutMs = Math.max(0, Math.min(120000, options.verifyTimeoutMs == null ? (pollDelayMs > 0 ? 30000 : 0) : Number(options.verifyTimeoutMs)));
  const acceptVerifyTimeoutMs = Math.max(0, Math.min(15000, options.acceptVerifyTimeoutMs == null ? 5000 : Number(options.acceptVerifyTimeoutMs)));
  const acceptRetryDelayMs = Math.max(0, Math.min(2000, options.acceptRetryDelayMs == null ? (pollDelayMs > 0 ? Math.min(pollDelayMs, 1000) : 0) : Number(options.acceptRetryDelayMs)));
  const maxActionsPerTask = Math.max(1, Math.min(10, Number(options.maxActionsPerTask) || 10));
  const claimedNow = new Set();
  const failedReasons = new Map();
  const terminalOutcomes = new Map();
  const markFailed = (code, reason) => failedReasons.set(String(code || ''), String(reason || '操作未确认').slice(0, 220));
  const assertions = () => {
    if (isCancelled()) throw new Error('任务已停止');
  };
  const load = async () => {
    assertions();
    const value = await deps.loadTasks();
    if (!Array.isArray(value)) throw new Error('成长任务列表格式异常');
    return value.filter((task) => task && typeof task === 'object' && task.taskCode);
  };
  const emit = (phase, task, detail) => {
    onProgress({ phase, task: task ? publicTask(task, detail) : null, ...detail });
  };
  const claimCompleted = async (tasks) => {
    for (const task of tasks) {
      assertions();
      if (task.state !== 'completed' || task.hasReward !== true || claimedNow.has(task.taskCode)) continue;
      try {
        emit('claiming', task);
        await deps.claimTask(task);
        claimedNow.add(task.taskCode);
        log('成长任务已领奖：' + task.taskCode);
      } catch (error) {
        // A concurrent run or an already-claimed response is safe. Re-read below;
        // anything that remains completed is reported instead of retried blindly.
        log('成长任务领奖未确认：' + task.taskCode + ' · ' + boundedText(String(error && error.message || error), 160));
        markFailed(task.taskCode, '领奖未确认，已停止重试');
      }
    }
  };
  const acceptEligible = async (tasks) => {
    // 接取只取决于「服务端还没接」：state === not_accepted。
    // 之前把 waiting（未解锁 / 关注公众号满 24h 这类计时任务）排除在外，
    // 结果这类任务永远不会被接取、计时永远不开始，一直停在 not_accepted。
    // 接取本身是幂等且无副作用的服务端动作，locked 的除外（服务端会拒绝）。
    const eligible = (task) => {
      if (!task || task.state !== 'not_accepted') return false;
      if (task.locked === true) return false;
      const kind = classifyGrowthTask(task, { now: now() });
      return kind.status !== 'claimed' && kind.status !== 'completed';
    };
    // Accept onboarding tasks in their own server request before anything else.
    // A later task can never consume or obscure the initial accept step.
    const onboardingCodes = ONBOARDING_TASK_ORDER.filter((code) => {
      const task = tasks.find((item) => item.taskCode === code);
      return !!task && eligible(task);
    });
    const otherCodes = tasks
      .filter((task) => !ONBOARDING_TASK_ORDER.includes(task.taskCode) && eligible(task))
      .map((task) => task.taskCode);
    // Accept each onboarding task separately. A rejected batch must never hide
    // which initial task failed, and one task must not prevent the other from
    // being accepted.
    const batches = onboardingCodes.map((code) => [code]);
    for (let offset = 0; offset < otherCodes.length; offset += 20) {
      batches.push([...new Set(otherCodes.slice(offset, offset + 20))]);
    }
    const onboardingBatchCount = batches.length && onboardingCodes.length ? onboardingCodes.length : 0;
    const acceptChunk = async (chunk) => {
      assertions();
      if (!chunk.length) return;
      emit('accepting', null, { count: chunk.length });
      await deps.acceptTasks(chunk);
      log('已接取成长任务：' + chunk.length);
      // Accept responses can arrive before the task list endpoint observes the
      // new state. Re-read briefly instead of failing on an eventual-consistency
      // lag, but never send the accept request a second time.
      const deadline = Date.now() + acceptVerifyTimeoutMs;
      let unresolved = [];
      do {
        const current = await load();
        unresolved = chunk.filter((code) => {
          const task = current.find((item) => item.taskCode === code);
          return !!task && task.state === 'not_accepted';
        });
        if (!unresolved.length || Date.now() >= deadline || acceptRetryDelayMs <= 0) break;
        await wait(Math.min(acceptRetryDelayMs, Math.max(0, deadline - Date.now())));
      } while (Date.now() <= deadline);
      if (unresolved.length) {
        const error = new Error('成长任务接取未生效：' + unresolved.join('、'));
        error.taskCodes = unresolved;
        throw error;
      }
    };
    for (let index = 0; index < batches.length; index += 1) {
      const chunk = batches[index];
      // 新手任务必须严格接取成功，失败要立刻暴露。
      // 其余任务允许个别被服务端拒绝：拆成单条重试，跳过不受理的那条，
      // 不能让一个任务把整轮成长计划拖垮。
      if (index < onboardingBatchCount) {
        await acceptChunk(chunk);
        continue;
      }
      try {
        await acceptChunk(chunk);
      } catch (error) {
        for (const code of chunk) {
          try {
            await acceptChunk([code]);
          } catch (inner) {
            log('成长任务接取未生效，已跳过：' + code + ' · ' + boundedText(String(inner && inner.message || inner), 120));
          }
        }
      }
    }
  };

  assertions();
  let tasks = await load();
  emit('loaded', null, { count: tasks.length });
  tasks = growthTaskOrder(tasks);
  await claimCompleted(tasks);
  if (claimedNow.size) tasks = await load();
  await acceptEligible(tasks);
  tasks = await load();
  tasks = growthTaskOrder(tasks);
  await claimCompleted(tasks);
  tasks = await load();
  tasks = growthTaskOrder(tasks);

  // Onboarding is a gate, not just a sort hint. If a server still exposes an
  // unfinished initial task, do not start any later growth task; this prevents
  // a failed or absent first action from looking like a successful run.
  // 「未完成」不再只按 automatable 判定：新手任务若被标成 manual（没有已验证链路）
  // 同样是「还没做」，继续往下做成长任务会让用户误以为新手任务已被跳过。
  // 只有服务端明确的时间/解锁闸门（waiting）放行，否则会永久卡住所有成长任务。
  const onboardingGate = (currentTasks = tasks) => {
    const evaluated = currentTasks
      .filter((task) => ONBOARDING_TASK_ORDER.includes(task.taskCode))
      .map((task) => ({ task, kind: classifyGrowthTask(task, { now: now() }) }));
    const blocking = evaluated.filter((item) => item.kind.status === 'automatable' || item.kind.status === 'manual');
    if (blocking.length) {
      const detail = blocking.map((item) => item.task.taskCode + '（' + item.kind.reason + '）').join('、');
      const error = new Error('初始任务未完成，已停止处理其他成长任务：' + detail);
      error.onboardingBlocked = true;
      error.taskCodes = blocking.map((item) => item.task.taskCode);
      throw error;
    }
    const waiting = evaluated.filter((item) => item.kind.status === 'waiting');
    if (waiting.length) log('初始任务受服务端时间/解锁限制，继续处理其余成长任务：' + waiting.map((item) => item.task.taskCode + '（' + item.kind.reason + '）').join('、'));
  };

  for (const original of tasks) {
    assertions();
    if (!ONBOARDING_TASK_ORDER.includes(original.taskCode)) onboardingGate(await load());
    const refreshTask = async () => {
      const latest = await load();
      return latest.find((task) => task.taskCode === original.taskCode) || null;
    };
    let task = await refreshTask();
    if (!task) continue;
    let classification = classifyGrowthTask(task, { now: now() });
    if (classification.status === 'claimed' || classification.status === 'completed') continue;
    if (classification.status === 'waiting' || classification.status === 'manual') continue;
    if (classification.status !== 'automatable') continue;

    let actions = 0;
    while (actions < maxActionsPerTask) {
      assertions();
      task = await refreshTask();
      if (!task) break;
      classification = classifyGrowthTask(task, { now: now() });
      if (classification.status === 'completed') break;
      if (classification.status === 'claimed' || classification.status === 'waiting' || classification.status === 'manual' || classification.status !== 'automatable') break;
      if (classification.remaining <= 0) break;
      // 动作前必须确认已接取：任务没接就去做，服务端不计数，等于白做一遍，
      // 还会白白消耗一次发送。这里补一次接取并复核，仍不成功就跳过。
      if (task.state === 'not_accepted') {
        try { await deps.acceptTasks([task.taskCode]); } catch (_) {}
        const accepted = await refreshTask();
        if (!accepted || accepted.state === 'not_accepted') {
          markFailed(task.taskCode, '任务尚未接取成功，未执行任何页面动作');
          log('成长任务未接取成功，已跳过：' + task.taskCode);
          break;
        }
        task = accepted;
        classification = classifyGrowthTask(task, { now: now() });
        if (classification.status !== 'automatable' || classification.remaining <= 0) break;
      }
      const before = { current: Number(task.current) || 0, target: Number(task.target) || 0 };
      actions += 1;
      emit('performing', task, { action: classification.action.kind, label: classification.action.label, attempt: actions });
      try {
        const outcome = await deps.performTask(task, {
          action: classification.action,
          attempt: actions,
          remaining: classification.remaining,
          before,
        });
        if (outcome && (outcome.status === 'waiting' || outcome.status === 'manual')) {
          terminalOutcomes.set(task.taskCode, {
            status: outcome.status,
            reason: boundedText(outcome.reason || (outcome.status === 'waiting' ? '需要等待服务端条件' : '需要人工处理'), 220),
          });
          break;
        }
        if (outcome && outcome.status === 'failed') throw new Error(outcome.reason || '页面操作失败');
      } catch (error) {
        markFailed(task.taskCode, '页面操作失败：' + boundedText(String(error && error.message || error), 180));
        log('成长任务页面操作失败：' + task.taskCode + ' · ' + boundedText(String(error && error.message || error), 180));
        break;
      }
      // A UI action can be accepted long before the growth service finishes
      // recording it. Re-read only; never repeat the page action while waiting.
      const verifyDeadline = Date.now() + verifyTimeoutMs;
      let afterTask = null;
      do {
        if (pollDelayMs) await wait(pollDelayMs);
        afterTask = await refreshTask();
        if (!afterTask) break;
        if ((Number(afterTask.current) || 0) > before.current || afterTask.state === 'completed' || afterTask.state === 'claimed') break;
      } while (pollDelayMs > 0 && Date.now() < verifyDeadline);
      if (!afterTask) break;
      const after = { current: Number(afterTask.current) || 0, target: Number(afterTask.target) || 0 };
      if (after.current <= before.current && afterTask.state !== 'completed' && afterTask.state !== 'claimed') {
        markFailed(task.taskCode, '页面操作后未检测到服务端进度，已停止重试以避免重复发送');
        log('成长任务未检测到服务端进度：' + task.taskCode + '（已停止，避免重复发送）');
        break;
      }
      task = afterTask;
      emit('progress', task, { before, after });
    }
  }

  tasks = await load();
  await claimCompleted(tasks);
  tasks = await load();
  const summary = summarizeTasks(tasks);
  for (const task of tasks) {
    if (task.state === 'completed' || task.state === 'claimed') continue;
    const terminal = terminalOutcomes.get(task.taskCode);
    if (terminal) {
      summary[terminal.status].push(publicTask(task, { reason: terminal.reason }));
      continue;
    }
    const classification = classifyGrowthTask(task, { now: now() });
    if (classification.status === 'waiting') summary.waiting.push(publicTask(task, { reason: classification.reason }));
    else if (classification.status === 'manual') summary.manual.push(publicTask(task, { reason: classification.reason }));
    else if (classification.status === 'automatable' && failedReasons.has(task.taskCode)) {
      summary.failed.push(publicTask(task, { reason: failedReasons.get(task.taskCode) }));
    }
  }
  for (const [code, reason] of failedReasons) {
    if (summary.failed.some((item) => item.taskCode === code)) continue;
    const task = tasks.find((item) => item.taskCode === code);
    if (task && task.state !== 'completed' && task.state !== 'claimed') summary.failed.push(publicTask(task, { reason }));
  }
  summary.claimedThisRun = claimedNow.size;
  summary.waiting = summary.waiting.slice(0, 50);
  summary.manual = summary.manual.slice(0, 50);
  summary.failed = summary.failed.slice(0, 50);
  emit('finished', null, { summary });
  return {
    ok: summary.failed.length === 0,
    summary,
    tasks,
  };
}

module.exports = {
  GROWTH_ACTIONS,
  ONBOARDING_TASK_ORDER,
  classifyGrowthTask,
  growthTaskOrder,
  runGrowthPlane,
  selectUnusedTemplate,
  selectTemplateByAttempt,
  selectTemplateForProgress,
  selectTemplateCandidates,
};
