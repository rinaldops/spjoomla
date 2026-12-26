/*
 * Assistente de preparação de armazenamento para componentes externos
 * (Ordem A fase 2, namespace reservado /components/externos/<element>/preparar).
 *
 * Telas (uma rota, estado por query; nada de SPA própria):
 *   1. Abertura: card com estado atual derivado (Aguardando configuração /
 *      Pronto), permissão ManageLists e as duas escolhas (Criar estruturas
 *      novas / Vincular estruturas existentes).
 *   2. Criar: prefixo com prévia ao vivo (nomes finais = prefixo + suffix),
 *      conflito de título/URL bloqueia o recurso; execução com journal.
 *   3. Vincular: por recurso, lista de candidatos do kind certo com as
 *      divergências impeditivas/informativas da verificação de schema.
 *
 * Mensagens honestas, causa específica, sem ação destrutiva; o núcleo
 * nunca grava dados nas listas de domínio vinculadas (verificação apenas).
 * Sem `componentStorageService` na composição, a tela informa estado
 * honesto — o restante do painel segue funcional.
 */
import { escapeHtml } from '../../../libraries/spjoomla/security/sanitize.js';
import { componentDefinitionsFromManifest, componentStorageBindings } from '../../../libraries/spjoomla/modules/component-runtime.js';
import { extensionErrorMessage } from './extension-pages.js';
import { beginInstallerBusy } from '../com_installer/src/View/busy.js';

const STORAGE_STATUS_LABELS = Object.freeze({ waiting: 'Aguardando configuração', configuring: 'Configurando', ready: 'Pronto', failed: 'Falha', none: 'Sem armazenamento declarado' });

export const WIZARD_STORAGE_STATUS_LABELS = STORAGE_STATUS_LABELS;

function resourceRows(state) {
  return state.resources.map((resource) => `<tr>
      <td><code>${escapeHtml(resource.key)}</code></td>
      <td>${escapeHtml(resource.kind === 'library' ? 'Biblioteca' : 'Lista')}</td>
      <td>${escapeHtml(resource.binding?.title ?? '—')}</td>
      <td>${resource.binding ? `<code>${escapeHtml(resource.binding.serverRelativeUrl)}</code>` : '<span role="status">pendente</span>'}</td>
    </tr>`).join('');
}

function wizardShell({ shell, link, title, bodyHtml, status = true }) {
  return shell({
    activeKey: 'externalComponents', pageTitle: `Preparar armazenamento: ${title}`,
    breadcrumbItems: [
      { label: 'Painel de controle', href: link('/') },
      { label: 'Gerenciar extensões', href: link('/installer') },
      { label: 'Componentes externos', href: link('/components/externos') },
      { label: title },
      { label: 'Preparar armazenamento' }
    ],
    link,
    bodyHtml: `${status ? '<p role="status" aria-live="polite" aria-atomic="true" class="admin-form-status" data-storage-status></p>' : ''}${bodyHtml}`
  });
}

function welcomeCard({ state, row, link, element }) {
  const label = STORAGE_STATUS_LABELS[state.status] ?? state.status;
  const declared = state.resources.length;
  return `<section class="admin-card" data-storage-wizard>
    <h2 class="admin-section-title">Estado da preparação</h2>
    <p><strong>${escapeHtml(row.title)}</strong> — <code>${escapeHtml(row.key)}</code> declara <strong>${escapeHtml(String(declared))}</strong> recurso(s) de armazenamento. Estado atual: <strong data-storage-state>${escapeHtml(label)}</strong>${state.missing.length ? ` (pendente: ${escapeHtml(state.missing.join(', '))})` : ''}.</p>
    <table class="admin-table"><thead><tr><th>Recurso</th><th>Tipo</th><th>Vínculo (título)</th><th>URL</th></tr></thead><tbody>${resourceRows(state) || `<tr><td colspan="4" class="admin-empty" role="status">O componente não declara recursos de armazenamento; o ciclo atual de habilitação vale sem preparação.</td></tr>`}</tbody></table>
    ${declared ? `<div class="admin-form-actions">
      <a class="admin-btn" href="${link(`/components/externos/${encodeURIComponent(element)}/preparar`, { screen: 'create' })}">${state.status === 'ready' ? 'Reconfigurar: criar estruturas novas' : 'Criar estruturas novas'}</a>
      <a class="admin-btn admin-btn-ghost" href="${link(`/components/externos/${encodeURIComponent(element)}/preparar`, { screen: 'link' })}">Vincular estruturas existentes</a>
    </div>` : ''}
  </section>`;
}

function createScreenHtml({ element, link, prefix = '' }) {
  return `<form data-storage-create-form class="admin-form" novalidate>
    <fieldset>
      <legend>Criar estruturas novas</legend>
       <p class="admin-help" role="note">Informe um prefixo (PascalCase ASCII, 2–20 caracteres, sem acentos, cedilha ou espaços). O nome final de cada estrutura é o prefixo seguido do sufixo declarado, usado como título e URL na criação. As estruturas novas ficam vazias. Estruturas existentes só permitem retomada quando têm recibo do mesmo plano verificado por GUID.</p>
      <label for="storage-prefix">Prefixo</label>
      <input id="storage-prefix" name="prefix" data-storage-prefix value="${escapeHtml(prefix)}" autocomplete="off" required pattern="[A-Z][A-Za-z0-9]{1,19}">
      <table class="admin-table" data-storage-preview><thead><tr><th>Recurso</th><th>Tipo</th><th>Nome final (título e URL)</th><th>Conflito</th></tr></thead><tbody><tr><td colspan="4" class="admin-empty" role="status">Digite um prefixo válido para ver a prévia.</td></tr></tbody></table>
      <p class="admin-form-error" role="alert" data-storage-create-error hidden></p>
      <div class="admin-form-actions">
        <button type="submit" class="admin-btn admin-btn-success" data-storage-create disabled>Criar estruturas</button>
        <a class="admin-btn admin-btn-ghost" href="${link(`/components/externos/${encodeURIComponent(element)}/preparar`)}">Voltar</a>
      </div>
    </fieldset>
  </form>`;
}

function linkScreenHtml({ element, state, link }) {
  const resourceOptions = state.resources.map((resource) => `<option value="${escapeHtml(resource.key)}">${escapeHtml(resource.title)} (${escapeHtml(resource.kind === 'library' ? 'biblioteca' : 'lista')})</option>`).join('');
  return `<form data-storage-link-form class="admin-form" novalidate>
    <fieldset>
      <legend>Vincular estruturas existentes</legend>
      <p class="admin-help" role="note">Escolha a estrutura do tipo certo. O núcleo verifica o schema real contra a declaração (campos exigidos presentes e compatíveis); divergências impeditivas bloqueiam o vínculo e nenhum dado é gravado na estrutura selecionada.</p>
      <label for="storage-resource">Recurso declarado</label>
      <select id="storage-resource" name="resource" data-storage-resource required>${resourceOptions}</select>
      <div class="admin-component-storage-candidates" data-storage-candidates aria-live="polite"><p role="status">Escolha um recurso para listar as estruturas candidatas.</p></div>
      <p class="admin-form-error" role="alert" data-storage-link-error hidden></p>
    </fieldset>
  </form>`;
}

function candidateOptions(candidates) {
  if (!candidates.length) return '<p class="admin-empty" role="status">Nenhuma estrutura candidata do tipo certo está disponível (listas internas do SPJoomla e já vinculadas ficam de fora).</p>';
  return `<table class="admin-list admin-component-storage-candidate-table"><thead><tr><th></th><th>Título</th><th>URL</th><th>Itens</th></tr></thead><tbody>${candidates.map((candidate) => `<tr>
      <td class="admin-col-check"><input type="radio" name="candidate" value="${escapeHtml(candidate.id)}" data-storage-candidate aria-label="Vincular ${escapeHtml(candidate.title)}"></td>
      <td>${escapeHtml(candidate.title)}</td>
      <td><code>${escapeHtml(candidate.serverRelativeUrl)}</code></td>
      <td>${escapeHtml(String(candidate.itemCount ?? '—'))}</td>
    </tr>`).join('')}</tbody></table>
    <p role="note" data-storage-informational></p>
    <div class="admin-form-actions">
      <button type="submit" class="admin-btn admin-btn-success" data-storage-bind disabled>Vincular recurso selecionado</button>
    </div>`;
}

function bindHandler({ row, service, documentRef, router, link, isCurrent, report, reload }) {
  const body = () => documentRef.body;

  return () => {
    const createForm = body().querySelector?.('[data-storage-create-form]');
    if (createForm) {
      const prefixInput = createForm.querySelector?.('[data-storage-prefix]');
      const previewBody = createForm.querySelector?.('[data-storage-preview] tbody');
      const createButton = createForm.querySelector?.('[data-storage-create]');
      const createError = createForm.querySelector?.('[data-storage-create-error]');
      let lastValid = '';
      const showError = (message) => { if (!createError) return; createError.textContent = message; createError.hidden = !message; };
      let previewRequest = 0;
      let creating = false;
      let finishPreview = () => {};
      const refreshPreview = async () => {
        if (creating) return;
        finishPreview();
        const request = ++previewRequest;
        const prefix = prefixInput?.value?.trim() ?? '';
        lastValid = '';
        if (createButton) createButton.disabled = true;
        if (previewBody) previewBody.innerHTML = '';
        showError('');
        if (!/^[A-Z][A-Za-z0-9]{1,19}$/.test(prefix) || !isCurrent()) return;
        const status = body().querySelector?.('[data-storage-status]');
        const finish = beginInstallerBusy(previewBody, status, 'Verificando o plano de preparação…');
        finishPreview = finish;
        try {
          const preview = await service.previewCreate({ extensionKey: row.key, prefix, isCurrent });
          if (!isCurrent() || request !== previewRequest) return;
          const rowsHtml = preview.resources.map((resource) => `<tr>
              <td><code>${escapeHtml(resource.key)}</code></td>
              <td>${escapeHtml(resource.kind === 'library' ? 'Biblioteca' : 'Lista')}</td>
              <td><code>${escapeHtml(resource.finalName)}</code></td>
               <td>${resource.blocked ? '<strong role="alert">Conflito: já existe estrutura com este título ou URL.</strong>' : resource.resumed ? '<span role="status">recibo verificado; retomar</span>' : '<span role="status">livre</span>'}</td>
            </tr>`).join('');
          if (previewBody) previewBody.innerHTML = rowsHtml;
          if (createButton) createButton.disabled = !preview.canCreate;
          if (preview.canCreate) { lastValid = prefix; showError(''); }
          else showError('Resolve os conflitos alterando o prefixo. Nenhuma estrutura foi criada.');
        } catch (error) {
          if (isCurrent() && request === previewRequest) showError(extensionErrorMessage(error, 'Não foi possível verificar a prévia. Nenhum dado foi alterado.'));
        } finally { if (request === previewRequest) { finish(); if (isCurrent() && status) status.textContent = lastValid ? 'Plano de preparação pronto para revisão.' : 'Verificação da preparação encerrada; confira os conflitos ou erros.'; } }
      };
      prefixInput?.addEventListener?.('input', refreshPreview);
      void refreshPreview();
      createForm.addEventListener?.('submit', async (event) => {
        event?.preventDefault?.();
        if (!isCurrent() || creating || createButton?.disabled || !lastValid || lastValid !== prefixInput?.value?.trim()) return;
        if (!globalThis.confirm?.('Criar estruturas novas vazias e gravar os vínculos listados? Estruturas existentes só serão reutilizadas com recibo do mesmo plano verificado por GUID. Uma falha parcial pode ser retomada sem recriar o que já tem recibo.')) return;
        if (!isCurrent()) return;
        creating = true;
        const finish = beginInstallerBusy(createForm, body().querySelector?.('[data-storage-status]'), 'Criando estruturas e preparando a extensão…', { controls: [createButton, prefixInput] });
        try {
          await service.create({ extensionKey: row.key, prefix: lastValid, confirm: true, etag: row.etag, isCurrent });
          if (isCurrent()) { report('Estruturas criadas e vínculos gravados por GUID. Verifique o estado: deve constar Pronto.'); await reload(); }
        } catch (error) {
          if (isCurrent()) {
            report(extensionErrorMessage(error, 'A criação falhou; nada foi regravado. Retome a preparação para continuar pelos recibos do journal.'));
          }
        } finally { creating = false; finish(); if (createButton) createButton.disabled = true; if (isCurrent()) void refreshPreview(); }
      });
    }

    const linkForm = body().querySelector?.('[data-storage-link-form]');
    if (linkForm) {
      const resourceSelect = linkForm.querySelector?.('[data-storage-resource]');
      const candidatesBox = linkForm.querySelector?.('[data-storage-candidates]');
      const linkError = linkForm.querySelector?.('[data-storage-link-error]');
      const showError = (message) => { if (!linkError) return; linkError.textContent = message; linkError.hidden = !message; };
      const showInformational = (issues) => {
        const info = linkForm.querySelector?.('[data-storage-informational]');
        if (info) info.textContent = Array.isArray(issues) && issues.length ? `Informativas: ${issues.join('; ')}` : '';
      };
      /*
       * BUG FIX (botão Vincular permanentemente desabilitado): o botão [data-storage-bind]
       * é renderizado DENTRO de candidateOptions(), ou seja, ele só passa a
       * existir depois que refreshCandidates resolve — e é REcriado a cada
       * refresh. A captura única de bindButton no mount pegava null (ou um nó
       * órfão depois do primeiro re-render) e o change do radio alterava a
       * referência morta, nunca o botão vivo do DOM. Toda leitura/escrita do
       * estado do botão consulta o DOM corrente (linkForm.querySelector), o
       * mesmo padrão de showError/showInformational acima.
       */
      const findBindButton = () => linkForm.querySelector?.('[data-storage-bind]') ?? null;
      let binding = false;
      const selectedCandidate = () => linkForm.querySelector?.('input[name="candidate"]:checked');
      const syncBindButton = () => {
        const button = findBindButton();
        if (button) button.disabled = binding || !selectedCandidate();
        return button;
      };
      let candidateRequest = 0;
      let finishCandidates = () => {};
      const refreshCandidates = async () => {
        if (binding) return;
        finishCandidates();
        const request = ++candidateRequest;
        const resourceKey = resourceSelect?.value;
        if (candidatesBox) candidatesBox.innerHTML = '';
        const earlyButton = findBindButton();
        if (earlyButton) earlyButton.disabled = true;
        if (!resourceKey || !isCurrent()) return;
        const status = body().querySelector?.('[data-storage-status]');
        const finish = beginInstallerBusy(candidatesBox, status, 'Buscando estruturas para preparar o vínculo…');
        finishCandidates = finish;
        try {
          const candidates = await service.listCandidates({ extensionKey: row.key, resourceKey, isCurrent });
          if (!isCurrent() || request !== candidateRequest || resourceSelect?.value !== resourceKey) return;
          if (candidatesBox) candidatesBox.innerHTML = candidateOptions(candidates);
          attachCandidateListeners();
          syncBindButton();
          showError('');
          showInformational([]);
        } catch (error) {
          if (isCurrent() && request === candidateRequest) showError(extensionErrorMessage(error, 'Não foi possível listar as estruturas candidatas.'));
        } finally { if (request === candidateRequest) { finish(); if (isCurrent() && status) status.textContent = 'Busca de estruturas encerrada. Revise os candidatos ou erros.'; } }
      };
      /*
       * Os radios são recriados a cada refresh (candidatesBox.innerHTML):
       * o listener de cada lote consulta o DOM CORRENTE — nunca uma captura —
       * então a referência ao botão é sempre a que o usuário está vendo.
       * (delegate no próprio candidatesBox cobre radios futuros, lote por
       * lote; um listener por refresh mantém o escopo da tela atual.)
       */
      const attachCandidateListeners = () => {
        candidatesBox?.querySelectorAll?.('input[name="candidate"]')?.forEach?.((input) => {
          input.addEventListener?.('change', () => { syncBindButton(); });
        });
      };
      const bindSelected = async (resourceKey, listId) => {
        try {
          const check = await service.checkLink({ extensionKey: row.key, resourceKey, listId, isCurrent });
          if (!isCurrent()) return;
          if (!check.compatible) {
            report('Preparação bloqueada: a estrutura diverge do schema declarado.');
            showError(`A estrutura selecionada diverge do schema declarado (impeditivas: ${check.blocking.join('; ') || '—'}). Nenhum dado foi alterado.`);
            showInformational(check.informational);
            return;
          }
          await service.bind({ extensionKey: row.key, resourceKey, listId, confirm: true, etag: row.etag, isCurrent });
          if (isCurrent()) { report('Vínculo gravado por GUID. Verifique o estado do recurso na tabela.'); await reload(); }
        } catch (error) {
          if (!isCurrent()) return;
          if (error?.code === 'concurrency-conflict') { report('O registro do componente mudou por outra pessoa. Recarregue a tela antes de vincular.'); showError('O registro do componente mudou por outra pessoa. Recarregue a tela antes de vincular.'); return; }
          report('Não foi possível concluir a preparação do vínculo. Confira o erro indicado.');
          showError(extensionErrorMessage(error, 'Não foi possível verificar ou vincular. Nenhum dado foi alterado.'));
        }
      };
      linkForm.addEventListener?.('submit', async (event) => {
        event?.preventDefault?.();
        const resourceKey = resourceSelect?.value;
        const selected = selectedCandidate();
        const liveButton = findBindButton();
        if (!isCurrent() || binding || !resourceKey || !selected || !liveButton || liveButton.disabled) return;
        binding = true;
        const finish = beginInstallerBusy(linkForm, body().querySelector?.('[data-storage-status]'), 'Verificando o schema e preparando o vínculo…', { controls: [liveButton, resourceSelect] });
        try { await bindSelected(resourceKey, selected.value); }
        finally { binding = false; finish(); if (isCurrent()) syncBindButton(); }
      });
      resourceSelect?.addEventListener?.('change', () => { showError(''); return refreshCandidates(); });
      void refreshCandidates();
    }
  };
}

export async function loadComponentStorageWizardPage({ element, query = {}, adminService, componentStorageService, documentRef, router, shell, isCurrent = () => true }) {
  const link = (path, params) => router.link(path, params);
  const report = (message) => { if (!isCurrent()) return; const node = documentRef.body.querySelector?.('[data-storage-status]'); if (node) node.textContent = message; };
  const reload = () => router.navigate(link(`/components/externos/${encodeURIComponent(element)}/preparar`));

  let rows = [];
  try { rows = await adminService.extensions.list(); }
  catch { return { html: wizardShell({ shell, link, title: 'Componente externo', bodyHtml: '<p role="alert">Não foi possível ler o catálogo de extensões. Recarregue o painel.</p>' }) }; }
  const matches = rows.filter((candidate) => candidate.type === 'Component' && componentDefinitionsFromManifest(candidate).element === element);
  if (matches.length > 1) {
    return { html: wizardShell({ shell, link, title: 'Componente ambíguo', bodyHtml: '<p role="alert">Mais de um componente corresponde a este elemento. Resolva a duplicidade antes de continuar; nenhum dado foi alterado.</p>' }) };
  }
  if (!matches.length) {
    return { html: wizardShell({ shell, link, title: 'Componente não encontrado', bodyHtml: `<p class="admin-empty" role="status">Nenhum componente externo com elemento <code>${escapeHtml(element)}</code> está registrado.</p>` }) };
  }
  const catalogRow = matches[0];
  let row;
  try { row = await adminService.extensions.get(catalogRow.id); } catch { /* falha fechada */ }
  if (!row || row.id !== catalogRow.id || row.key !== catalogRow.key || row.type !== 'Component' || componentDefinitionsFromManifest(row).element !== element || typeof row.etag !== 'string' || !row.etag.trim() || row.etag.trim() === '*') {
    return { html: wizardShell({ shell, link, title: 'Componente externo', bodyHtml: '<p role="alert">Não foi possível confirmar o registro e sua versão. Recarregue o painel; nenhum dado foi alterado.</p>' }) };
  }
  if (!componentStorageService) {
    return { html: wizardShell({ shell, link, title: row.title, bodyHtml: '<p class="admin-empty" role="status">A preparação de armazenamento não está configurada nesta instalação (transporte ou journal indisponíveis). Nenhum dado foi alterado.</p>' }) };
  }
  let state;
  try { state = await componentStorageService.inspect({ extensionKey: row.key, isCurrent }); }
  catch (error) {
    return { html: wizardShell({ shell, link, title: row.title, bodyHtml: `<p role="alert">${escapeHtml(extensionErrorMessage(error, 'Não foi possível verificar o estado de preparação. Nenhum dado foi alterado.'))}</p>`, status: false }) };
  }
  const screen = query.screen === 'create' || query.screen === 'link' ? query.screen : 'welcome';
  const bodyHtml = screen === 'create'
    ? createScreenHtml({ element, link, prefix: state.journal?.prefix ?? state.prefix })
    : screen === 'link'
      ? linkScreenHtml({ element, state, link })
      : welcomeCard({ state, row, link, element });
  return {
    html: wizardShell({ shell, link, title: row.title, bodyHtml }),
    bind: bindHandler({ row, service: componentStorageService, documentRef, router, link, isCurrent, report, reload })
  };
}
