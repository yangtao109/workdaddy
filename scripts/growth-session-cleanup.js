'use strict';

// Deletes only the conversations created by the current growth run. Keeping this
// separate from daemon.js makes the safety rules testable: the caller supplies an
// exact allow-list, and the module never discovers or deletes anything else.

function normalizeGrowthSessionIds(value) {
  const ids = Array.isArray(value) ? value : [];
  const seen = new Set();
  const result = [];
  for (const raw of ids) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || id.length > 200) continue;
    if (id === '.' || id === '..') continue;
    if (/[\\/\x00-\x1f\x7f]/.test(id)) continue;
    if (/^[ .]|[ .]$/.test(id)) continue;
    if (/[<>:"|?*]/.test(id)) continue;
    if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id)) continue;
    if (/^[A-Za-z]:/.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * @param {object} options
 * @param {string[]} options.ids  Conversation ids created by this run only.
 * @param {boolean} [options.removeActivitySessions]  false disables deletion.
 * @param {(url:string, method:string, body:object, headers:object)=>Promise<object>} options.request
 * @param {string} options.token  Local WorkDaddy API token.
 * @param {string} options.baseUrl  e.g. http://127.0.0.1:47832
 * @param {(message:string)=>void} [options.log]
 */
async function cleanupGrowthActivitySessions(options = {}) {
  if (options.removeActivitySessions === false) return { attempted: false, deleted: 0, failed: [] };
  const ids = normalizeGrowthSessionIds(options.ids);
  if (!ids.length) return { attempted: true, deleted: 0, failed: [] };
  if (typeof options.request !== 'function') throw new Error('缺少本地 API 请求能力');
  if (!options.token) return { attempted: false, deleted: 0, failed: [], error: '本地 API 令牌不可用' };
  const baseUrl = String(options.baseUrl || '').replace(/\/+$/, '');
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(baseUrl)) {
    throw new Error('拒绝向非本机地址发送会话删除请求');
  }
  let deleted = 0;
  const failed = [];
  for (const id of ids) {
    try {
      const body = await options.request(baseUrl + '/api/sessions/delete', 'POST', { ids: [id] }, {
        'Content-Type': 'application/json',
        'X-WorkDaddy-Token': options.token,
      });
      if (!body || body.ok !== true) throw new Error(body && (body.error || body.message) || '删除接口未确认成功');
      deleted += Number(body.deleted) || 0;
    } catch (error) {
      failed.push(id);
      if (typeof options.log === 'function') {
        options.log('growth:cleanup:failed:' + String(error && error.message || error).slice(0, 120));
      }
    }
  }
  if (typeof options.log === 'function') {
    options.log('growth:cleanup:deleted=' + deleted + ':failed=' + failed.length);
  }
  return { attempted: true, deleted, failed };
}

module.exports = { cleanupGrowthActivitySessions, normalizeGrowthSessionIds };
