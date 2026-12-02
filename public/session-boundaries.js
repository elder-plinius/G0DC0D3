// Present independent session controls without changing any grants.
function sessionBoundaryLabels(task, { actionLabel, inherited, localOnly } = {}) {
  if (!task) return { workspace: 'No session selected', approvals: actionLabel || 'Unavailable', network: 'No session selected' };
  const execution = task.execution;
  let network = 'Not granted for commands';
  if (execution?.network === true) {
    if (execution.enabled !== true) network = 'Granted, but command execution is disabled';
    else if (localOnly === true) network = 'Granted, but blocked by Local-Only airgap';
    else if (localOnly === false) network = 'Granted for commands';
    else network = 'Granted; airgap status unavailable';
  }
  return {
    workspace: typeof task.workspace === 'string' && task.workspace ? task.workspace : 'Unavailable',
    approvals: actionLabel ? `${actionLabel} (${inherited ? 'inherited default' : 'session override'})` : 'Unavailable',
    network,
  };
}

function renderSessionBoundaries(container, task, localOnly, globalRules) {
  if (!container) return;
  const inherited = !Array.isArray(task?.permissionRules);
  const rules = inherited ? globalRules : task.permissionRules;
  const actionLabel = Array.isArray(rules)
    ? (PERMISSION_PRESET_LABELS[detectPermissionPreset(rules)] || `Custom (${rules.length})`)
    : null;
  const labels = sessionBoundaryLabels(task, { actionLabel, inherited, localOnly });
  for (const key of Object.keys(labels)) {
    const element = container.querySelector(`[data-session-boundary="${key}"]`);
    if (element) element.textContent = labels[key];
  }
}

function refreshSessionBoundaryPanels() {
  const localOnly = state.privacy?.settings?.localOnly;
  const globalRules = (state.permissions || globalPermissionsState)?.rules;
  renderSessionBoundaries($('#settings-session-boundaries'), settingsTask(), localOnly, globalRules);
  renderSessionBoundaries($('#inspector-session-boundaries'), selectedData?.task, localOnly, globalRules);
}
