'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  cleanupGrowthResources,
  diffInstalledSkills,
  normalizeAutomationIds,
  normalizeModelSelection,
  snapshotInstalledSkills,
} = require('../scripts/growth-resource-cleanup');

test('resource cleanup keeps an exact skill ledger and ignores malformed rows', () => {
  const skills = snapshotInstalledSkills([
    { name: 'A', skillId: 'skill_a', installedAt: 1 },
    { name: 'A duplicate', skillId: 'skill_a', installedAt: 2 },
    { name: 'B', slug: 'b', filePath: 'C:\\Skills\\b\\SKILL.md' },
    { name: 'bad', skillId: 'bad\u0000id' },
    null,
  ]);
  assert.deepEqual(skills.map((item) => item.identity), ['id:skill_a', 'slug:b']);
  assert.deepEqual(diffInstalledSkills([{ skillId: 'skill_a' }], [{ skillId: 'skill_a' }, { skillId: 'skill_new' }]).map((item) => item.identity), ['id:skill_new']);
});

test('missing before snapshots never turn a lone after snapshot into a deletion', async () => {
  let skillsCalled = 0;
  let automationsCalled = 0;
  const result = await cleanupGrowthResources({
    accountUid: 'account_1',
    installedSkillsBefore: null,
    installedSkillsAfter: [{ skillId: 'skill_new', name: 'new' }],
    automationIdsBefore: null,
    automationIdsAfter: ['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'],
    uninstallSkill: async () => { skillsCalled++; return true; },
    removeAutomations: async () => { automationsCalled++; return { removed: [], failed: [] }; },
  });
  assert.equal(skillsCalled, 0);
  assert.equal(automationsCalled, 0);
  assert.equal(result.skills.removed, 0);
  assert.equal(result.automations.removed, 0);
});

test('only the uniquely added skill is uninstalled; existing skills are untouched', async () => {
  const uninstalled = [];
  const result = await cleanupGrowthResources({
    accountUid: 'account_1',
    installedSkillsBefore: [{ skillId: 'skill_old', name: 'old' }],
    installedSkillsAfter: [{ skillId: 'skill_old', name: 'old' }, { skillId: 'skill_new', name: 'new' }],
    uninstallSkill: async (skill) => { uninstalled.push(skill.skillId); return true; },
  });
  assert.deepEqual(uninstalled, ['skill_new']);
  assert.equal(result.skills.removed, 1);
});

test('ambiguous skill additions fail closed', async () => {
  let called = 0;
  const logs = [];
  const result = await cleanupGrowthResources({
    installedSkillsBefore: [],
    installedSkillsAfter: [{ skillId: 'skill_a' }, { skillId: 'skill_b' }],
    uninstallSkill: async () => { called++; return true; },
    log: (line) => logs.push(line),
  });
  assert.equal(called, 0);
  assert.equal(result.skills.removed, 0);
  assert.match(result.skills.failed[0], /不唯一/);
  assert.equal(logs.some((line) => line.includes('ambiguous')), true);
});

test('automation cleanup only targets the one id newly added after the run snapshot', async () => {
  const requested = [];
  const result = await cleanupGrowthResources({
    automationIdsBefore: ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'],
    automationIdsAfter: ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'],
    removeAutomations: async (ids) => { requested.push(ids.slice()); return { removed: ids.slice(), failed: [] }; },
  });
  assert.deepEqual(requested, [['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb']]);
  assert.equal(result.automations.removed, 1);
});

test('automation cleanup refuses ambiguous or malformed additions', async () => {
  let called = 0;
  const invalid = normalizeAutomationIds(['x', '../bad', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa']);
  assert.deepEqual(invalid, ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa']);
  const result = await cleanupGrowthResources({
    automationIdsBefore: [],
    automationIdsAfter: ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'],
    removeAutomations: async () => { called++; return { removed: [], failed: [] }; },
  });
  assert.equal(called, 0);
  assert.match(result.automations.failed[0], /不唯一/);
});

test('model cleanup only restores a validated changed selection', async () => {
  const restored = [];
  const selection = {
    model: 'hy4free',
    previousModel: 'default-model',
    storageKey: 'cb-newtask:model:account_1',
    previousRaw: '{"id":"default-model"}',
    changed: true,
  };
  assert.deepEqual(normalizeModelSelection(selection), selection);
  assert.equal(normalizeModelSelection({ ...selection, storageKey: 'other' }), null);
  const result = await cleanupGrowthResources({
    modelSelection: selection,
    restoreModel: async (value) => { restored.push(value); return { restored: true }; },
  });
  assert.deepEqual(restored, [selection]);
  assert.equal(result.model.restored, true);
});

test('cleanup failures are reported without throwing and do not hide session results', async () => {
  const logs = [];
  const result = await cleanupGrowthResources({
    sessionIds: ['conv-1'],
    removeSessions: async () => ({ deleted: 1, failed: [] }),
    installedSkillsBefore: [],
    installedSkillsAfter: [{ skillId: 'skill_new' }],
    uninstallSkill: async () => { throw new Error('official uninstall failed'); },
    automationIdsBefore: [],
    automationIdsAfter: ['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'],
    removeAutomations: async () => { throw new Error('automation delete failed'); },
    log: (line) => logs.push(line),
  });
  assert.equal(result.sessions.removed, 1);
  assert.deepEqual(result.sessions.failed, []);
  assert.equal(result.skills.failed.length, 1);
  assert.equal(result.automations.failed.length, 1);
  assert.equal(logs.some((line) => line.includes('skills:error')), true);
  assert.equal(logs.some((line) => line.includes('automations:error')), true);
});

test('session cleanup opt-out still runs model/skill cleanup', async () => {
  let sessions = 0;
  let models = 0;
  await cleanupGrowthResources({
    removeActivitySessions: false,
    removeSessions: async () => { sessions++; return { deleted: 0, failed: [] }; },
    modelSelection: { model: 'hy4free', previousModel: 'default', storageKey: 'cb-newtask:model:a', previousRaw: null, changed: true },
    restoreModel: async () => { models++; return { restored: true }; },
  });
  assert.equal(sessions, 0);
  assert.equal(models, 1);
});
