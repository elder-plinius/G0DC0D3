import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');
const { sessionBoundaryLabels, renderSessionBoundaries } = runInNewContext(
  `${read('../public/session-boundaries.js')}\n({ sessionBoundaryLabels, renderSessionBoundaries })`,
  { PERMISSION_PRESET_LABELS: { safe: 'Ask Shell & Deletes' }, detectPermissionPreset: () => 'safe' },
);

test('boundary display distinguishes granted command networking from execution and airgap blocks', () => {
  const task = { workspace: '/project', execution: { enabled: true, network: true } };
  const opts = { actionLabel: 'Ask Shell & Deletes', inherited: true, localOnly: false };
  const labels = sessionBoundaryLabels(task, opts);
  assert.equal(labels.workspace, '/project');
  assert.equal(labels.approvals, 'Ask Shell & Deletes (inherited default)');
  assert.equal(labels.network, 'Granted for commands');
  assert.match(sessionBoundaryLabels(task, { ...opts, localOnly: true }).network, /blocked by Local-Only/);
  assert.match(sessionBoundaryLabels(task, { ...opts, localOnly: undefined }).network, /status unavailable/);
  assert.match(sessionBoundaryLabels({ ...task, execution: { ...task.execution, enabled: false } }, opts).network, /execution is disabled/);
  assert.equal(sessionBoundaryLabels({ ...task, execution: { enabled: true } }, opts).network, 'Not granted for commands');
  const override = sessionBoundaryLabels(task, { ...opts, inherited: false, actionLabel: 'Ask Every Action' });
  assert.equal(override.approvals, 'Ask Every Action (session override)');
  assert.equal(override.workspace, labels.workspace);
  assert.equal(override.network, labels.network);
});

test('boundary panels present task metadata as text and are wired on both surfaces', () => {
  const entries = {};
  const container = { querySelector(selector) { return entries[selector] ??= {}; } };
  renderSessionBoundaries(container, { workspace: '/project/<demo>', permissionRules: [] }, false, undefined);
  assert.equal(entries['[data-session-boundary="workspace"]'].textContent, '/project/<demo>');
  assert.match(entries['[data-session-boundary="approvals"]'].textContent, /session override/);
  assert.match(read('../public/index.html'), /src="\/session-boundaries\.js"/);
  assert.match(read('../src/server.mjs'), /'\/session-boundaries\.js':/);
  assert.match(read('../public/settings.js'), /refreshSessionBoundaryPanels\(\)/);
  assert.match(read('../public/session-boundaries.js'), /renderSessionBoundaries\(\$\('#settings-session-boundaries'\)/);
  assert.match(read('../public/workspace-docks.js'), /renderSessionBoundaries\(\$\('#inspector-session-boundaries'\)/);
});
