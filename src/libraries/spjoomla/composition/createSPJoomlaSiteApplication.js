import { createSPJoomlaSharePointApp } from './createSPJoomlaSharePointApp.js';
import { createApplication } from '../index.js';
import { toSiteConfigOverrides } from '../application/site-config-overrides.js';
import { validatePersonProfileHost, assertPersonProfileHostOutsideConfig } from '../core/person-profile-host.js';

async function rows(repository) {
  const page = await repository.findMany({}, { maxPages: 100, maxItems: 10000 });
  if (!Array.isArray(page?.items)) throw new TypeError('Repositório retornou uma lista inválida.');
  return page.items;
}

export async function createSPJoomlaSiteApplication({ documentRef, autoStart = true, template, plugins, importModule, moduleStyles, moduleStyleRevisions, scope = 'full', homeUrl, activeRoute, componentStorageTransport = null, componentPortsForRow, personProfileHost, ...options } = {}) {
  personProfileHost = validatePersonProfileHost(personProfileHost);
  assertPersonProfileHostOutsideConfig(options.config);
  const composition = createSPJoomlaSharePointApp(options);
  const { repositories } = composition;
  const settings = repositories.siteConfig ? await rows(repositories.siteConfig) : [];
  if (settings.length > 1) throw new TypeError('A configuração do site deve possuir uma única linha.');
  const saved = settings[0];
  const config = {
    ...options.config,
    ...(saved ? toSiteConfigOverrides(saved) : {})
  };
  const application = createApplication({
    adapter: composition.adapter, config, documentRef, autoStart, template, plugins, importModule, moduleStyles, moduleStyleRevisions, webUrl: options.webUrl, personProfileHost,
    componentPorts: composition.componentPorts, componentPortsForRow, componentServiceConfig: composition.componentServiceConfig,
    ...(componentStorageTransport ? { componentStorageTransport } : {}),
    onPageRendered: options.onPageRendered,
    scope, homeUrl, activeRoute,
    ...(repositories.moduleInstances ? { getModuleInstances: () => rows(repositories.moduleInstances) } : {}),
    ...(repositories.extensions ? { getExtensions: () => rows(repositories.extensions) } : {}),
    ...(repositories.templates ? { getTemplate: () => rows(repositories.templates) } : {})
  });
  return Object.freeze({ ...composition, config: application.config, application });
}
