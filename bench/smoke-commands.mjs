#!/usr/bin/env node
/**
 * Type every slash command into the real app and look at what happens.
 * The list is read from the source, so a new command is covered on arrival.
 *
 *   npm run smoke:commands
 *   npm run smoke:commands -- /plan /fork
 */
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { createImportedTask } from '../src/workspaces.mjs';
import { BrowserPool } from '../src/browser-env.mjs';

const source = await fs.readFile(new URL('../public/app-tasks.js', import.meta.url), 'utf8');
const every = [...new Set([...source.matchAll(/cmd === '(\/[a-z-]+)'/g)].map(match => match[1]))].sort();
const picked = process.argv.slice(2).filter(arg => arg.startsWith('/'));
const commands = picked.length ? picked : every;
assert.ok(commands.length && every.length > 50, 'the command list could not be read');

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'g0d-commands-')));
const project = path.join(root, 'project');
await fs.mkdir(project);
await fs.writeFile(path.join(project, 'a.js'), 'let a = 1;\n');
let calls = 0;
const model = {
  id: 'mock:commands', label: 'Commands smoke model', kind: 'http', available: true,
  capabilities: { tools: true, nativeTools: true, portableContext: true },
  async turn(context) {
    const wrote = (context.history || []).some(event => event.type === 'tool.completed');
    return wrote ? { type: 'message', text: 'All good.', finish: 'done' }
      : { type: 'tool', calls: [{ id: `c${++calls}`, name: 'repo.write', args: { path: 'new.txt', content: 'hello\n' } }] };
  },
  async draft() { return { type: 'message', text: 'ok' }; },
};
const app = await createApp({ dataDir: path.join(root, 'data'), auth: false, providers: new Map([[model.id, model]]), cliDiscovery: { probes: [] }, startScheduler: false });
const url = await app.listen(0), pool = new BrowserPool(), tab = 'commands';
const read = async expression => { const { result } = await pool.evaluate(tab, { expression }); try { return JSON.parse(result); } catch { return result; } };
const pause = ms => new Promise(done => setTimeout(done, ms));
const newProjectTask = async () => {
  const { id } = await createImportedTask(app.runtime, path.join(root, 'data'), { objective: 'Write a file', sourcePath: project, workspaceMode: 'copy', providerIds: [model.id], permissionRules: [{ tool: '*', pattern: '*', action: 'allow' }] });
  await app.runtime.run(id);
  return id;
};

/** Load the app, open a task if given, and record anything that goes wrong on the page. */
async function open(id) {
  await read('window.leaving = true; location.reload(); 1').catch(() => {});
  for (let i = 0; i < 60; i++) { await pause(100); if (await read("!window.leaving && document.readyState === 'complete' && typeof selectTask === 'function' && document.querySelector('#connection.online') && !!document.querySelector('#composer-input')?.checkVisibility()").catch(() => false)) break; }
  await read(`(async () => {
    window.problems = [];
    addEventListener('error', event => problems.push(event.message));
    addEventListener('unhandledrejection', event => problems.push(String(event.reason?.message || event.reason)));
    addEventListener('securitypolicyviolation', event => problems.push('CSP ' + event.violatedDirective));
    const send = fetch;
    window.fetch = async (...args) => { const res = await send(...args); if (res.status >= 400) problems.push(res.status + ' ' + (args[0]?.url || args[0])); return res; };
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    ${id ? `await selectTask(${JSON.stringify(id)});` : 'newConversation();'}
    return 1;
  })()`);
  await pause(150);
}
const type = text => read(`(async () => {
  const input = document.querySelector('#composer-input');
  const look = () => JSON.stringify([document.body.innerText, [...document.querySelectorAll('dialog[open], .popover:not(.hidden)')].map(x => x.id), selectedId]);
  const before = look();
  input.focus(); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input', { bubbles: true }));
  input.closest('form').requestSubmit();
  for (let i = 0; i < 16; i++) { await new Promise(done => setTimeout(done, 50)); }
  return { left: input.value, changed: look() !== before, problems, toast: document.querySelector('#toast')?.textContent || '' };
})()`);

const failures = [];
const check = async (name, fn) => {
  try { await fn(); console.log(`PASS  ${name}`); }
  catch (error) { failures.push(name); console.log(`FAIL  ${name}\n      ${error.message.split('\n')[0]}`); }
};
// /export needs the clipboard, which a hidden browser window does not have.
const words = 'keep PELICAN please';
try {
  await pool.open(tab, { url, viewport: { width: 1280, height: 900 }, waitMs: 600 }, { privacy: { localOnly: false } });
  for (const command of commands) {
    await check(`${command} with no chat open`, async () => {
      await open(null);
      const seen = await type(command);
      assert.deepEqual(seen.problems, []);
      assert.ok(seen.changed || seen.toast || ['/new', '/clear'].includes(command), 'nothing happened on screen');
    });
    await check(`${command} in a project`, async () => {
      await open(await newProjectTask());
      const seen = await type(command);
      assert.deepEqual(seen.problems, []);
      assert.ok(seen.changed || seen.toast, 'nothing happened on screen');
    });
  }
  const textless = [...source.match(/TEXTLESS_COMMANDS = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/'(\/[a-z-]+)'/g)].map(match => match[1]);
  for (const command of textless.filter(command => commands.includes(command))) await check(`${command} keeps text typed after it`, async () => {
    const id = await newProjectTask();
    await open(id);
    const { left } = await type(`${command} ${words}`);
    // /godmode leaves the chat, so the text waits there as its draft.
    if (left !== words) assert.equal(await read(`composerDrafts.get(${JSON.stringify(id)})`), words);
  });
  for (const command of ['/plan', '/build'].filter(command => commands.includes(command))) await check(`${command} <message> sends the message`, async () => {
    const id = await newProjectTask();
    await open(id);
    const text = `${words}\n  - second line`;
    assert.equal((await type(`${command} ${text}`)).left, '');
    for (let i = 0; i < 40 && !app.runtime.getTask(id).followups?.length; i++) await pause(50);
    assert.equal(app.runtime.getTask(id).followups?.at(-1)?.message, text);
    assert.equal(Boolean(app.runtime.getTask(id).planMode), command === '/plan');
  });
} finally {
  await pool.closeAll?.();
  await app.close();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}
console.log(`\n${commands.length} commands, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
