'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  GROWTH_ACTIONS,
  ONBOARDING_TASK_ORDER,
  classifyGrowthTask,
  growthTaskOrder,
  runGrowthPlane,
  selectUnusedTemplate,
} = require('../scripts/growth-plane');

function growthTask(overrides = {}) {
  return {
    taskCode: 'chat_5',
    title: '和 AI 聊天 5 次',
    guide: '',
    taskType: 'single',
    jumpUrl: 'workbuddy://chat',
    tag: '',
    deadline: null,
    unlockAt: null,
    locked: false,
    hasReward: true,
    reward: { credits: 100, energy: 0, buddy: false },
    current: 0,
    target: 5,
    state: 'not_accepted',
    ...overrides,
  };
}

function makeHarness(initial, options = {}) {
  let tasks = structuredClone(initial);
  const calls = { accept: [], claim: [], perform: [] };
  const deps = {
    loadTasks: async () => structuredClone(tasks),
    acceptTasks: async (codes) => {
      calls.accept.push(codes.slice());
      for (const task of tasks) {
        if (codes.includes(task.taskCode) && task.state === 'not_accepted') task.state = 'in_progress';
      }
      return { accepted: codes };
    },
    claimTask: async (task) => {
      calls.claim.push(task.taskCode);
      const target = tasks.find((item) => item.taskCode === task.taskCode);
      if (target) target.state = 'claimed';
      return { claimed: task.taskCode };
    },
    performTask: async (task) => {
      calls.perform.push(task.taskCode);
      if (options.performOutcome) return { ...options.performOutcome };
      const target = tasks.find((item) => item.taskCode === task.taskCode);
      const increment = Number(options.increment || 1);
      if (!options.noProgress && target) {
        target.current = Math.min(target.target, target.current + increment);
        target.state = target.current >= target.target ? 'completed' : 'in_progress';
      }
      return { status: 'completed' };
    },
    wait: async () => {},
    now: () => 1789574400000,
  };
  return { deps, calls, getTasks: () => structuredClone(tasks) };
}

test('growth planner exposes safe actions and classifies waiting/manual work', () => {
  assert.equal(GROWTH_ACTIONS.chat_5.kind, 'chat');
  assert.equal(GROWTH_ACTIONS.chat_5.waitForFullReply, true);
  assert.equal(GROWTH_ACTIONS.skill_1.waitForFullReply, true);
  assert.equal(GROWTH_ACTIONS.template_5.waitForFullReply, true);
  assert.equal(GROWTH_ACTIONS.RichMeow_Chat.waitForFullReply, true);
  assert.equal(GROWTH_ACTIONS.first_buddy.waitForFullReply, true);
  assert.equal(GROWTH_ACTIONS.playbook_prompt.kind, 'playbook');
  assert.equal(GROWTH_ACTIONS.skill_share.kind, 'skill-share');
  assert.equal(classifyGrowthTask(growthTask()).status, 'automatable');
  assert.equal(classifyGrowthTask(growthTask({ taskCode: 'skill_share' })).status, 'automatable');
  assert.equal(classifyGrowthTask(growthTask({ taskCode: 'wb_wechat_oa_subscribe_task' })).status, 'waiting');
  assert.equal(classifyGrowthTask(growthTask({ taskCode: 'unknown_expert_task' })).status, 'manual');
  assert.equal(classifyGrowthTask(growthTask({ locked: true })).status, 'waiting');
  assert.equal(classifyGrowthTask(growthTask({ unlockAt: '2099-12-01T00:00:00+08:00' })).status, 'waiting');
});

test('skill_share is wired end to end and only copies the link locally', () => {
  const daemon = fs.readFileSync(path.join(__dirname, '../scripts/daemon.js'), 'utf8');
  const plane = fs.readFileSync(path.join(__dirname, '../scripts/growth-plane.js'), 'utf8');
  const daily = fs.readFileSync(path.join(__dirname, '../scripts/growth-daily.js'), 'utf8');
  assert.match(plane, /skill_share: Object\.freeze\(\{ kind: 'skill-share'/);
  assert.match(daily, /'skill_share'/);
  assert.match(daemon, /case 'skill-share': \{/);
  assert.match(daemon, /growthNavigate\('workbuddy:\/\/skill'\)/);
  assert.match(daemon, /sm-skill-detail-btn--share/);
  assert.match(daemon, /sm-skill-share-copy-inner/);
  assert.match(daemon, /data-wbs-share-copy/);
  // 该任务不产生会话，因此不能走 finishSent 的等待/停止生成链路。
  const segment = daemon.slice(daemon.indexOf("case 'skill-share':"), daemon.indexOf("case 'template':"));
  assert.doesNotMatch(segment, /finishSent\(/);
  assert.match(segment, /return \{ status: 'completed', kind: action\.kind \}/);
  assert.match(segment, /不会给任何好友发消息/);
  const presets = [
    'growth-one-click-current.json',
    'growth-one-click-current-full.json',
    'growth-one-click-all.json',
    'growth-one-click-all-full.json',
  ];
  for (const file of presets) {
    const preset = JSON.parse(fs.readFileSync(path.join(__dirname, '../scripts/builtin/automations', file), 'utf8'));
    assert.match(preset.description, /分享一个技能给好友/);
    assert.match(preset.description, /不会向好友发送消息/);
  }
});

test('onboarding tasks never stop; counted tasks stop only after server progress', () => {
  const daemon = fs.readFileSync(path.join(__dirname, '../scripts/daemon.js'), 'utf8');
  const plane = fs.readFileSync(path.join(__dirname, '../scripts/growth-plane.js'), 'utf8');

  // Onboarding must run to completion and can never be cancelled.
  assert.match(plane, /RichMeow_Chat: Object\.freeze\(\{ kind: 'chat', waitForFullReply: true, neverStop: true/);
  assert.match(plane, /first_buddy: Object\.freeze\(\{ kind: 'chat', waitForFullReply: true, neverStop: true/);
  assert.match(daemon, /const neverStop = options\.neverStop === true;/);
  assert.match(daemon, /const stopOnProgress = options\.stopOnProgress === true && !neverStop;/);
  assert.match(daemon, /progressed && stopOnProgress && !stopped/);

  // Chat/skill/template must keep waiting until the counter moves, then stop.
  assert.match(plane, /chat_5: Object\.freeze\(\{ kind: 'chat', waitForFullReply: true, stopOnProgress: true/);
  assert.match(plane, /skill_1: Object\.freeze\(\{ kind: 'skill', waitForFullReply: true, stopOnProgress: true/);
  assert.match(plane, /template_5: Object\.freeze\(\{ kind: 'template', waitForFullReply: true, stopOnProgress: true/);
  assert.match(daemon, /stopOnProgress: action\.stopOnProgress === true/);
  assert.match(daemon, /neverStop: action\.neverStop === true/);
  assert.match(daemon, /sessionAction\('session\.wait', \{ receipt, timeoutMs: fullReplyTimeoutMs \}\)/);
  assert.match(daemon, /const message = action\.message \|\| \(waitForFullReply \? 'hello' : '1\+1='\)/);

  // The stop call must be guarded by a confirmed progress read, never by a timer.
  const waitFn = daemon.slice(
    daemon.indexOf('const growthWaitProgressAndStop'),
    daemon.indexOf('const growthExpertPlans')
  );
  const stopIndex = waitFn.indexOf("sessionAction('session.stop'");
  const progressIndex = waitFn.indexOf('if (progressed && stopOnProgress && !stopped)');
  assert.ok(stopIndex > 0 && progressIndex > 0 && progressIndex < stopIndex);
});

test('new-account onboarding tasks are ordered first and keep hello/full-reply behavior', () => {
  assert.deepEqual(ONBOARDING_TASK_ORDER, ['RichMeow_Chat', 'first_buddy', 'Library_read', 'wb_wechat_oa_subscribe_task']);
  const ordered = growthTaskOrder([
    growthTask({ taskCode: 'playbook_prompt' }),
    growthTask({ taskCode: 'first_buddy' }),
    growthTask({ taskCode: 'RichMeow_Chat' }),
    growthTask({ taskCode: 'chat_5' }),
  ]);
  assert.deepEqual(ordered.map((task) => task.taskCode), ['RichMeow_Chat', 'first_buddy', 'playbook_prompt', 'chat_5']);
  assert.equal(GROWTH_ACTIONS.RichMeow_Chat.kind, 'chat');
  assert.equal(GROWTH_ACTIONS.first_buddy.kind, 'chat');
  assert.equal(GROWTH_ACTIONS.RichMeow_Chat.waitForFullReply, true);
  assert.equal(GROWTH_ACTIONS.first_buddy.waitForFullReply, true);
});

test('accept verification tolerates a short eventual-consistency lag without re-accepting', async () => {
  let tasks = [
    growthTask({ taskCode: 'RichMeow_Chat', current: 0, target: 1 }),
    growthTask({ taskCode: 'first_buddy', current: 0, target: 1 }),
  ];
  let readsAfterAccept = 0;
  let acceptCalls = 0;
  const deps = {
    loadTasks: async () => {
      const snapshot = structuredClone(tasks);
      if (acceptCalls > 0) {
        readsAfterAccept++;
        if (readsAfterAccept > 1) {
          for (const task of tasks) if (task.state === 'not_accepted') task.state = 'in_progress';
        }
      }
      return snapshot;
    },
    acceptTasks: async (codes) => {
      acceptCalls++;
      for (const task of tasks) if (codes.includes(task.taskCode)) task.state = 'in_progress';
      return { accepted: codes };
    },
    claimTask: async () => ({}),
    performTask: async () => ({ status: 'completed' }),
    wait: async () => {},
    now: () => 1789574400000,
  };
  await runGrowthPlane(deps, { maxActionsPerTask: 1, pollDelayMs: 1, acceptRetryDelayMs: 1, acceptVerifyTimeoutMs: 50, verifyTimeoutMs: 1 });
  assert.equal(acceptCalls, 2);
});

test('onboarding tasks are accepted in a dedicated batch before later tasks', async () => {
  const harness = makeHarness([
    growthTask(),
    growthTask({ taskCode: 'playbook_prompt', title: '探索优秀灵感', current: 0, target: 1 }),
    growthTask({ taskCode: 'first_buddy', title: '领取一只 Buddy', current: 0, target: 1 }),
    growthTask({ taskCode: 'RichMeow_Chat', title: '桌面端对话1次', current: 0, target: 1 }),
  ]);
  const result = await runGrowthPlane(harness.deps, { maxActionsPerTask: 10, pollDelayMs: 0 });

  assert.deepEqual(harness.calls.accept, [['RichMeow_Chat'], ['first_buddy'], ['chat_5', 'playbook_prompt']]);
  assert.deepEqual(harness.calls.perform.slice(0, 2), ['RichMeow_Chat', 'first_buddy']);
  assert.equal(harness.calls.perform.filter((code) => code === 'chat_5').length, 5);
  assert.equal(harness.calls.perform.filter((code) => code === 'playbook_prompt').length, 1);
  assert.equal(result.ok, true);
});

test('one-click run executes onboarding tasks before any later task', async () => {
  const harness = makeHarness([
    growthTask({ taskCode: 'playbook_prompt', title: '探索优秀灵感', current: 0, target: 1 }),
    growthTask({ taskCode: 'first_buddy', title: '领取一只 Buddy', current: 0, target: 1 }),
    growthTask({ taskCode: 'RichMeow_Chat', title: '桌面端对话1次', current: 0, target: 1 }),
  ]);
  const result = await runGrowthPlane(harness.deps, { maxActionsPerTask: 10, pollDelayMs: 0 });
  assert.deepEqual(harness.calls.perform, ['RichMeow_Chat', 'first_buddy', 'playbook_prompt']);
  assert.equal(result.ok, true);
});

test('template selection skips names already present in conversation history', () => {
  const actions = [
    { index: 0, text: '创作文档' },
    { index: 1, text: '金融服务' },
    { index: 2, text: '深度研究' },
    { index: 3, text: '策划方案' },
    { index: 4, text: '定时任务' },
  ];
  assert.deepEqual(selectUnusedTemplate(actions, ['创作文档 1 天前', '深度研究 20 分钟前']), { index: 1, text: '金融服务' });
  assert.deepEqual(selectUnusedTemplate(actions, ['创作文档', '金融服务', '深度研究', '策划方案']), null);
  assert.deepEqual(selectUnusedTemplate([], ['anything']), null);
});

test('growth renderer scripts are complete IIFEs and preserve regex escapes', () => {
  const source = fs.readFileSync(path.join(__dirname, '../scripts/daemon.js'), 'utf8');
  const rendererStart = source.indexOf('const growthRenderer = async');
  const rendererEnd = source.indexOf('const growthExpertPlans', rendererStart);
  assert.ok(rendererStart > 0 && rendererEnd > rendererStart);
  const renderer = source.slice(rendererStart, rendererEnd);
  assert.match(renderer, /String\.raw`\(function\(args\)\{/);
  assert.match(renderer, /\}\)`\s*\+\s*'\('/);
  assert.doesNotMatch(renderer, /\}\)\(\)`\s*\+\s*'\('/);
  assert.match(renderer, /String\.raw`\(function\(\)\{/);
  assert.match(renderer, /replace\(\/\\s\+\/g/);
});

test('growth renderer uses the official automation editor, one-shot schedule, and expert-card selectors', () => {
  const source = fs.readFileSync(path.join(__dirname, '../scripts/daemon.js'), 'utf8');
  assert.match(source, /input.atm-modal-input\[placeholder="输入任务名称"\]/);
  assert.match(source, /automation-editor-modal \[contenteditable="true"\]/);
  assert.match(source, /atm-freq-menu-popover[\s\S]*单次/);
  assert.match(source, /detail\.allowFullAccessConfirm !== true/);
  assert.match(source, /growthWaitComposer\(12000\)/);
  assert.match(source, /growthClickExpertSummon/);
  assert.match(source, /summon-detail/);
  assert.match(source, /button\.click\(\)/);
  assert.match(source, /专家详情召唤按钮未出现/);
  assert.match(source, /cleanup\.dismissed !== true/);
  assert.match(source, /article\[class\*="_card_czjr9_"\]/);
  assert.match(source, /expert_team_confirm_continue/);
  assert.match(source, /allowExpertTeamConfirm/);
  assert.match(source, /growthWaitCleanTemplateHome\(20000\)/);
  assert.match(source, /growthWaitTemplatePrefill\(10000\)/);
  assert.match(source, /growthTemplateCandidates/);
  assert.match(source, /growthTemplateTried/);
  assert.match(source, /conversation-item/);
  assert.match(source, /selectUnusedTemplate/);
  assert.match(source, /stopAfterSendMs/);
  assert.match(source, /sm-card-name/);
  assert.match(source, /workbuddy:\/\/experts\?tab=skills/);
  assert.match(source, /技能身份不唯一/);
  assert.doesNotMatch(source, /if \(String\(name && text\(name\)\) === args\.name\) return true/);
  assert.doesNotMatch(source, /workbuddy:\/\/skills/);
  assert.match(source, /sm-skill-detail-overlay/);
  assert.match(source, /growthExpandConversationHistory/);
  assert.match(source, /查看更多/);
  assert.match(source, /postStopTimeoutMs:120000/);
  assert.match(source, /search-retry/);
  assert.match(source, /sm-skill-detail-btn--primary/);
  assert.match(source, /growth:skill:installed-tab/);
  assert.match(source, /growth:library:feed-title/);
  assert.match(source, /doc-feed-doc-title-pc/);
  assert.match(source, /growth:template:candidate-failed/);
  assert.doesNotMatch(source, /article\[class\*="_card_"\][\s\S]{0,200}growth:expert-team/);
});

test('the all-account preset keeps processing later accounts after one failure', () => {
  const preset = JSON.parse(fs.readFileSync(path.join(__dirname, '../scripts/builtin/automations/growth-one-click-all.json'), 'utf8'));
  assert.equal(preset.steps[0].continueOnError, true);
  assert.equal(preset.steps[0].switch, true);
  assert.equal(preset.steps[0].steps[0].allowFullAccessConfirm, false);
  assert.equal(preset.steps[0].steps[0].allowExpertTeamConfirm, true);
  assert.equal(preset.steps[0].steps[0].removeActivitySessions, true);
});

test('every growth preset removes its activity conversations by default', () => {
  const files = [
    'growth-one-click-current.json',
    'growth-one-click-current-full.json',
    'growth-one-click-all.json',
    'growth-one-click-all-full.json',
  ];
  for (const file of files) {
    const preset = JSON.parse(fs.readFileSync(path.join(__dirname, '../scripts/builtin/automations', file), 'utf8'));
    const steps = preset.steps[0].op === 'account.forEach' ? preset.steps[0].steps : preset.steps;
    assert.equal(steps[0].op, 'growth.complete');
    assert.equal(steps[0].removeActivitySessions, true, file);
  }
});

test('growth cleanup is wired to the local API and scoped to this run', () => {
  const source = fs.readFileSync(path.join(__dirname, '../scripts/daemon.js'), 'utf8');
  assert.match(source, /const \{ cleanupGrowthActivitySessions(?:, [^}]+)? \} = require\('\.\/growth-session-cleanup\.js'\)/);
  assert.match(source, /growthTouchedConversations\.length = 0/);
  assert.match(source, /rememberGrowthConversation\(receipt\)/);
  assert.match(source, /growthCleanupCreatedResources\(result, growthOptions\)/);
  assert.match(source, /growthCleanupConversations\(\{ removeActivitySessions: options\.removeActivitySessions \}\)/);
  assert.match(source, /growthResourceState\.installedSkillsBeforeReady = true/);
  assert.match(source, /growthResourceState\.installedSkillsAfterReady = true/);
  assert.match(source, /growthResourceState\.automationIdsBeforeReady = true/);
  assert.match(source, /growthResourceState\.automationIdsAfterReady = true/);
  assert.match(source, /const skillLedgerReady = !!\(growthResourceState\.installedSkillsBeforeReady &&[\s\S]*?growthResourceState\.installedSkillsAfterReady && skillConfirmed\)/);
  assert.match(source, /const automationLedgerReady = !!\(growthResourceState\.automationIdsBeforeReady &&[\s\S]*?growthResourceState\.automationIdsAfterReady && automationConfirmed\)/);
  assert.match(source, /installedSkillsBefore: skillLedgerReady \? growthResourceState\.installedSkillsBefore : null/);
  assert.match(source, /automationIdsBefore: automationLedgerReady \? growthResourceState\.automationIdsBefore : null/);
  assert.doesNotMatch(source, /cleanupConfirmTaskCodes/);
  assert.match(source, /try \{[\s\S]*await growthPrepareResourceLedger\(\);[\s\S]*\} finally \{[\s\S]*growthCleanupCreatedResources\(result, growthOptions\)/);
  assert.match(source, /await growthSnapshotSkills\('after', \{ cleanup:true \}\)/);
  // A path, when present, is authoritative; source-only fallback is unsafe because
  // multiple marketplace skills can share one source.
  assert.match(source, /var sourceMatch = !args\.filePath && !!args\.source && !!source && source === args\.source/);
  assert.doesNotMatch(source, /if \(hasPath \|\| \(args\.source && source && source === args\.source\)\)/);
  const cleanupStart = source.indexOf('const growthCleanupCreatedResources = async');
  const cleanupEnd = source.indexOf('const growthPerformTask', cleanupStart);
  assert.ok(cleanupStart >= 0 && cleanupEnd > cleanupStart, 'cleanup function must exist');
  const cleanupSource = source.slice(cleanupStart, cleanupEnd);
  const skillAfterIndex = cleanupSource.indexOf("await growthSnapshotSkills('after', { cleanup:true })");
  const automationAfterIndex = cleanupSource.indexOf("await growthSnapshotAutomations('after')");
  const skillLedgerIndex = cleanupSource.indexOf('const skillLedgerReady = !!(');
  const automationLedgerIndex = cleanupSource.indexOf('const automationLedgerReady = !!(');
  assert.ok(skillAfterIndex >= 0 && skillLedgerIndex > skillAfterIndex,
    'skill after-snapshot must run before ledger readiness is computed');
  assert.ok(automationAfterIndex >= 0 && automationLedgerIndex > automationAfterIndex,
    'automation after-snapshot must run before ledger readiness is computed');
  // Cleanup must never use a remote HTTP client; it goes through local httpJson.
  assert.match(source, /request: httpJson/);
  assert.doesNotMatch(source, /fetchWithTimeout\('http:\/\/127\.0\.0\.1:' \+ ACTUAL_PORT \+ '\/api\/sessions\/delete'/);
});

test('explicit full-access presets are separate from the safe defaults', () => {
  const current = JSON.parse(fs.readFileSync(path.join(__dirname, '../scripts/builtin/automations/growth-one-click-current-full.json'), 'utf8'));
  const all = JSON.parse(fs.readFileSync(path.join(__dirname, '../scripts/builtin/automations/growth-one-click-all-full.json'), 'utf8'));
  assert.match(current.name, /含完全访问授权/);
  assert.match(all.name, /含完全访问授权/);
  assert.equal(current.steps[0].allowFullAccessConfirm, true);
  assert.equal(current.steps[0].allowExpertTeamConfirm, true);
  assert.equal(all.steps[0].steps[0].allowFullAccessConfirm, true);
  assert.equal(all.steps[0].steps[0].allowExpertTeamConfirm, true);
  assert.equal(all.steps[0].continueOnError, true);
});

test('one-click run accepts tasks, advances chat to target, claims fresh completion, and skips manual work', async () => {
  const harness = makeHarness([
    growthTask(),
    growthTask({ taskCode: 'playbook_prompt', title: '探索优秀灵感', jumpUrl: 'workbuddy://playbook', current: 0, target: 1 }),
    growthTask({ taskCode: 'Expert_Philanthropy', title: '公益任务', current: 0, target: 1, state: 'not_accepted' }),
    growthTask({ taskCode: 'completed_reward', title: '可领奖', current: 1, target: 1, state: 'completed' }),
    growthTask({ taskCode: 'claimed_reward', title: '已领奖', current: 1, target: 1, state: 'claimed' }),
    growthTask({ taskCode: 'completed_no_reward', title: '无奖励', hasReward: false, current: 1, target: 1, state: 'completed' }),
  ]);

  const result = await runGrowthPlane(harness.deps, { maxActionsPerTask: 10, pollDelayMs: 0 });

  assert.deepEqual(harness.calls.accept[0].sort(), ['Expert_Philanthropy', 'chat_5', 'playbook_prompt'].sort());
  assert.equal(harness.calls.perform.filter((code) => code === 'chat_5').length, 5);
  assert.equal(harness.calls.perform.filter((code) => code === 'playbook_prompt').length, 1);
  assert.equal(harness.calls.perform.includes('Expert_Philanthropy'), false);
  assert.deepEqual(harness.calls.claim.sort(), ['chat_5', 'completed_reward', 'playbook_prompt'].sort());
  assert.equal(harness.calls.claim.includes('claimed_reward'), false);
  assert.equal(harness.calls.claim.includes('completed_no_reward'), false);
  assert.equal(result.summary.claimed, 4);
  assert.equal(result.summary.claimedThisRun, 3);
  assert.equal(result.summary.manual.some((item) => item.taskCode === 'Expert_Philanthropy'), true);
  assert.equal(result.ok, true);
});

test('a page action that needs manual consent is reported as manual, not as a hidden success', async () => {
  const harness = makeHarness([growthTask({ taskCode: 'automation_1', title: '设置自动化任务', current: 0, target: 1 })], {
    performOutcome: { status: 'manual', reason: '官方要求确认完全访问；已取消创建' },
  });
  const result = await runGrowthPlane(harness.deps, { maxActionsPerTask: 10, pollDelayMs: 0 });

  assert.equal(harness.calls.perform.length, 1);
  assert.equal(result.summary.manual.length, 1);
  assert.equal(result.summary.manual[0].taskCode, 'automation_1');
  assert.match(result.summary.manual[0].reason, /完全访问/);
  assert.equal(result.summary.failed.length, 0);
  assert.equal(result.ok, true);
});

test('one-click run never resends when a task makes no server-side progress', async () => {
  const harness = makeHarness([growthTask()], { noProgress: true });
  const result = await runGrowthPlane(harness.deps, { maxActionsPerTask: 10, pollDelayMs: 0 });

  assert.equal(harness.calls.perform.length, 1);
  assert.equal(result.summary.failed.length, 1);
  assert.match(result.summary.failed[0].reason, /未检测到服务端进度/);
  assert.equal(result.ok, false);
});

test('waiting tasks get accepted (计时要靠接取启动) but never trigger UI actions; locked ones stay untouched', async () => {
  const harness = makeHarness([
    growthTask({ taskCode: 'wb_wechat_oa_subscribe_task', title: '关注公众号', current: 0, target: 1 }),
    growthTask({ taskCode: 'future_task', title: '未来任务', current: 0, target: 1, locked: true }),
  ]);
  const result = await runGrowthPlane(harness.deps, { maxActionsPerTask: 10, pollDelayMs: 0 });

  // 关注公众号是「等满 24 小时」型任务：不接取服务端就不会开始计时，
  // 所以必须接取；但它没有任何可执行的页面动作。locked 的任务服务端会拒绝，不能接。
  assert.deepEqual(harness.calls.accept, [['wb_wechat_oa_subscribe_task']]);
  assert.equal(harness.calls.perform.length, 0);
  assert.equal(result.summary.waiting.length, 2);
});

test('rerunning the same one-click task is idempotent after all rewards are claimed', async () => {
  const harness = makeHarness([
    growthTask({ current: 5, target: 5, state: 'claimed' }),
    growthTask({ taskCode: 'completed_reward', current: 1, target: 1, state: 'claimed' }),
  ]);
  const result = await runGrowthPlane(harness.deps, { maxActionsPerTask: 10, pollDelayMs: 0 });

  assert.equal(harness.calls.accept.length, 0);
  assert.equal(harness.calls.claim.length, 0);
  assert.equal(harness.calls.perform.length, 0);
  assert.equal(result.summary.claimed, 2);
  assert.equal(result.summary.claimedThisRun, 0);
  assert.equal(result.ok, true);
});
