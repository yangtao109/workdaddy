'use strict';

// Rolls back only resources that the current growth run created. The caller
// supplies an exact ledger; this module never discovers resources by name and
// never removes anything that existed before the run.

const crypto = require('node:crypto');

function normalizeUid(value) {
  const uid = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9_-]{1,128}$/.test(uid) ? uid : '';
}

function normalizeSkillKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!key || key.length > 300 || /[\x00-\x1f\x7f]/.test(key)) return '';
  return key;
}

function skillIdentity(entry) {
  if (!entry || typeof entry !== 'object') return '';
  const skillId = normalizeSkillKey(entry.skillId);
  if (skillId) return 'id:' + skillId;
  const slug = normalizeSkillKey(entry.slug);
  if (slug) return 'slug:' + slug;
  const filePath = normalizeSkillKey(entry.filePath);
  if (filePath) return 'path:' + filePath.toLowerCase();
  // Name is display-only. A malformed stable identifier must not degrade into a
  // name-based match that could target an unrelated installed skill.
  return '';
}

function snapshotInstalledSkills(value) {
  const rows = Array.isArray(value) ? value : [];
  const seen = new Set();
  const result = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const identity = skillIdentity(row);
    if (!identity || seen.has(identity)) continue;
    seen.add(identity);
    result.push({
      identity,
      name: normalizeSkillKey(row.name),
      slug: normalizeSkillKey(row.slug),
      skillId: normalizeSkillKey(row.skillId),
      filePath: normalizeSkillKey(row.filePath),
      installedAt: Number.isFinite(Number(row.installedAt)) ? Number(row.installedAt) : null,
    });
  }
  return result;
}

function diffInstalledSkills(before, after) {
  const oldIdentities = new Set(snapshotInstalledSkills(before).map((item) => item.identity));
  return snapshotInstalledSkills(after).filter((item) => !oldIdentities.has(item.identity));
}

function normalizeAutomationIds(value) {
  const rows = Array.isArray(value) ? value : [];
  const seen = new Set();
  const result = [];
  for (const raw of rows) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!/^[0-9a-f-]{8,128}$/i.test(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function normalizeModelSelection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const model = normalizeSkillKey(value.model);
  const previousModel = normalizeSkillKey(value.previousModel);
  const storageKey = normalizeSkillKey(value.storageKey);
  if (!model || !previousModel || !storageKey || !/^cb-newtask:model:/.test(storageKey)) return null;
  const previousRaw = value.previousRaw == null ? null : String(value.previousRaw);
  return { model, previousModel, storageKey, previousRaw, changed: value.changed === true };
}

function resourceHash(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

/**
 * @param {object} options
 * @param {string} options.accountUid
 * @param {string[]} [options.sessionIds]
 * @param {boolean} [options.removeActivitySessions]
 * @param {object[]} [options.installedSkillsBefore]
 * @param {object[]} [options.installedSkillsAfter]
 * @param {string[]} [options.automationIdsBefore]
 * @param {string[]} [options.automationIdsAfter]
 * @param {object} [options.modelSelection]
 * @param {(options:object)=>Promise<object>} options.removeSessions
 * @param {(skill:object)=>Promise<boolean>} [options.uninstallSkill]
 * @param {(ids:string[])=>Promise<{removed:string[], failed:string[]}>} [options.removeAutomations]
 * @param {(selection:object)=>Promise<object>} [options.restoreModel]
 * @param {(line:string)=>void} [options.log]
 */
async function cleanupGrowthResources(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {};
  const accountUid = normalizeUid(options.accountUid);
  const summary = {
    sessions: { removed: 0, failed: [] },
    skills: { removed: 0, skippedExisting: 0, failed: [] },
    automations: { removed: 0, skippedExisting: 0, failed: [] },
    model: { restored: false, skipped: true },
  };

  if (options.removeActivitySessions !== false) {
    try {
      const result = await options.removeSessions({
        ids: Array.isArray(options.sessionIds) ? options.sessionIds : [],
      });
      summary.sessions.removed = Math.max(0, Number(result && result.deleted) || 0);
      summary.sessions.failed = Array.isArray(result && result.failed) ? result.failed.slice(0, 100) : [];
    } catch (error) {
      summary.sessions.failed.push(String(error && error.message || error).slice(0, 160));
      log('growth:cleanup:sessions:error:' + String(error && error.message || error).slice(0, 140));
    }
  }

  if (typeof options.uninstallSkill === 'function') {
    if (!Array.isArray(options.installedSkillsBefore) || !Array.isArray(options.installedSkillsAfter)) {
      log('growth:cleanup:skills:ledger-unavailable');
    } else {
      const before = snapshotInstalledSkills(options.installedSkillsBefore);
      const beforeIds = new Set(before.map((item) => item.identity));
      const added = diffInstalledSkills(before, options.installedSkillsAfter);
      if (added.length > 1) {
        summary.skills.failed.push('本轮新增技能不唯一，已保留全部技能');
        log('growth:cleanup:skills:ambiguous:' + added.length);
      } else if (added.length === 1) {
        const skill = added[0];
        if (beforeIds.has(skill.identity)) {
          summary.skills.skippedExisting += 1;
        } else {
          try {
            const confirmed = await options.uninstallSkill(skill);
            if (confirmed === true) summary.skills.removed = 1;
            else {
              summary.skills.failed.push(skill.name || skill.identity);
              log('growth:cleanup:skills:unconfirmed:' + skill.identity);
            }
          } catch (error) {
            summary.skills.failed.push(skill.name || skill.identity);
            log('growth:cleanup:skills:error:' + String(error && error.message || error).slice(0, 140));
          }
        }
      }
    }
  }

  if (typeof options.removeAutomations === 'function') {
    if (!Array.isArray(options.automationIdsBefore) || !Array.isArray(options.automationIdsAfter)) {
      log('growth:cleanup:automations:ledger-unavailable');
    } else {
      const before = new Set(normalizeAutomationIds(options.automationIdsBefore));
      const added = normalizeAutomationIds(options.automationIdsAfter).filter((id) => !before.has(id));
      if (added.length > 1) {
        summary.automations.failed.push('本轮新增定时任务不唯一，已保留全部任务');
        log('growth:cleanup:automations:ambiguous:' + added.length);
      } else if (added.length === 1) {
        try {
          const result = await options.removeAutomations(added);
          summary.automations.removed = Array.isArray(result && result.removed) ? result.removed.length : 0;
          summary.automations.failed = Array.isArray(result && result.failed) ? result.failed.slice(0, 100) : [];
        } catch (error) {
          summary.automations.failed.push(added[0]);
          log('growth:cleanup:automations:error:' + String(error && error.message || error).slice(0, 140));
        }
      }
    }
  }

  const selection = normalizeModelSelection(options.modelSelection);
  if (selection && selection.changed && typeof options.restoreModel === 'function') {
    summary.model.skipped = false;
    try {
      const result = await options.restoreModel(selection);
      summary.model.restored = !!(result && result.restored === true);
      if (!summary.model.restored) log('growth:cleanup:model:unconfirmed');
    } catch (error) {
      log('growth:cleanup:model:error:' + String(error && error.message || error).slice(0, 140));
    }
  } else if (selection && selection.changed) {
    summary.model.skipped = false;
  }

  return summary;
}

module.exports = {
  cleanupGrowthResources,
  diffInstalledSkills,
  normalizeAutomationIds,
  normalizeModelSelection,
  normalizeSkillKey,
  skillIdentity,
  snapshotInstalledSkills,
  resourceHash,
};
