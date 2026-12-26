/* A captured scope is restored even when navigation replaces the current page. */
export function beginInstallerBusy(scope, status, message, { controls = [], disableControls = true } = {}) {
  const nodes = disableControls ? [...new Set([...Array.from(scope?.querySelectorAll?.('button, input, select, textarea') ?? []), ...controls].filter(Boolean))] : [];
  const states = nodes.map(node => [node, node.disabled]);
  for (const [node] of states) node.disabled = true;
  scope?.setAttribute?.('aria-busy', 'true');
  status?.setAttribute?.('data-installer-busy', 'true');
  if (status && message) status.textContent = message;
  return () => {
    scope?.setAttribute?.('aria-busy', 'false');
    status?.removeAttribute?.('data-installer-busy');
    for (const [node, disabled] of states) node.disabled = disabled;
  };
}
