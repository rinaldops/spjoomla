import { MAX_EXTENSION_ROOTS, normalizeExtensionsConfig } from '../src/libraries/spjoomla/application/joomla-host-config.js';
import { nextRootOrder, ROOT_ORDER_FIELD } from '../src/libraries/spjoomla/application/root-order.js';

/** Plan for fresh, not yet approved packages. Never mutate existing persisted
 * input, assume legacy dates, derive order from names, or delete site files.
 * Deployment selects retained not-yet-approved packages before provisioning;
 * all skipped inputs are reported as physically preserved, not installed.
 */
export function planDeployRootCapacity(config, { allowNewInstall = false, webUrl } = {}) {
  if (!allowNewInstall) return { configuration: config, capacity: false };
  const roots = config.joomlaDiscoveryRoots ?? [];
  if (roots.length <= MAX_EXTENSION_ROOTS) return { configuration: config, capacity: roots.length > 0, excluded: [], selected: [...roots] };
  const contains = (url, path) => url === path || url.startsWith(`${path}/`);
  const selected = [];
  for (const root of roots) {
    selected.push(root);
    if (selected.length > MAX_EXTENSION_ROOTS) selected.shift();
  }
  const order = [], excluded = [];
  for (const root of roots) {
    if (!selected.some(candidate => candidate.id === root.id)) { excluded.push(root); continue; }
    order.push(root[ROOT_ORDER_FIELD] === undefined ? { ...root, [ROOT_ORDER_FIELD]: nextRootOrder(order) } : root);
  }
  let moduleStyles = {}, moduleStyleRevisions = {};
  const oldBase = root => root.baseUrl.replace(/\/$/, '');
  for (const [key, values] of Object.entries(config.moduleStyles ?? {})) {
    moduleStyles[key] = values.filter(url => !excluded.some(root => contains(url, oldBase(root))));
    if (!moduleStyles[key].length) delete moduleStyles[key];
  }
  for (const [key, values] of Object.entries(config.moduleStyleRevisions ?? {})) {
    const next = Object.fromEntries(Object.entries(values).filter(([url]) => !excluded.some(root => contains(url, oldBase(root))))
      .map(([url, styles]) => [url, styles.filter(style => !excluded.some(root => contains(style, oldBase(root))))]));
    if (Object.keys(next).length) moduleStyleRevisions[key] = next;
  }
  const configuration = normalizeExtensionsConfig({ ...config, joomlaDiscoveryRoots: order, moduleStyles, moduleStyleRevisions }, { webUrl });
  return { configuration, capacity: true, excluded, selected, policy: 'explicit-new-install-cap', beforeProvision: true, deletesRemoteFolders: false };
}
