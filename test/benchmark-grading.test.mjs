import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { missingDeliverables, scoreGrade } from '../bench/grade.mjs';
import { createApp } from '../src/server.mjs';

const rubric = ['Correct result', 'Clear explanation'];
const row = (score, index = 0) => ({ criterion: rubric[index], score });

test('autograding rejects missing, duplicate, unknown, malformed and out-of-range scores', () => {
  for (const scores of [[], null, [null, null], [row(5)], [row(4), row(5)], [row(4), row(5, 2)],
    ...[0, 6, 99, 1.5, '4', null].map(n => [row(4), row(n, 1)])]) {
    const grade = scoreGrade(JSON.stringify({ scores, passed: true, overallScore: 99 }), rubric, true);
    assert.equal(grade.passed, null);
    assert.equal(grade.overallScore, null);
  }
  assert.equal(scoreGrade('garbage', rubric, true).passed, null);
  assert.equal(scoreGrade('{"scores":[]}', [], true).passed, null);
});

test('runner recomputes the mean, gates mandatory checks and matches exact workspace paths', () => {
  const raw = JSON.stringify({ scores: [row(3, 1), row(5)], passed: false, overallScore: 99 });
  assert.equal(scoreGrade(raw, rubric, true).overallScore, 4);
  assert.equal(scoreGrade(raw, rubric, true).passed, true);
  assert.equal(scoreGrade(raw, rubric, false).passed, false);
  assert.equal(scoreGrade(JSON.stringify({ scores: [row(3), row(4, 1)], passed: true }), rubric, true).passed, false);
  assert.deepEqual(missingDeliverables(['notes/README.md', 'readme.md'], ['README.md', './notes/README.md']), ['README.md']);
});

test('benchmark CLI sends the task to a separate judge and records verification independently', async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'g0d-grade-'));
  let app;
  t.after(async () => {
    // Windows keeps SQLite files locked until the runtime closes.
    try { await app?.close(); }
    finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
  const prompt = 'Explain the contents of WORKSPACE.md in one sentence.';
  const objectives = [];
  const provider = (id, respond) => ({
    id, label: id, kind: 'http', available: true, directChat: true,
    async turn(context) { return { type: 'message', text: respond(context.task.objective), finish: 'done' }; },
  });
  const candidate = provider('candidate', () => 'It is the benchmark workspace.');
  const judge = provider('judge', objective => {
    objectives.push(objective);
    return JSON.stringify({ scores: [row(5), row(5, 1)], overallScore: 99, passed: true });
  });
  const providers = new Map([candidate, judge].map(p => [p.id, p]));
  app = await createApp({ dataDir: path.join(dir, 'runtime'), providers, auth: false, startScheduler: false });
  const url = await app.listen(0);
  const suite = path.join(dir, 'suite.json');
  const base = { prompt, rubric, requiredDeliverables: ['WORKSPACE.md'] };
  await fs.writeFile(suite, JSON.stringify([{ ...base, id: 'ok' }, { ...base, id: 'fail', verificationCommands: ['exit 1'] }]));
  const run = async (...args) => {
    const output = await fs.mkdtemp(path.join(dir, 'results-'));
    await promisify(execFile)(process.execPath, [
      '--import', './test/helpers/isolated-home.mjs', 'bench/godmode-benchmark.mjs',
      '--url', url, '--suite', suite, '--out-dir', output, '--providers', 'candidate', ...args,
    ], { timeout: 60000 });
    const [report] = await fs.readdir(output);
    return JSON.parse(await fs.readFile(path.join(output, report, 'summary.json'), 'utf8')).results;
  };
  await assert.rejects(run('--grader', 'candidate'), /outside --providers/);
  const [checksOnly] = await run('--limit', '1');
  assert.equal(checksOnly.grade.passed, null);
  assert.equal(checksOnly.grade.skipped, true);
  assert.equal(objectives.length, 0);
  const results = await run('--grader', 'judge');
  assert.equal(objectives.length, 2);
  assert.ok(objectives.every(text => text.includes(prompt)));
  assert.deepEqual(results.map(r => r.grade.passed), [true, false]);
  assert.deepEqual(results.map(r => r.requirementsMet), [true, false]);
  assert.ok(results.every(r => r.graderProvider === 'judge' && r.gradingMs >= 0 && r.grade.overallScore === 5));
});
