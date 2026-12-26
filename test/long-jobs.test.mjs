import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createScriptedProviders } from '../bench/scripted.mjs';
import { distillSemanticSummary, extractDeterministicHighlights } from '../src/compaction.mjs';
import { buildContext } from '../src/context-builder.mjs';
import { familiarArguments } from '../src/familiar-tools.mjs';
import { Runtime } from '../src/runtime.mjs';
import { decodeAnyText, encodeText } from '../src/text-encoding.mjs';
import { TOOLS } from '../src/tool-schema.mjs';
import { createImportedTask } from '../src/workspaces.mjs';

const step = (i, text) => [
  { id: 2 * i + 1, seq: 2 * i + 1, type: 'model.response', data: { providerId: 'p', response: { type: 'tool', text, calls: [{ id: `c${i}`, name: 'repo.read', args: { path: `f${i}.js` } }] } } },
  { id: 2 * i + 2, seq: 2 * i + 2, type: 'tool.completed', data: { operationId: `t:c${i}`, name: 'repo.read', result: { ok: true, path: `f${i}.js`, content: `result ${i};` } } },
];
const steps = n => Array.from({ length: n }, (_, i) => step(i)).flat();
const contextFor = (history, nativeToolReplay = true) => JSON.stringify(buildContext({
  task: { id: 't', objective: 'Read everything', constraints: [], checks: [], calls: 100, recoveries: 0, contractVersion: 1, providerId: 'p', workspaceKind: 'project', policy: {} },
  provider: { id: 'p', protocol: 'openai-chat', capabilities: { nativeToolReplay } }, history, totalHistoryCount: history.length, files: [] }));

async function project(t, files) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'g0d-long-'))), source = path.join(root, 'project');
  await fs.mkdir(source);
  for (const [name, data] of Object.entries(files)) await fs.writeFile(path.join(source, name), data);
  const runtime = new Runtime({ dataDir: path.join(root, 'data'), providers: createScriptedProviders() });
  t.after(async () => { await runtime.close(); await fs.rm(root, { recursive: true, force: true }); });
  const task = await createImportedTask(runtime, path.join(root, 'data'), { sourcePath: source, objective: 'Edit', providerIds: ['scripted-primary'], allowScripted: true });
  const status = value => runtime.store.updateTask(task.id, current => { current.status = value; return current; });
  status('running');
  let n = 0;
  const run = (name, args) => runtime.broker.execute(task.id, { id: `k${n++}`, name, args }, { epoch: task.epoch });
  return { runtime, task, source, run, status, at: name => path.join(task.workspace, name) };
}

test('a long job keeps its first results until they are summarized', () => {
  assert.match(contextFor(steps(100)), /result 0;/);
  assert.doesNotMatch(contextFor(steps(100), false), /result 0;/, 'the portable format keeps its fixed window');
});

test('history from before a model switch is not pulled back in', () => {
  const history = steps(100);
  history[40] = { id: 41, seq: 41, type: 'model.switched', data: {} };
  const text = contextFor(history);
  assert.doesNotMatch(text, /result 5;/);
  assert.match(text, /result 30;/);
});

test('working history covers everything since the last summary', async t => {
  const { runtime, task } = await project(t, { 'a.txt': 'a\n' });
  for (let i = 0; i < 300; i++) runtime.store.appendEvent(task.id, 'note', { i });
  const all = runtime._workingHistory(runtime.getTask(task.id)).filter(event => event.type === 'note');
  assert.deepEqual([all.length, all[0].data.i, all.at(-1).data.i], [300, 0, 299]);
  runtime.store.updateTask(task.id, current => { current.workingSummary = { compactedBeforeSeq: all[100].seq }; return current; });
  const rest = runtime._workingHistory(runtime.getTask(task.id)).filter(event => event.type === 'note');
  assert.equal(rest[0].data.i, 101);
});

test('a summary is written from what the model said and what its commands printed', async () => {
  const note = 'The rounding bug is in invoice.js line 40.';
  const foldedEvents = [...step(0, note),
    { id: 3, seq: 3, type: 'tool.completed', data: { name: 'process.run', args: { command: 'npm test' }, result: { ok: true, exitCode: 0, stdout: '12 passed, 3 skipped', stderr: '' } } }];
  let sent = '';
  await distillSemanticSummary({ provider: { id: 'local', kind: 'openai-compatible', draft: async messages => { sent = JSON.stringify(messages); return { text: '{}' }; } }, task: { objective: 'x' }, foldedEvents });
  assert.match(sent, /invoice\.js line 40/);
  assert.match(sent, /12 passed, 3 skipped/);
  const first = extractDeterministicHighlights({}, foldedEvents);
  assert.deepEqual(first.workingNotes, [note], 'kept even when no model writes the summary');
  assert.deepEqual(extractDeterministicHighlights({}, step(1, 'A second note about something else.'), first).workingNotes.length, 2);
});

test('notes about a call are ignored, but an unknown instruction is still refused', () => {
  const schema = TOOLS.find(tool => tool.name === 'process.run').parameters;
  const out = familiarArguments({ command: 'npm test', description: 'Run the tests' }, schema);
  assert.deepEqual(out, { command: 'npm test' });
  assert.equal(familiarArguments({ command: 'x', dry_run: true }, schema).dry_run, true);
});

test('old text encodings survive a round trip and binary files are not mistaken for text', () => {
  const every = Buffer.from(Array.from({ length: 224 }, (_, i) => i + 32).filter(byte => byte !== 127));
  const decoded = decodeAnyText(every);
  assert.equal(decoded.encoding, 'windows-1252');
  assert.deepEqual(encodeText(decoded.text, decoded.encoding), every);
  assert.equal(encodeText('→', 'windows-1252'), null);
  assert.equal(decodeAnyText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1])), null);
  assert.equal(decodeAnyText(Buffer.from([0xff, 0xd8, 0xff, 0x01])), null);
  assert.equal(decodeAnyText(Buffer.from('é')).encoding, 'utf-8');
});

test('a file in an old encoding is imported, read, edited and written back in that encoding', async t => {
  const original = Buffer.from('Caf\xe9;12\r\nTh\xe9;3\r\n', 'latin1');
  const { runtime, task, source, run, status, at } = await project(t, { 'stock.csv': original, 'a.txt': 'a\n' });
  assert.deepEqual(await fs.readFile(at('stock.csv')), original);
  const read = await run('repo.read', { path: 'stock.csv' });
  assert.match(read.content || JSON.stringify(read), /Café;12/);
  assert.equal(read.encoding, 'windows-1252');
  assert.equal((await run('repo.search', { query: 'Café' })).matches[0]?.path, 'stock.csv');
  assert.equal((await run('repo.search', { query: 'Th.;3', regex: true })).matches[0]?.line, 2);
  status('paused');
  assert.deepEqual((await runtime.sourceChanges.preview(task.id)).files, [], 'an untouched file is not a change');
  status('running');
  const edit = await run('repo.patch', { path: 'stock.csv', oldText: 'Thé;3', newText: 'Thé;4' });
  assert.equal(edit.ok, true, JSON.stringify(edit));
  const expected = Buffer.from('Caf\xe9;12\r\nTh\xe9;4\r\n', 'latin1');
  assert.deepEqual(await fs.readFile(at('stock.csv')), expected);
  const refused = await run('repo.patch', { path: 'stock.csv', oldText: 'Thé;4', newText: 'Thé → 4' });
  assert.match(refused.error.message, /windows-1252/);
  assert.deepEqual(await fs.readFile(at('stock.csv')), expected);
  status('paused');
  const [row] = (await runtime.sourceChanges.preview(task.id)).files;
  assert.equal(row.path, 'stock.csv');
  assert.deepEqual([row.conflict, row.before.split('\r\n')[1], row.after.split('\r\n')[1]], [undefined, 'Thé;3', 'Thé;4']);
  const plan = await runtime.sourceChanges.preview(task.id), applied = await runtime.sourceChanges.apply(task.id, plan.id);
  assert.equal(applied.status, 'applied', applied.error);
  assert.deepEqual(await fs.readFile(path.join(source, 'stock.csv')), expected);
  assert.deepEqual((await runtime.sourceChanges.preview(task.id)).files, []);
  assert.equal((await runtime.sourceChanges.undo(task.id, plan.id)).status, 'undone');
  assert.deepEqual(await fs.readFile(path.join(source, 'stock.csv')), original);
});

test('files over 1 MiB can be edited, moved and deleted', async t => {
  const { run, at } = await project(t, { 'a.txt': 'a\n' });
  await fs.writeFile(at('big.txt'), `start\n${'x'.repeat(99)}\n`.repeat(20_000) + 'needle\n');
  const edit = await run('repo.patch', { path: 'big.txt', oldText: 'needle', newText: 'thread' });
  assert.equal(edit.ok, true, JSON.stringify(edit));
  assert.match((await fs.readFile(at('big.txt'), 'utf8')).slice(-10), /thread/);
  const moved = await run('repo.move', { from: 'big.txt', to: 'moved.txt' });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const deleted = await run('repo.delete', { path: 'moved.txt' });
  assert.equal(deleted.ok, true, JSON.stringify(deleted));
  await assert.rejects(fs.stat(at('moved.txt')));
});
