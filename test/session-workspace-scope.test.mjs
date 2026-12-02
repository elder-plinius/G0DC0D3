import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  applyExtraWorkspaceGrant, createWorkspaceRootConfirmations, decodeWorkspaceScope,
  inspectWorkspaceRoot, revalidateWorkspaceScope, revokeExtraWorkspaceGrant,
} from '../src/session-workspace-scope.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(tmpdir()), 'g0d-scope-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dirs = Object.fromEntries(['primary', 'docs', 'private'].map(name => [name, path.join(root, name)]));
  await Promise.all(Object.values(dirs).map(dir => fs.mkdir(dir)));
  const protectedRoots = [dirs.private];
  const grant = async (dir, access = 'read-only') => ({ kind: 'live', ...await inspectWorkspaceRoot(dir, { protectedRoots }), access });
  return { root, ...dirs, protectedRoots, grant };
}

const copy = { kind: 'copy' };
const scope = (primary, extras = []) => ({ version: 1, primary, extras });

test('legacy records stay copy, malformed records never fall back', () => {
  assert.deepEqual(decodeWorkspaceScope(undefined), scope(copy));
  for (const value of [null, {}, { ...scope(copy), version: 2 }, scope(copy, [null]),
    scope({ ...copy, access: 'read-write' }), scope(copy, new Array(1))]) {
    assert.throws(() => decodeWorkspaceScope(value), { code: 'INVALID_WORKSPACE_SCOPE' });
  }
});

test('a persisted snapshot round trips and does not inherit action or network fields', async t => {
  const { primary, docs, private: protectedDir, grant } = await fixture(t);
  const record = scope(await grant(primary), [await grant(docs, 'read-write')]);
  const restored = JSON.parse(JSON.stringify(record));
  assert.deepEqual(await revalidateWorkspaceScope(restored, { protectedRoots: [protectedDir] }), {
    primary: { path: primary, access: 'read-only' }, extras: [{ path: docs, access: 'read-write' }],
  });
  for (const field of ['network', 'permissionPreset']) {
    assert.throws(() => decodeWorkspaceScope({ ...restored, [field]: true }), { code: 'INVALID_WORKSPACE_SCOPE' });
  }
});

test('overlapping roots are rejected for managed and live primaries', async t => {
  const { primary, grant } = await fixture(t);
  const nested = path.join(primary, 'nested');
  await fs.mkdir(nested);
  const extra = await grant(nested);
  assert.throws(() => decodeWorkspaceScope(scope(copy, [extra]), primary), { code: 'INVALID_WORKSPACE_SCOPE' });
  const live = await grant(primary);
  assert.throws(() => decodeWorkspaceScope(scope(live, [extra])), { code: 'INVALID_WORKSPACE_SCOPE' });
  assert.throws(() => decodeWorkspaceScope(scope(live, [live])), { code: 'INVALID_WORKSPACE_SCOPE' });
});

test('protected roots, their ancestors, and symbolic links are not selectable', async t => {
  const { root, private: protectedDir, primary, docs, grant } = await fixture(t);
  await fs.mkdir(path.join(protectedDir, 'nested'));
  for (const dir of [root, protectedDir, path.join(protectedDir, 'nested'), path.join(primary, '.git')]) {
    await assert.rejects(grant(dir), { code: 'WORKSPACE_SCOPE_PROTECTED' });
  }
  const linked = path.join(primary, 'link');
  await fs.symlink(docs, linked, 'dir');
  await assert.rejects(grant(linked), { code: 'WORKSPACE_SCOPE_CHANGED' });
  await assert.rejects(inspectWorkspaceRoot(primary), { code: 'INVALID_WORKSPACE_SCOPE' });
});

test('removed and replaced folders fail closed instead of accepting the path again', async t => {
  const { root, primary, docs, protectedRoots, grant } = await fixture(t);
  const record = scope(await grant(primary), [await grant(docs)]);
  const verify = () => revalidateWorkspaceScope(record, { protectedRoots });
  await fs.rename(docs, path.join(root, 'docs-original'));
  await assert.rejects(verify(), { code: 'WORKSPACE_SCOPE_CHANGED' });
  await fs.mkdir(docs);
  await assert.rejects(verify(), { code: 'WORKSPACE_SCOPE_CHANGED' });
});

test('owner preview binds access, session and slot and can only be confirmed once', async t => {
  const { primary, protectedRoots } = await fixture(t);
  const confirmations = createWorkspaceRootConfirmations();
  const sessionId = 'task-a';
  const slot = 'primary';
  const preview = await confirmations.preview({ sessionId, slot, selectedPath: primary, access: 'read-write', protectedRoots });
  assert.equal(preview.path, primary);
  assert.equal(preview.access, 'read-write');
  const approval = { sessionId, slot, confirmationId: preview.confirmationId, protectedRoots };
  await assert.rejects(confirmations.confirm({ ...approval, sessionId: 'task-b' }), { code: 'WORKSPACE_CONFIRMATION_REQUIRED' });
  await assert.rejects(confirmations.confirm({ ...approval, slot: 'extra' }), { code: 'WORKSPACE_CONFIRMATION_REQUIRED' });
  const [first, second] = await Promise.allSettled([confirmations.confirm(approval), confirmations.confirm(approval)]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(first.value.access, 'read-write');
  assert.equal(second.status, 'rejected');
  assert.equal(second.reason.code, 'WORKSPACE_CONFIRMATION_REQUIRED');
});

test('extra directory preview defaults to read-only and cannot approve a replacement', async t => {
  const { root, docs, protectedRoots } = await fixture(t);
  const confirmations = createWorkspaceRootConfirmations();
  const sessionId = 'task-a';
  const slot = 'extra';
  const preview = await confirmations.preview({ sessionId, slot, selectedPath: docs, protectedRoots });
  assert.equal(preview.access, 'read-only');
  await fs.rename(docs, path.join(root, 'docs-original'));
  await fs.mkdir(docs);
  await assert.rejects(confirmations.confirm({ sessionId, slot, confirmationId: preview.confirmationId, protectedRoots }), {
    code: 'WORKSPACE_SCOPE_CHANGED',
  });
});

test('a saved choice is a ceiling, not a session grant; removal works after the directory disappears', async t => {
  const { root, primary, docs, protectedRoots, grant } = await fixture(t);
  const options = { managedRoot: primary, protectedRoots };
  const before = scope(copy);
  const saved = await grant(docs);
  const write = await grant(docs, 'read-write');
  await assert.rejects(applyExtraWorkspaceGrant(before, write, saved, options), { code: 'WORKSPACE_GRANT_NOT_ALLOWED' });
  assert.deepEqual((await revalidateWorkspaceScope(before, options)).extras, []);
  const after = await applyExtraWorkspaceGrant(before, saved, write, options);
  assert.deepEqual((await revalidateWorkspaceScope(after, options)).extras, [{ path: docs, access: 'read-only' }]);
  assert.deepEqual(before.extras, []);
  await fs.rename(docs, path.join(root, 'docs-original'));
  assert.deepEqual(revokeExtraWorkspaceGrant(after, docs, options), before);
  assert.throws(() => revokeExtraWorkspaceGrant(before, docs, options), { code: 'WORKSPACE_GRANT_NOT_FOUND' });
});

test('a confirmation for a replacement directory cannot be applied using the old saved choice', async t => {
  const { root, primary, docs, protectedRoots, grant } = await fixture(t);
  const before = scope(copy);
  const saved = await grant(docs);
  await fs.rename(docs, path.join(root, 'docs-original'));
  await fs.mkdir(docs);
  const replacement = await grant(docs);
  await assert.rejects(applyExtraWorkspaceGrant(before, replacement, saved, { managedRoot: primary, protectedRoots }), {
    code: 'WORKSPACE_GRANT_NOT_ALLOWED',
  });
});
