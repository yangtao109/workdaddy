'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../scripts/inject.js'), 'utf8');
const clientStart = source.indexOf('function wbsClientVersion(');
const clientEnd = source.indexOf('  var WBS_LANGUAGE', clientStart);
function clientVersion(ua, ai = false) {
  return new Function('WBS_PROFILE_IS_AI', 'ua', source.slice(clientStart, clientEnd) + '\nreturn wbsClientVersion(ua);')(ai, ua);
}
const labelStart = source.indexOf('function wbsReleaseVersionLabel(');
const labelEnd = source.indexOf('\n  function wbsClientVersion(', labelStart);
function releaseVersionLabel(version, base, language = 'zh') {
  return new Function('projectVersion', 'officialWorkDaddyVersion', 'language', source.slice(labelStart, labelEnd) + '\nreturn wbsReleaseVersionLabel(projectVersion, officialWorkDaddyVersion, language);')(version, base, language);
}
const projectLabelStart = source.indexOf('function wbsProjectVersionLabel(');
const projectLabelEnd = source.indexOf('\n  function wbsReleaseVersionLabel(', projectLabelStart);
function projectVersionLabel(version) {
  return new Function('projectVersion', source.slice(projectLabelStart, projectLabelEnd) + '\nreturn wbsProjectVersionLabel(projectVersion);')(version);
}
test('legacy client version parser ignores Chrome and Electron versions', () => {
  assert.equal(clientVersion('Mozilla/5.0 WorkBuddy/5.5.3 Chrome/138.0.0.0 Electron/37.10.3'), '5.5.3');
  assert.equal(clientVersion('Mozilla/5.0 WorkBuddy/5.5.3.0 Chrome/138.0.0.0'), '5.5.3.0');
  assert.equal(clientVersion('Mozilla/5.0 WorkBuddyAI/5.5.3 Chrome/138.0.0.0', true), '5.5.3');
  assert.equal(clientVersion('WorkBuddy/5.5.3', true), '5.5.3');
  assert.equal(clientVersion('WorkBuddyAI/5.5.3'), '');
  assert.equal(clientVersion('Chrome/138.0.0.0 Electron/37.10.3'), '');
  assert.equal(clientVersion('WorkBuddy/5.5.3<script>'), '');
});
test('WorkDaddy release label names the official WorkDaddy baseline', () => {
  assert.equal(releaseVersionLabel('1.0.0', '1.2.23'), 'v1.0.0\uFF08\u57FA\u4E8E\u5B98\u65B9 WorkDaddy v1.2.23\uFF09');
  assert.equal(releaseVersionLabel('1.0.0', '1.2.23', 'en'), 'v1.0.0 (based on official WorkDaddy v1.2.23)');
  assert.equal(releaseVersionLabel('1.0.0', '', 'zh'), 'v1.0.0');
  assert.equal(releaseVersionLabel('__WBS_VERSION__', '1.2.23', 'zh'), '');
});
test('WorkDaddy project label contains only the project version', () => {
  assert.equal(projectVersionLabel('1.0.1'), 'v1.0.1');
  assert.equal(projectVersionLabel('__WBS_VERSION__'), '');
});
test('WorkDaddy header ignores the installed WorkBuddy client version', () => {
  const begin = source.indexOf("var versionLine = root.querySelector('#wbs-version-line')");
  const finish = source.indexOf("    listen(window, 'workdaddy:automation-toast'", begin);
  const render = new Function('root', 'WBS_VERSION', 'WBS_OFFICIAL_WORKDADDY_VERSION', 'WBS_LANGUAGE', 'wbsReleaseVersionLabel', 'wbsProjectVersionLabel', 'CAPS', 'WBS_BRAND', 'navigator', source.slice(begin, finish));
  const label = { textContent: '' };
  const root = { querySelector: () => label };
  render(root, '1.0.1', '1.2.23', 'zh', releaseVersionLabel, projectVersionLabel, { apiTransport: 'cdp' }, 'WorkDaddy', { userAgent: 'WorkBuddy/5.11.3' });
  assert.equal(label.textContent, projectVersionLabel('1.0.1'));
  assert.notEqual(label.textContent.includes('5.11.3'), true);
});
test('non-WorkDaddy CDP profiles retain their product-specific label', () => {
  const begin = source.indexOf("var versionLine = root.querySelector('#wbs-version-line')");
  const finish = source.indexOf("    listen(window, 'workdaddy:automation-toast'", begin);
  const render = new Function('root', 'WBS_VERSION', 'WBS_OFFICIAL_WORKDADDY_VERSION', 'WBS_LANGUAGE', 'wbsReleaseVersionLabel', 'wbsProjectVersionLabel', 'CAPS', 'WBS_BRAND', 'navigator', source.slice(begin, finish));
  const label = { textContent: '' };
  const root = { querySelector: () => label };
  render(root, '1.2.192', '1.2.23', 'zh', releaseVersionLabel, projectVersionLabel, { apiTransport: 'cdp' }, 'CodeDaddy CN', { userAgent: 'CodeBuddy/4.12.1' });
  assert.equal(label.textContent,'(v1.2.192 for CodeDaddy CN)');
});
