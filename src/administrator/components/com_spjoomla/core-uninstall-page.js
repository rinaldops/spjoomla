import { escapeHtml } from '../../../libraries/spjoomla/security/sanitize.js';
import { beginInstallerBusy } from '../com_installer/src/View/busy.js';

const esc = value => escapeHtml(String(value ?? ''));
const section = (title, rows, render, empty = 'Nenhum.') => `<section><h3>${esc(title)} (${rows.length})</h3>${rows.length ? `<ul>${rows.map(row => `<li>${render(row)}</li>`).join('')}</ul>` : `<p>${esc(empty)}</p>`}</section>`;

export function renderCoreUninstallPlan(plan = {}) {
  const lists = Array.isArray(plan.lists) ? plan.lists : [];
  const blockers = Array.isArray(plan.blockers) ? plan.blockers : [];
  const extensions = lists.find(list => list.domain === 'extensions')?.items ?? [];
  const templates = lists.find(list => list.domain === 'templates')?.items ?? [];
  const roots = plan.extensionRoots?.roots ?? [];
  return `<p data-core-uninstall-plan-message>${esc(plan.message)}</p>
    <p>Prefixo das listas: <code>${esc(plan.listPrefix)}</code></p>`
    + section('Listas do SPJOOMLA identificadas pelo GUID registrado', lists, row => `<code>${esc(row.title)}</code> — GUID ${esc(row.listId)} — ${row.exists ? `${esc(row.hasMore ? 'mais de ' : '')}${esc(row.itemCount)} item(ns)` : 'já removida (lixeira)'}`)
    + `<section><h3>Arquivo de configuração</h3><p><code>${esc(plan.configuration?.path)}</code>${plan.mode === 'cleanup' ? ' — já removido' : ''}</p></section>`
    + section('Extensões instaladas', extensions, row => esc(row.title || `Item ${row.id}`))
    + section('Templates instalados', templates, row => esc(row.title || `Item ${row.id}`))
    + section('Raízes de extensões configuradas', roots, row => `${esc(row.id)} ${esc(row.baseUrl)}`)
    + section('Bloqueios', blockers, row => esc(row.message ?? row.reason), 'Nenhum: a instalação não tem conteúdo.')
    + section('O que será preservado', plan.preserved ?? [], row => esc(row));
}

export function coreUninstallOutcomeMessage(outcome = {}) {
  const removed = outcome.removed;
  const counters = removed ? ` Listas movidas para a lixeira: ${removed.lists ?? 0}; configuração: ${removed.configuration ? 'removida' : 'não removida'}; diário local: ${removed.journal ? 'limpo' : 'não alterado'}.` : '';
  return `${outcome.message ?? 'Resultado não verificado. Reconcilie o estado antes de tentar novamente.'}${counters}`;
}

export async function loadCoreUninstallPage({ service, documentRef, router, shell, isCurrent = () => true, onUninstalled } = {}) {
  const link = (path, params) => router.link(path, params);
  const page = bodyHtml => ({ html: shell({ activeKey: 'coreUninstall', pageTitle: 'Desinstalar o SPJOOMLA', breadcrumbItems: [{ label: 'Painel de controle', href: link('/') }, { label: 'Sistema' }, { label: 'Desinstalar o SPJOOMLA' }], bodyHtml, link }) });
  if (!service?.inspect || !service?.uninstall) return page('<p role="alert">A desinstalação está indisponível neste host. Nenhuma remoção foi iniciada.</p>');
  let plan;
  try { plan = await service.inspect({ isCurrent }); }
  catch { return page('<p role="alert">Não foi possível verificar o plano. Nenhuma remoção foi iniciada.</p>'); }
  if (!isCurrent()) return null;
  if (plan.status === 'unavailable' || plan.status === 'not-installed') return page(`<section class="admin-danger-zone" aria-labelledby="core-uninstall-title"><h2 id="core-uninstall-title">Desinstalar o SPJOOMLA</h2><p role="${plan.status === 'unavailable' ? 'alert' : 'status'}">${esc(plan.message)}</p></section>`);
  const blocked = plan.status !== 'ready';
  let consumed = false, active = true, bound = false;
  const current = () => active && isCurrent();
  return {
    ...page(`<section class="admin-danger-zone" aria-labelledby="core-uninstall-title"><h2 id="core-uninstall-title">Desinstalar o SPJOOMLA</h2>
      <p><strong>Zona de perigo.</strong> A desinstalação move as oito listas do SPJOOMLA e o arquivo installation.json para a lixeira do SharePoint e deixa o site no estado “não instalado”, permitindo instalar de novo com outro prefixo. Só é permitida para instalações sem conteúdo, extensões ou templates; nada é apagado definitivamente.</p>
      ${renderCoreUninstallPlan(plan)}
      <form data-core-uninstall><label for="core-uninstall-confirm"><input id="core-uninstall-confirm" name="confirmed" type="checkbox" required${blocked ? ' disabled' : ''}> Confirmo a remoção, para a lixeira, das listas e do arquivo de configuração indicados neste plano.</label>
      <button type="submit" class="admin-btn admin-btn-danger" disabled>Desinstalar o SPJOOMLA</button>
      <p data-core-uninstall-status role="status" aria-live="polite" aria-atomic="true"></p></form></section>`),
    bind() {
      if (bound || !current()) return;
      bound = true;
      const form = documentRef.body.querySelector?.('[data-core-uninstall]');
      const consent = form?.querySelector?.('[name="confirmed"]');
      const button = form?.querySelector?.('button[type="submit"]');
      const status = form?.querySelector?.('[data-core-uninstall-status]');
      if (!form || !consent || !button || !status) return;
      consent.addEventListener('change', () => { button.disabled = blocked || consumed || !current() || consent.checked !== true; });
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (blocked || consumed || !current() || button.disabled || consent.checked !== true) return;
        consumed = true;
        const finish = beginInstallerBusy(form, status, 'Desinstalação em andamento…', { controls: [button, consent] });
        button.disabled = true;
        consent.disabled = true;
        let outcome;
        try {
          outcome = await service.uninstall({ plan, confirm: true, isCurrent: current, onProgress: progress => { if (current() && typeof progress.message === 'string') status.textContent = progress.message; } });
          if (current()) status.textContent = coreUninstallOutcomeMessage(outcome);
        } catch { if (current()) status.textContent = 'Resultado não verificado. Reconcilie o estado antes de tentar novamente.'; }
        finally { finish(); button.disabled = true; consent.disabled = true; }
        // The host returns to the installer; the page must not keep acting on a removed installation.
        if (outcome?.status === 'complete' && typeof onUninstalled === 'function') { active = false; await onUninstalled(outcome); }
        else if (outcome?.status === 'partial' && current()) status.textContent += ' Abra esta página novamente para verificar o plano atual e retomar.';
      });
      return () => { active = false; button.disabled = true; consent.disabled = true; };
    }
  };
}
