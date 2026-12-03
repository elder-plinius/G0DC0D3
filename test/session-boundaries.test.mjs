import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { PERMISSION_PRESETS } from '../src/permissions.mjs';
import { computeEffectiveBoundary } from '../src/workspace-grants.mjs';

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');
const settings = read('../public/settings.js');
const classifier = settings.slice(settings.indexOf('function rulesSignature('), settings.indexOf('function activePermissionRulesForScope('));
const inherited = { rules: PERMISSION_PRESETS.safe, presets: PERMISSION_PRESETS };

function view(task = null) {
  const entries = new Map();
  const state = { permissions: inherited, privacy: { settings: { localOnly: false } } };
  const context = { state, globalPermissionsState: inherited, selectedData: { task }, settingsTask: () => task,
    $(id) {
      return { querySelector(selector) {
        const key = `${id} ${selector}`;
        if (!entries.has(key)) entries.set(key, {});
        return entries.get(key);
      } };
    },
  };
  const { sessionBoundaryLabels, refreshSessionBoundaryPanels } = runInNewContext(
    `${classifier}\n${read('../public/session-boundaries.js')}\n({ sessionBoundaryLabels, refreshSessionBoundaryPanels })`, context);
  return { state, sessionBoundaryLabels, refreshSessionBoundaryPanels,
    label: (id, key) => entries.get(`#${id}-session-boundaries [data-session-boundary="${key}"]`)?.textContent };
}

function taskWithBoundary(task, options = {}) {
  return { ...task, boundary: computeEffectiveBoundary(task, { globalPermissions: inherited, privacy: { localOnly: false }, ...options }) };
}

test('panels use upstream live mode and every extra grant, including access level', () => {
  const ro = taskWithBoundary({ workspace: '/project', workspaceMode: 'live_ro' });
  const rw = taskWithBoundary({ workspace: '/project', workspaceMode: 'live_rw', extraDirectories: [
    { alias: 'docs', path: '/docs/<demo>', access: 'ro' }, { alias: 'lib', path: '/lib', access: 'rw' },
  ] });
  const { sessionBoundaryLabels, refreshSessionBoundaryPanels, label } = view(rw);
  assert.equal(sessionBoundaryLabels(ro).workspace, 'Live folder (read-only) — /project; no extra directory grants');
  refreshSessionBoundaryPanels();
  for (const id of ['settings', 'inspector']) {
    assert.equal(label(id, 'workspace'), 'Live folder (editable) — /project; extra directories: @extra/docs: /docs/<demo> (read-only); @extra/lib: /lib (read/write)');
  }
});

test('fresh global policy updates both panels even when task detail is unchanged', () => {
  const task = taskWithBoundary({ workspace: '/project', workspaceMode: 'copy', execution: { enabled: true, network: true } });
  const { state, refreshSessionBoundaryPanels, label } = view(task);
  refreshSessionBoundaryPanels();
  assert.equal(label('inspector', 'network'), 'Granted for commands');
  assert.equal(label('inspector', 'approvals'), 'Ask Shell & Deletes (inherited default)');
  state.privacy = { settings: { localOnly: true } };
  state.permissions = { ...inherited, rules: PERMISSION_PRESETS.default };
  refreshSessionBoundaryPanels(task);
  for (const id of ['settings', 'inspector']) {
    assert.equal(label(id, 'network'), 'Granted, but blocked by Local-Only airgap');
    assert.equal(label(id, 'approvals'), 'Ask Every Action (inherited default)');
  }
  refreshSessionBoundaryPanels(null);
  assert.equal(label('inspector', 'workspace'), 'No session selected');
});

test('fixtures, Plan Mode, sandbox availability, and argument-bound rules are reported accurately', () => {
  const task = { workspace: '/project', execution: { enabled: true, network: true } };
  const { sessionBoundaryLabels } = view();
  assert.match(sessionBoundaryLabels(taskWithBoundary({ ...task, planMode: true })).network, /Plan Mode/);
  assert.match(sessionBoundaryLabels(taskWithBoundary(task, { executionAvailable: false })).network, /sandbox is unavailable/);
  assert.match(sessionBoundaryLabels({ ...task, fixtureId: 'test' }).approvals, /No approval rules/);
  const scoped = view(taskWithBoundary(task));
  scoped.state.permissions = { ...inherited, rules: PERMISSION_PRESETS.safe.map((rule, index) => index ? rule : { ...rule, argsHash: 'bound' }) };
  scoped.refreshSessionBoundaryPanels();
  assert.match(scoped.label('inspector', 'approvals'), /Custom .*inherited default/);
});

test('refresh does not throw if called before settings.js globals are defined', () => {
  const entries = new Map();
  const task = taskWithBoundary({ workspace: '/project', workspaceMode: 'copy', execution: { enabled: true, network: false } });
  const early = runInNewContext(
    `${read('../public/session-boundaries.js')}\n({ renderSessionBoundaries, refreshSessionBoundaryPanels })`,
    {
      state: { permissions: inherited, privacy: { settings: { localOnly: false } } },
      selectedData: { task },
      $(id) {
        return { querySelector(selector) {
          const key = `${id} ${selector}`;
          if (!entries.has(key)) entries.set(key, {});
          return entries.get(key);
        } };
      },
    },
  );
  assert.doesNotThrow(() => early.refreshSessionBoundaryPanels(null));
  assert.doesNotThrow(() => early.refreshSessionBoundaryPanels(task));
  assert.doesNotThrow(() => early.renderSessionBoundaries({ querySelector: () => ({}) }, task, false, inherited.rules));
});

test('both panels and both poll refresh paths are wired', () => {
  const indexHtml = read('../public/index.html');
  assert.match(indexHtml, /src="\/session-boundaries\.js"/);
  assert.ok(indexHtml.indexOf('src="/settings.js"') < indexHtml.indexOf('src="/session-boundaries.js"'));
  assert.match(read('../src/server.mjs'), /'\/session-boundaries\.js':/);
  assert.match(settings, /refreshSessionBoundaryPanels\(\)/);
  const docks = read('../public/workspace-docks.js');
  assert.match(docks, /Object\.assign\(state, data\);\s+if \(typeof refreshSessionBoundaryPanels === 'function'\) refreshSessionBoundaryPanels\(/);
  assert.match(docks, /if \(resp\.status !== 304\)[\s\S]+?else if \(id === selectedId && version === selectionVersion && selectedData\?\.task\?\.id === id\) \{\s+if \(typeof refreshSessionBoundaryPanels === 'function'\) refreshSessionBoundaryPanels\(selectedData\.task\)/);
});
