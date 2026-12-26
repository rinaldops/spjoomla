/*
 * Views puras do gerenciador de extensões instaladas e do formulário de instalação.
 */
import { escapeHtml } from '../../../../../libraries/spjoomla/security/sanitize.js';
import { stateIcon } from '../../../com_spjoomla/extension-pages.js';
import { plusIcon } from '../../../com_spjoomla/icons.js';
import { componentDefinitionsFromManifest } from '../../../../../libraries/spjoomla/modules/component-runtime.js';

const esc = (value) => escapeHtml(String(value ?? ''));

export const KIND_LABELS = { Component: 'Componente', Module: 'Módulo', Plugin: 'Plugin', Template: 'Template' };

export function renderInstalledExtensionsTable(rows, { snapshots, link }) {
  const items = Array.isArray(rows) ? rows : [];
  if (!items.length) return '<p class="admin-empty">Nenhuma extensão encontrada.</p>';
  const tableRows = items.map((row) => {
    const snapshot = snapshots.get(row.uid);
    const action = row.core ? '<span class="admin-badge">Nativo</span>' : snapshot
      ? `<button type="button" class="admin-btn admin-btn-ghost" data-ext-action="toggle" data-ext-id="${esc(row.uid)}" aria-label="${snapshot.enabled !== false ? 'Desabilitar' : 'Habilitar'} ${esc(row.title)}">${stateIcon(snapshot.enabled !== false ? 'published' : 'unpublished', snapshot.enabled !== false ? 'Habilitado' : 'Desabilitado')}<span>${snapshot.enabled !== false ? 'Desabilitar' : 'Habilitar'}</span></button>` : '';
    const uninstall = !row.core && !row.native && typeof link === 'function' && ['extensions', 'templates'].includes(row.domain)
      ? `<a class="admin-btn admin-btn-danger" href="${esc(link('/installer/uninstall', row.domain === 'templates' ? { id: row.id, domain: 'templates' } : { id: row.id }))}">Desinstalar</a>` : '';
    let contextual = '';
    if (typeof link === 'function') {
      const element = row.kind === 'Component' && snapshot ? componentDefinitionsFromManifest(snapshot).element : '';
      if (element && !row.core) contextual = `<a class="admin-btn admin-btn-ghost" href="${esc(link(`/components/externos/${encodeURIComponent(element)}/preparar`))}">Preparar</a>`;
      else if (row.kind === 'Module') contextual = `<a class="admin-btn admin-btn-ghost" href="${esc(link('/moduleInstances', { type: row.key }))}">Módulos do site</a>`;
      else if (row.kind === 'Plugin') contextual = `<a class="admin-btn admin-btn-ghost" href="${esc(link('/plugins', { key: row.key }))}">Configurar</a>`;
      else if (row.kind === 'Template') contextual = `<a class="admin-btn admin-btn-ghost" href="${esc(link('/templates/styles', { template: row.key }))}">Estilos</a>`;
    }
    return `<tr><td>${action}</td><td>${esc(row.title)}</td><td>${esc(KIND_LABELS[row.kind] ?? row.kind)}</td><td><code>${esc(row.key)}</code></td><td>${esc(row.version ?? '')}</td><td>${row.core ? 'Núcleo' : esc(row.source || 'Registro')}</td><td>${contextual}${uninstall}</td></tr>`;
  }).join('');
  return `<div class="admin-table-wrap"><table class="admin-list"><caption class="visually-hidden">Extensões instaladas</caption><thead><tr><th scope="col">Estado</th><th scope="col">Nome</th><th scope="col">Tipo</th><th scope="col">Elemento</th><th scope="col">Versão</th><th scope="col">Origem</th><th scope="col">Ações</th></tr></thead><tbody>${tableRows}</tbody></table></div>`;
}

export function renderInstallForm(link) {
  return `<section class="admin-install" aria-labelledby="admin-install-title"><h2 id="admin-install-title">Instalar por manifesto declarativo</h2><p class="admin-help">Cole um manifesto JSON (type Module, Plugin ou Template; key; title; version; entryPointUrl de um módulo ES já publicado no mesmo site). Nenhum código é executado na instalação; a extensão é registrada desabilitada para revisão.</p><form class="admin-form" data-ext-form="install"><div class="admin-field"><label for="admin-install-manifest">Manifesto (JSON)</label><textarea id="admin-install-manifest" name="manifest" rows="8" spellcheck="false"></textarea></div><div class="admin-form-actions"><button type="button" class="admin-btn admin-btn-ghost" data-ext-action="preview">Validar</button><button type="submit" class="admin-btn admin-btn-success">${plusIcon()}Instalar</button></div><div class="admin-install-preview" data-ext-preview aria-live="polite"></div></form><p><a href="${esc(link('/extensions/discover'))}">Descobrir extensões publicadas</a> · <a href="${esc(link('/templates/discover'))}">Descobrir templates</a></p></section>`;
}
