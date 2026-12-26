import { escapeHtml } from '../../../../../libraries/spjoomla/security/sanitize.js';
import { beginInstallerBusy } from '../View/busy.js';

const esc = value => escapeHtml(String(value ?? ''));
const reasons = { linked: 'Vinculado / legado', shared: 'Compartilhado', 'unknown-ownership': 'Propriedade desconhecida', 'unknown-unbound': 'Sem vínculo comprovado', 'unknown-package-root': 'Raiz do pacote desconhecida', 'unproven-package': 'Pacote sem prova de propriedade', 'inventory-unverified': 'Inventário não verificado', 'roots-unknown': 'Raízes não verificadas', 'native-extension': 'Extensão nativa protegida', 'active-dependents': 'Dependências ativas (active-dependents)', 'extension-etag-required': 'ETag da extensão não verificada', 'reference-etag-required': 'ETag de referência não verificada', 'admin-unavailable': 'Administração indisponível', 'reference-admin-unavailable': 'Remoção de referências indisponível', 'roots-remove-unavailable': 'Remoção de raízes indisponível',
  'default-template': 'Template padrão do site: escolha outro template padrão antes de desinstalar', 'template-etag-required': 'ETag do template não verificada', 'builtin-template': 'Template integrado protegido', 'site-config-unavailable': 'Configuração do site indisponível', 'site-config-etag-required': 'ETag da configuração do site não verificada', 'styles-invalid': 'Estilos de template armazenados são inválidos', 'styles-admin-unavailable': 'Remoção de estilos indisponível', 'journal-key-invalid': 'Chave do journal inválida', 'journal-key-reserved': 'Chave reservada ao journal de templates' };
const DOMAINS = ['extensions', 'templates'];
const describe = row => [row.title, row.key, row.resourceKey, row.listId, row.serverRelativeUrl, row.baseUrl, row.id].filter(value => value !== undefined && value !== '').map(esc).join(' · ');
const shared = row => row.sharedBy?.length ? ` — referências: ${row.sharedBy.map(describe).join('; ')}` : '';
const section = (title, rows, render) => `<section><h2>${title} (${rows.length})</h2>${rows.length ? `<ul>${rows.map(row => `<li>${render(row)}</li>`).join('')}</ul>` : '<p>Nenhum.</p>'}</section>`;
const reason = row => esc(reasons[row.reason] ?? row.reason ?? '');
const blockersSection = plan => section('Bloqueios', plan.blockers, row => `${reason(row)} ${describe(row)}${row.ids ? ` ${esc(JSON.stringify(row.ids))}` : ''}`);

function renderTemplateUninstallPlan(plan) {
  return `<h2>${esc(plan.template.title)} <code>${esc(plan.template.key)}</code>${plan.template.version ? ` <small>v${esc(plan.template.version)}</small>` : ''}</h2>
    <p>O registro do template e seus estilos de template serão excluídos. Arquivos das raízes exclusivas do pacote em SiteAssets serão removidos; raízes compartilhadas com outra extensão ou template serão retidas.</p>
    <p>Estilos a excluir: ${esc(plan.styles.count)}.</p>`
    + section('Estilos do template a excluir', plan.styles.ids.map(id => ({ id })), describe)
    + section('Raízes do pacote a excluir', plan.packageRoots.removable, row => `${describe(row)} — ${esc(row.fileCount)} arquivos; ${esc(row.folderCount)} pastas`)
    + section('Raízes retidas', plan.packageRoots.retained, row => `${describe(row)} — ${reason(row)}${shared(row)}`)
    + blockersSection(plan);
}

export function renderExtensionUninstallPlan(plan) {
  if (plan.domain === 'templates') return renderTemplateUninstallPlan(plan);
  return `<h2>${esc(plan.extension.title)} <code>${esc(plan.extension.key)}</code></h2>
    <p>Os recursos comprovadamente criados pela extensão serão esvaziados: TODOS os itens serão excluídos antes da lista ou biblioteca. Arquivos das raízes exclusivas do pacote em SiteAssets serão removidos. Recursos vinculados, legados ou de propriedade desconhecida serão preservados.</p>`
    + section('Listas e bibliotecas a excluir', plan.ownedResources, row => `${describe(row)} — ${esc(row.kind)} — ${esc(row.itemCount)} itens`)
    + section('Recursos preservados', plan.preservedResources, row => `${describe(row)} — ${reason(row)}${shared(row)}`)
    + section('Raízes do pacote a excluir', plan.packageRoots.removable, row => `${describe(row)} — ${esc(row.fileCount)} arquivos; ${esc(row.folderCount)} pastas`)
    + section('Raízes retidas', plan.packageRoots.retained, row => `${describe(row)} — ${reason(row)}${shared(row)}`)
    + section('Instâncias de módulo a excluir', plan.moduleInstances, describe)
    + section('Referências de menu a excluir', plan.menuReferences, describe)
    + blockersSection(plan);
}

export function extensionUninstallOutcomeMessage(outcome = {}) {
  const labels = { complete: 'Desinstalação completa e verificada.', retained: 'Desinstalação com recursos ou raízes retidos; não é uma remoção completa.', partial: 'Desinstalação parcial. Reconcilie o estado antes de qualquer nova tentativa.', uncertain: 'Resultado incerto. Reconcilie o estado; não repita a exclusão.', blocked: 'Desinstalação bloqueada.' };
  const counters = outcome.counters;
  return `${labels[outcome.status] ?? 'Resultado não verificado. Reconcilie o estado antes de tentar novamente.'}${outcome.reason ? ` Motivo: ${outcome.reason}.` : ''}${counters ? ` Remoções verificadas: ${counters.items ?? 0} itens; ${counters.resources ?? 0} listas/bibliotecas; ${counters.instances ?? 0} instâncias; ${counters.menus ?? 0} menus;${counters.styles !== undefined ? ` ${counters.styles} estilos;` : ''} ${counters.roots ?? 0} registros de raiz; ${counters.packages ?? 0} pacotes.` : ''}`;
}

export async function loadExtensionUninstallPage({ service, extensionId, id = extensionId, domain = 'extensions', documentRef, router, shell, isCurrent = () => true } = {}) {
  const link = (path, params) => router.link(path, params);
  const isTemplate = domain === 'templates';
  const page = bodyHtml => ({ html: shell({ activeKey: 'installer', pageTitle: isTemplate ? 'Desinstalar template' : 'Desinstalar extensão', breadcrumbItems: [{ label: 'Painel de controle', href: link('/') }, { label: 'Gerenciar extensões', href: link('/installer') }, { label: 'Desinstalar' }], bodyHtml, link }) });
  if (!service?.inspect || !service?.uninstall) return page('<p role="alert">A desinstalação está indisponível neste host. Nenhuma remoção foi iniciada.</p>');
  if (!DOMAINS.includes(domain)) return page('<p role="alert">Tipo de item inválido.</p>');
  if (!/^[1-9]\d*$/.test(String(id ?? '')) || !Number.isSafeInteger(Number(id))) return page(`<p role="alert">Identificador de ${isTemplate ? 'template' : 'extensão'} inválido.</p>`);
  let plan;
  try { plan = await service.inspect({ domain, id: Number(id), ...(isTemplate ? {} : { extensionId: Number(id) }), isCurrent }); }
  catch (error) { return page(`<p role="alert">Não foi possível verificar o plano. Nenhuma remoção foi iniciada. ${esc(error.reason ?? error.code ?? '')}</p>`); }
  if (!isCurrent()) return null;
  if ((plan.domain ?? 'extensions') !== domain) return page('<p role="alert">Não foi possível verificar o plano. Nenhuma remoção foi iniciada. domain-mismatch</p>');
  let consumed = false, active = true, bound = false;
  const current = () => active && isCurrent();
  const blocked = plan.blockers.length > 0;
  const consentText = isTemplate ? 'Confirmo a exclusão do template, de seus estilos e dos arquivos indicados neste plano.' : 'Confirmo a exclusão de TODOS os itens e dos recursos e arquivos indicados neste plano.';
  return {
    ...page(`${renderExtensionUninstallPlan(plan)}<form data-extension-uninstall><label for="extension-uninstall-confirm"><input id="extension-uninstall-confirm" name="confirmed" type="checkbox" required${blocked ? ' disabled' : ''}>${consentText}</label><button type="submit" class="admin-btn admin-btn-danger" disabled>Desinstalar</button><p data-extension-uninstall-status role="status" aria-live="polite" aria-atomic="true"></p><a href="${esc(link('/installer'))}">Voltar ao gerenciador</a></form>`),
    bind() {
      if (bound || !current()) return;
      bound = true;
      const form = documentRef.body.querySelector?.('[data-extension-uninstall]');
      const consent = form?.querySelector?.('[name="confirmed"]');
      const button = form?.querySelector?.('button[type="submit"]');
      const status = form?.querySelector?.('[data-extension-uninstall-status]');
      if (!form || !consent || !button || !status) return;
      consent.addEventListener('change', () => { button.disabled = blocked || consumed || !current() || consent.checked !== true; });
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (blocked || consumed || !current() || button.disabled || consent.checked !== true) return;
        consumed = true;
        const finish = beginInstallerBusy(form, status, 'Desinstalação em andamento…', { controls: [button, consent] });
        button.disabled = true;
        consent.disabled = true;
        status.textContent = 'Desinstalação em andamento…';
        try {
          const outcome = await service.uninstall({ plan, confirm: true, domain, isCurrent: current, onProgress: progress => {
            if (current()) status.textContent = `Desinstalação em andamento: ${progress.action ?? progress.stage ?? 'verificando'}${progress.removedItems !== undefined ? ` — ${progress.removedItems} itens removidos` : ''}.`;
          } });
          if (current()) status.textContent = extensionUninstallOutcomeMessage(outcome);
        } catch { if (current()) status.textContent = 'Resultado não verificado. Reconcilie o estado antes de tentar novamente.'; }
        finally { finish(); button.disabled = true; consent.disabled = true; }
      });
      return () => { active = false; button.disabled = true; consent.disabled = true; };
    }
  };
}
