// Read-only projection of the upstream session boundary and the latest global defaults.
function sessionBoundaryLabels(task, { actionLabel, inherited, localOnly } = {}) {
  if (!task) return { workspace: 'No session selected', approvals: actionLabel || 'Unavailable', network: 'No session selected' };
  const boundary = task.boundary;
  const scope = boundary?.workspaceScope;
  const mode = scope?.mode || task.workspaceMode || (task.workspaceKind === 'conversation' ? 'conversation' : 'copy');
  const modes = { copy: 'Isolated copy', live_ro: 'Live folder (read-only)', live_rw: 'Live folder (editable)', conversation: 'Isolated chat' };
  const root = scope?.path || task.workspace || 'Path unavailable';
  const grants = scope?.extraDirectories ?? task.extraDirectories;
  const extras = Array.isArray(grants) ? grants.map(({ alias, path, access }) => {
    const label = access === 'rw' ? 'read/write' : access === 'ro' ? 'read-only' : 'access unavailable';
    return `${alias ? `@extra/${alias}: ` : ''}${path || 'Path unavailable'} (${label})`;
  }) : [];
  const workspace = `${Object.hasOwn(modes, mode) ? modes[mode] : 'Unrecognized workspace mode'} — ${root}${extras.length ? `; extra directories: ${extras.join('; ')}` : '; no extra directory grants'}`;

  const networkGrant = boundary?.networkGrant;
  const requested = networkGrant?.requested ?? task.execution?.network;
  const enabled = networkGrant?.commandExecution ?? task.execution?.enabled;
  const airgap = localOnly ?? networkGrant?.localOnly;
  let network = 'Not granted for commands';
  if (requested === true) {
    if (enabled !== true) network = 'Granted, but command execution is disabled';
    else if (airgap === true) network = 'Granted, but blocked by Local-Only airgap';
    else if (boundary?.actionApprovals?.planMode ?? task.planMode) network = 'Granted, but command execution is blocked in Plan Mode';
    else if (scope?.sandboxEnforced === false) network = 'Granted, but the command sandbox is unavailable';
    else if (airgap === false) network = 'Granted for commands';
    else network = 'Granted; airgap status unavailable';
  }
  return {
    workspace,
    approvals: task.fixtureId ? 'No approval rules (test fixture)' : actionLabel ? `${actionLabel} (${inherited ? 'inherited default' : 'session override'})` : 'Unavailable',
    network,
  };
}

function renderSessionBoundaries(container, task, localOnly, globalRules) {
  if (!container) return;
  const upstream = task?.boundary?.actionApprovals;
  const inherited = upstream ? upstream.source === 'inherited' : !Array.isArray(task?.permissionRules);
  const rules = inherited ? globalRules : task?.permissionRules;
  const hasClassifier = typeof detectPermissionPreset === 'function';
  const presetLabels = typeof PERMISSION_PRESET_LABELS === 'object' && PERMISSION_PRESET_LABELS !== null ? PERMISSION_PRESET_LABELS : null;
  const preset = Array.isArray(rules) && hasClassifier ? detectPermissionPreset(rules) : upstream?.preset ?? null;
  const count = Array.isArray(rules) ? rules.length : upstream?.ruleCount;
  const actionLabel = preset === null ? null : presetLabels?.[preset] || (Number.isInteger(count) ? `Custom (${count})` : 'Custom');
  const labels = sessionBoundaryLabels(task, { actionLabel, inherited, localOnly });
  for (const key of Object.keys(labels)) {
    const element = container.querySelector(`[data-session-boundary="${key}"]`);
    if (element && element.textContent !== labels[key]) element.textContent = labels[key];
  }
}

function refreshSessionBoundaryPanels(activeTask = selectedData?.task) {
  if (typeof detectPermissionPreset !== 'function' || typeof PERMISSION_PRESET_LABELS !== 'object' || typeof settingsTask !== 'function') return;
  const localOnly = state.privacy?.settings?.localOnly;
  const globalRules = state.permissions?.rules;
  renderSessionBoundaries($('#settings-session-boundaries'), activeTask ? settingsTask() : null, localOnly, globalRules);
  renderSessionBoundaries($('#inspector-session-boundaries'), activeTask, localOnly, globalRules);
}
