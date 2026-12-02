// Validates server-owned session scope records. This is not a filesystem sandbox.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import schema from '../schemas/session-workspace-scope.v1.json' with { type: 'json' };

const { properties, required } = schema;
const live = schema.$defs.liveRoot;
const systemRoots = [
  '/etc', '/private/etc', '/System', '/Library', '/usr', '/bin', '/sbin',
  '/dev', '/proc', '/sys', '/boot', '/var/db', '/private/var/db', '/var/root',
  '/private/var/root', '/var/log', '/private/var/log',
];
const forbiddenComponents = /^(?:\.git|\.g0dc0d3|\.ssh|\.gnupg|\.config|\.local|\.aws|\.kube|node_modules)$/i;
const fault = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => fault('INVALID_WORKSPACE_SCOPE', 'Invalid session workspace scope.');
const reselect = () => fault('WORKSPACE_SCOPE_CHANGED', 'The workspace directory is no longer valid. Select it again.');

function shape(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function canonicalSyntax(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= live.properties.path.maxLength &&
    path.isAbsolute(value) && !value.includes('\0') && path.resolve(value) === value;
}

// Treat case-only variations as overlapping, including on case-insensitive filesystems.
function overlaps(left, right) {
  const a = left.toLowerCase(), b = right.toLowerCase();
  const prefix = root => root.endsWith(path.sep) ? root : root + path.sep;
  return a === b || a.startsWith(prefix(b)) || b.startsWith(prefix(a));
}

function validateRoot(root) {
  if (!shape(root, live.required) || root.kind !== live.properties.kind.const ||
      !canonicalSyntax(root.path) || !live.properties.access.enum.includes(root.access)) throw invalid();
  const identity = live.properties.identity;
  if (!shape(root.identity, identity.required) || identity.required.some(key =>
    typeof root.identity[key] !== 'string' || !new RegExp(identity.properties[key].pattern).test(root.identity[key]))) throw invalid();
  return { kind: 'live', path: root.path, access: root.access, identity: { ...root.identity } };
}

/** Decode trusted persisted state; an absent legacy record continues to mean copy. */
export function decodeWorkspaceScope(record, managedRoot) {
  if (record === undefined) return { version: 1, primary: { kind: 'copy' }, extras: [] };
  if (!shape(record, required) || record.version !== properties.version.const ||
      !Array.isArray(record.extras) || record.extras.length > properties.extras.maxItems) throw invalid();
  const primary = shape(record.primary, ['kind']) && record.primary.kind === 'copy'
    ? { kind: 'copy' } : validateRoot(record.primary);
  const extras = Array.from(record.extras, validateRoot);
  const roots = [primary.kind === 'copy' ? managedRoot : primary.path, ...extras.map(root => root.path)];
  if ((primary.kind === 'live' || extras.length) && (!canonicalSyntax(roots[0]) ||
      roots.some((root, i) => roots.slice(0, i).some(other => overlaps(root, other))))) throw invalid();
  return { version: 1, primary, extras };
}

function checkRoot(candidate, protectedRoots) {
  const home = path.resolve(homedir());
  const fold = candidate.toLowerCase(), homeFold = home.toLowerCase();
  if (!canonicalSyntax(candidate) || candidate === path.parse(candidate).root ||
      fold === homeFold || homeFold.startsWith(fold + path.sep) ||
      ['/var', '/private/var'].includes(fold) ||
      candidate.split(path.sep).some(part => forbiddenComponents.test(part)) ||
      [...systemRoots, ...protectedRoots].some(root => overlaps(candidate, root))) {
    throw fault('WORKSPACE_SCOPE_PROTECTED', 'Select a project directory that does not include protected paths.');
  }
}

function identityOf(stat) {
  return { device: String(stat.dev), inode: String(stat.ino), birthtimeNs: String(stat.birthtimeNs) };
}

function sameIdentity(a, b) {
  return live.properties.identity.required.every(key => a[key] === b[key]);
}

/** Build a new snapshot from an owner-confirmed record and a current server-owned catalog entry. */
export async function applyExtraWorkspaceGrant(record, confirmed, savedChoice, options = {}) {
  const { managedRoot } = options;
  const scope = decodeWorkspaceScope(record, managedRoot);
  const grant = validateRoot(confirmed);
  const ceiling = validateRoot(savedChoice);
  if (grant.path !== ceiling.path || !sameIdentity(grant.identity, ceiling.identity) ||
      (grant.access === 'read-write' && ceiling.access !== 'read-write')) {
    throw fault('WORKSPACE_GRANT_NOT_ALLOWED', 'The confirmed directory exceeds the current saved choice. Choose it again.');
  }
  const next = decodeWorkspaceScope({ ...scope, extras: [...scope.extras, grant] }, managedRoot);
  await revalidateWorkspaceScope(next, options);
  return next;
}

/** Remove a grant from state even if the directory disappeared. Callers must drain active holders. */
export function revokeExtraWorkspaceGrant(record, grantedPath, { managedRoot } = {}) {
  if (!canonicalSyntax(grantedPath)) throw invalid();
  const scope = decodeWorkspaceScope(record, managedRoot);
  const extras = scope.extras.filter(root => root.path !== grantedPath);
  if (extras.length === scope.extras.length) throw fault('WORKSPACE_GRANT_NOT_FOUND', 'This session has no grant for that directory.');
  return { ...scope, extras };
}

/** Resolve an owner-selected folder, not a path taken from an agent tool call. */
export async function inspectWorkspaceRoot(selectedPath, { protectedRoots } = {}) {
  if (!canonicalSyntax(selectedPath) || !Array.isArray(protectedRoots) ||
      protectedRoots.length === 0 || Array.from(protectedRoots).some(root => !canonicalSyntax(root))) throw invalid();
  checkRoot(selectedPath, protectedRoots);
  try {
    const before = await fs.lstat(selectedPath, { bigint: true });
    const resolved = await fs.realpath(selectedPath);
    const after = await fs.lstat(selectedPath, { bigint: true });
    const identity = identityOf(after);
    const previous = identityOf(before);
    if (resolved !== selectedPath || !before.isDirectory() || !after.isDirectory() || after.ino === 0n ||
        Object.keys(identity).some(key => identity[key] !== previous[key])) throw reselect();
    return { path: resolved, identity };
  } catch {
    throw reselect();
  }
}

/** Validate every live root before projecting scope. Callers still need race-safe enforcement at use. */
export async function revalidateWorkspaceScope(record, { managedRoot, protectedRoots } = {}) {
  const scope = decodeWorkspaceScope(record, managedRoot);
  if (scope.primary.kind === 'copy' && !canonicalSyntax(managedRoot)) throw invalid();
  const roots = scope.primary.kind === 'live' ? [scope.primary, ...scope.extras] : scope.extras;
  const effective = await Promise.all(roots.map(async root => {
    const current = await inspectWorkspaceRoot(root.path, { protectedRoots });
    if (!sameIdentity(current.identity, root.identity)) throw reselect();
    return { path: current.path, access: root.access };
  }));
  return { primary: scope.primary.kind === 'live' ? effective[0] : { path: managedRoot, access: 'read-write' },
    extras: scope.primary.kind === 'live' ? effective.slice(1) : effective };
}

/** Process-local owner confirmation challenge; callers must authenticate the owner separately. */
export function createWorkspaceRootConfirmations() {
  const pending = new Map();
  const ttlMs = 5 * 60 * 1000;
  const unavailable = () => fault('WORKSPACE_CONFIRMATION_REQUIRED', 'Preview the selected folder and confirm its access again.');
  return {
    async preview({ sessionId, slot, selectedPath, access = 'read-only', protectedRoots }) {
      if (typeof sessionId !== 'string' || !sessionId || !['primary', 'extra'].includes(slot) ||
          !live.properties.access.enum.includes(access)) throw invalid();
      const root = await inspectWorkspaceRoot(selectedPath, { protectedRoots });
      const now = Date.now();
      for (const [id, item] of pending) if (item.expiresAt <= now) pending.delete(id);
      if (pending.size >= 128) throw fault('WORKSPACE_CONFIRMATIONS_BUSY', 'Too many pending folder previews. Try again after they expire.');
      const confirmationId = randomUUID();
      pending.set(confirmationId, { sessionId, slot, access, root, expiresAt: now + ttlMs });
      return { confirmationId, path: root.path, access };
    },
    async confirm({ sessionId, slot, confirmationId, protectedRoots }) {
      const item = pending.get(confirmationId);
      if (!item || item.sessionId !== sessionId || item.slot !== slot) throw unavailable();
      // Consume before the first await so concurrent submissions cannot both grant access.
      pending.delete(confirmationId);
      if (item.expiresAt <= Date.now()) throw unavailable();
      const root = await inspectWorkspaceRoot(item.root.path, { protectedRoots });
      if (!sameIdentity(root.identity, item.root.identity)) throw reselect();
      return { kind: 'live', ...root, access: item.access };
    },
  };
}
