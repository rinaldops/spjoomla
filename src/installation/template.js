import { escapeHtml } from '../libraries/spjoomla/security/sanitize.js';
import { DEFAULT_LIST_PREFIX, LIST_SUFFIXES, isValidListPrefix } from '../libraries/spjoomla/infrastructure/spmiddle-schemas.js';
import { renderInstallationProgress, startInstallationProgress } from './progress.js';

const PREFIX_RULE = 'Use de 2 a 20 letras ou números, começando por letra maiúscula (A-Z), sem espaços, acentos ou símbolos.';
const previewItems = prefix => Object.values(LIST_SUFFIXES).map(suffix => `<li><code>${escapeHtml(`${prefix}${suffix}`)}</code></li>`).join('');

export function renderApplicationLoading({ publicView = false } = {}) {
  return `<section class="spjoomla-loading" aria-label="SPJOOMLA" aria-busy="true"><p role="status" aria-live="polite">${publicView ? 'Carregando o site…' : 'Carregando o painel…'}</p></section>`;
}

export function renderInstallationPage(state = {}, { publicView = false, uninstallAvailable = false, discardAvailable = false } = {}) {
  const status = typeof state.status === 'string' ? state.status : 'unavailable';
  const canInstall = !publicView && (status === 'ready' || status === 'partial' && state.canResume === true);
  const message = typeof state.message === 'string' ? state.message : 'Não foi possível verificar a instalação.';
  const rows = Array.isArray(state.plan?.lists) ? state.plan.lists : [];
  const summary = rows.map(row => `<li>${escapeHtml(row.title ?? row.domain ?? '')} — ${row.exists ? (state.adopt === true ? 'reaproveitada' : 'preservada') : 'a criar'}</li>`).join('');
  const siteName = typeof state.settings?.siteName === 'string' ? state.settings.siteName : 'SPJOOMLA';
  const siteDescription = typeof state.settings?.siteDescription === 'string' ? state.settings.siteDescription : '';
  const listPrefix = typeof state.listPrefix === 'string' ? state.listPrefix : DEFAULT_LIST_PREFIX;
  const prefixLocked = state.prefixLocked === true;
  const sets = !publicView && !prefixLocked && Array.isArray(state.existingSets) ? state.existingSets : [];
  const adopt = state.adopt === true;
  const chooser = !publicView && (canInstall || !prefixLocked && ['existing-lists', 'adoption-incomplete'].includes(state.reason));
  const adoptFieldset = !sets.length ? '' : `<fieldset data-existing-sets><legend>Listas encontradas de instalações anteriores</legend><p>O installation.json não existe neste site, mas há listas do SPJOOMLA. Reaproveite um conjunto compatível (nada é criado, renomeado ou apagado) ou crie listas novas com outro prefixo.</p>${sets.map((set, index) => `<label><input type="radio" name="listSource" value="${escapeHtml(set.prefix)}"${adopt && set.prefix === listPrefix ? ' checked' : ''}${set.complete ? '' : ' disabled'}> Reaproveitar <code>${escapeHtml(set.prefix)}*</code> — ${set.found} de ${set.total} listas (${set.empty} vazias; ${set.withItems} com itens)${set.complete ? '' : `. Conjunto incompleto, não pode ser reaproveitado; faltam: ${set.missing.map(escapeHtml).join(', ')}`}</label>`).join('')}<label><input type="radio" name="listSource" value=""${adopt ? '' : ' checked'}> Criar do zero com um prefixo novo (informe abaixo; não pode haver listas com esse prefixo)</label></fieldset>`;
  const checks = Array.isArray(state.checks) ? state.checks.map(check => `<li>${check.ok ? 'OK' : 'Indisponível'} — ${escapeHtml(check.name)}: ${escapeHtml(check.message)}</li>`).join('') : '';
  return `<section class="spjoomla-installation" aria-labelledby="spjoomla-install-heading">
    <h1 id="spjoomla-install-heading">Instalação do SPJOOMLA</h1>
    <p>CMS genérico Joomla-like. Site Cassiopeia e painel Atum; nenhuma extensão ou conteúdo específico será instalado automaticamente.</p>
    <p role="status" aria-live="polite" data-install-status>${escapeHtml(message)}</p>
    ${publicView ? '' : renderInstallationProgress()}
    ${checks ? `<h2>Verificação antes da instalação</h2><ul>${checks}</ul>` : ''}
    ${publicView ? '<p>O administrador deve concluir a instalação na página do painel.</p>' : `<ul>${summary}</ul>
    ${chooser ? `<form data-install-form><label for="install-site-name">Nome do site</label><input id="install-site-name" name="siteName" maxlength="200" required value="${escapeHtml(siteName)}" autocomplete="off">
    <label for="install-site-description">Descrição</label><textarea id="install-site-description" name="siteDescription" maxlength="500">${escapeHtml(siteDescription)}</textarea>
    ${adoptFieldset}<label for="install-list-prefix">Prefixo das listas do SharePoint</label><input id="install-list-prefix" name="listPrefix" maxlength="20" required value="${escapeHtml(listPrefix)}" autocomplete="off" spellcheck="false" aria-describedby="install-list-prefix-help install-list-prefix-error"${prefixLocked || adopt ? ' readonly aria-readonly="true"' : ''}>
    <p id="install-list-prefix-help">${prefixLocked ? 'Esta instalação já iniciou com este prefixo; ele não pode ser alterado nesta tentativa.' : adopt ? 'Prefixo do conjunto reaproveitado. Para usar outro, escolha “Criar do zero”.' : `${PREFIX_RULE} Ele inicia o nome das oito listas e não poderá ser alterado depois da instalação.`}</p>
    <p id="install-list-prefix-error" role="alert" data-prefix-error hidden></p>
    <p id="install-list-prefix-preview-label">${adopt ? 'Listas que serão reaproveitadas:' : 'Listas que serão criadas com este prefixo:'}</p><ul aria-labelledby="install-list-prefix-preview-label" data-prefix-preview>${previewItems(listPrefix)}</ul>
    <p>${adopt ? 'A confirmação apenas grava o installation.json apontando para as listas existentes: nenhuma lista é criada, renomeada ou apagada e nenhum item é alterado.' : 'A confirmação cria somente a infraestrutura nativa e sua configuração. Dados de exemplo, extensões e templates serão escolhidos depois. Nenhum dado existente será sobrescrito.'}</p>
    <label><input type="checkbox" name="confirmed" required> ${adopt ? 'Confirmo o reaproveitamento das oito listas existentes e a gravação do installation.json neste site.' : 'Confirmo a instalação da infraestrutura no site atual.'}</label>
    <button type="submit"${canInstall ? '' : ' disabled'}>${status === 'partial' ? 'Retomar instalação verificada' : adopt ? 'Reaproveitar listas e concluir a instalação' : 'Instalar SPJOOMLA'}</button></form>` : '<p>Não há ação de reinstalação disponível. Verifique a instalação e os recibos antes de tentar novamente.</p>'}
    ${state.canDiscardJournal === true && discardAvailable ? `<form data-install-discard-form><h2>Descartar registro local desta instalação</h2><p>Este navegador guardou o registro de uma instalação cujas listas e arquivo de configuração não existem mais no site. O descarte apenas limpa esse registro local do navegador; <strong>nada é apagado ou alterado no SharePoint</strong>. Depois, você poderá instalar novamente e escolher o prefixo das listas.</p><label><input type="checkbox" name="discardConfirmed" required> Confirmo o descarte do registro local desta instalação.</label><button type="submit">Descartar registro local</button></form>` : ''}
    ${state.canFinishUninstall === true && uninstallAvailable ? `<form data-install-uninstall-form><h2>Concluir a desinstalação</h2><p>Remove (para a lixeira do SharePoint) somente as listas deste prefixo que ainda existirem, desde que vazias, e o arquivo de configuração. Pacote, páginas e demais listas são preservados. Se houver conteúdo, extensões ou templates, a operação é bloqueada.</p><label><input type="checkbox" name="uninstallConfirmed" required> Confirmo a conclusão da desinstalação do SPJOOMLA neste site.</label><button type="submit">Concluir desinstalação</button></form>` : ''}
    ${state.canReset ? `<form data-install-reset-form><h2>Reiniciar tentativa</h2><p>Limpa somente o diário desta instalação e ${Number.isSafeInteger(state.resetListCount) ? state.resetListCount : 0} lista(s) vazia(s) comprovadas pelos recibos. O pacote, as páginas, o SPMIDDLE e outros dados do site são preservados. Feche outras abas de instalação antes de continuar.</p><label><input type="checkbox" name="resetConfirmed" required> Confirmo o reinício desta tentativa e a remoção das listas vazias indicadas.</label><button type="submit">Reiniciar instalação</button></form>` : ''}
    <button type="button" data-install-recheck>Verificar novamente</button>`}
  </section>`;
}

export async function mountInstallationPage({ root, service, uninstaller, documentRef = globalThis.document, publicView = false, onInstalled } = {}) {
  if (!root || root === documentRef?.body || root === documentRef?.documentElement || typeof root.innerHTML !== 'string' || !service || typeof service.inspect !== 'function' || typeof service.install !== 'function') throw new TypeError('Instalação requer raiz dedicada e serviço.');
  let active = true, generation = 0, busy = false, progressController;
  const unload = () => { progressController?.stop(); active = false; generation++; };
  globalThis.addEventListener?.('pagehide', unload);
  const isCurrent = revision => active && root.isConnected !== false && generation === revision;
  async function transition(configuration) {
    progressController?.stop();
    active = false;
    globalThis.removeEventListener?.('pagehide', unload);
    root.innerHTML = renderApplicationLoading({ publicView });
    try { await onInstalled(configuration); }
    catch {
      if (root.isConnected === false) return;
      root.innerHTML = '<section class="spjoomla-installation" role="alert"><h1>Instalação preservada</h1><p>A infraestrutura foi verificada, mas não foi possível abrir o aplicativo. Recarregue a página e verifique os recursos publicados. Não reinstale nem apague o diário.</p></section>';
    }
  }
  async function refresh(previousMessage, draft) {
    if (!active || busy) return;
    const revision = ++generation;
    root.innerHTML = renderApplicationLoading({ publicView });
    const inspected = await service.inspect({ isCurrent: () => isCurrent(revision), ...(draft?.listPrefix ? { listPrefix: draft.listPrefix } : {}), ...(draft?.adopt === true ? { adopt: true } : {}) });
    if (!isCurrent(revision)) return;
    const state = draft ? { ...inspected, adopt: inspected.adopt ?? draft.adopt === true, settings: { ...(inspected.settings ?? {}), siteName: draft.siteName, siteDescription: draft.siteDescription }, ...(inspected.prefixLocked === true ? {} : { listPrefix: draft.listPrefix }) } : inspected;
    if (state.status === 'installed' && typeof onInstalled === 'function') { await transition(state.configuration); return; }
    root.innerHTML = renderInstallationPage(previousMessage ? { ...state, message: `${previousMessage} ${state.message ?? ''}` } : state, { publicView, uninstallAvailable: Boolean(uninstaller?.inspect && uninstaller?.uninstall), discardAvailable: typeof service.discardJournal === 'function' });
    const recheck = root.querySelector?.('[data-install-recheck]');
    recheck?.addEventListener('click', () => { if (isCurrent(revision) && !busy) refresh().catch(showError); });
    const resetForm = root.querySelector?.('[data-install-reset-form]');
    resetForm?.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || !isCurrent(revision) || !resetForm.elements?.namedItem('resetConfirmed')?.checked || typeof service.reset !== 'function') return;
      busy = true; resetForm.querySelector('button[type="submit"]').disabled = true;
      try {
        const result = await service.reset({ confirm: true, planToken: state.plan?.token, isCurrent: () => isCurrent(revision) });
        if (!isCurrent(revision)) return;
        busy = false; await refresh(result.message);
      } catch { showError(); }
      finally { busy = false; }
    });
    const discardForm = root.querySelector?.('[data-install-discard-form]');
    discardForm?.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || !isCurrent(revision) || !discardForm.elements?.namedItem('discardConfirmed')?.checked || typeof service.discardJournal !== 'function') return;
      busy = true; discardForm.querySelector('button[type="submit"]').disabled = true;
      try {
        const result = await service.discardJournal({ confirm: true, planToken: state.plan?.token, isCurrent: () => isCurrent(revision) });
        if (!isCurrent(revision)) return;
        busy = false; await refresh(result.message);
      } catch { showError(); }
      finally { busy = false; }
    });
    const uninstallForm = root.querySelector?.('[data-install-uninstall-form]');
    uninstallForm?.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || !isCurrent(revision) || !uninstallForm.elements?.namedItem('uninstallConfirmed')?.checked || !uninstaller) return;
      busy = true; uninstallForm.querySelector('button[type="submit"]').disabled = true;
      const show = text => { const status = root.querySelector?.('[data-install-status]'); if (status && isCurrent(revision)) status.textContent = text; };
      try {
        const plan = await uninstaller.inspect({ isCurrent: () => isCurrent(revision) });
        if (!isCurrent(revision)) return;
        if (plan.status !== 'ready') { busy = false; await refresh(plan.message); return; }
        const result = await uninstaller.uninstall({ plan, confirm: true, isCurrent: () => isCurrent(revision), onProgress: progress => show(typeof progress.message === 'string' ? progress.message : 'Desinstalando…') });
        if (!isCurrent(revision)) return;
        busy = false; await refresh(result.message);
      } catch { showError(); }
      finally { busy = false; }
    });
    const form = root.querySelector?.('[data-install-form]');
    const prefixField = form?.elements?.namedItem?.('listPrefix');
    const prefixError = form?.querySelector?.('[data-prefix-error]');
    const prefixPreview = form?.querySelector?.('[data-prefix-preview]');
    const submitButton = form?.querySelector?.('button[type="submit"]');
    const canSubmit = state.status === 'ready' || state.status === 'partial' && state.canResume === true;
    // Live validation and preview never touch SharePoint; the plan is re-read on commit.
    const checkPrefix = () => {
      if (!prefixField) return true;
      const value = prefixField.value ?? '';
      const valid = isValidListPrefix(value);
      if (prefixError) { prefixError.hidden = valid; prefixError.textContent = valid ? '' : `Prefixo inválido. ${PREFIX_RULE}`; }
      prefixField?.setAttribute?.('aria-invalid', valid ? 'false' : 'true');
      if (valid && prefixPreview) prefixPreview.innerHTML = previewItems(value);
      if (submitButton && !busy) submitButton.disabled = !valid || !canSubmit;
      return valid;
    };
    const readDraft = () => ({ listPrefix: prefixField?.value, adopt: state.adopt === true, siteName: form.elements.namedItem('siteName')?.value ?? '', siteDescription: form.elements.namedItem('siteDescription')?.value ?? '' });
    // Choosing an existing set adopts it (its prefix is fixed); "create from scratch" proposes a prefix with no lists.
    for (const radio of Array.from(form?.querySelectorAll?.('[name="listSource"]') ?? [])) radio.addEventListener?.('change', () => {
      if (busy || !isCurrent(revision) || radio.checked === false) return;
      if (radio.value) return refresh(undefined, { ...readDraft(), listPrefix: radio.value, adopt: true }).catch(showError);
      const used = new Set((state.existingSets ?? []).map(set => set.prefix));
      let candidate = DEFAULT_LIST_PREFIX;
      for (let index = 2; used.has(candidate) && index < 100; index++) candidate = `${DEFAULT_LIST_PREFIX}${index}`;
      return refresh(undefined, { ...readDraft(), listPrefix: candidate, adopt: false }).catch(showError);
    });
    prefixField?.addEventListener('input', checkPrefix);
    prefixField?.addEventListener('change', () => {
      if (busy || !isCurrent(revision) || !checkPrefix() || prefixField.readOnly || prefixField.value === (state.listPrefix ?? DEFAULT_LIST_PREFIX)) return;
      return refresh(undefined, readDraft()).catch(showError);
    });
    form?.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || !isCurrent(revision) || !form.elements?.namedItem('confirmed')?.checked || !checkPrefix()) return;
      const siteName = form.elements.namedItem('siteName')?.value;
      const siteDescription = form.elements.namedItem('siteDescription')?.value;
      const listPrefix = prefixField?.value;
      busy = true;
      progressController = startInstallationProgress(root, { isCurrent: () => isCurrent(revision) });
      const button = form.querySelector('button[type="submit"]');
      if (button) button.disabled = true;
      const installStatus = root.querySelector('[data-install-status]');
      if (installStatus) installStatus.textContent = 'Instalação em andamento. Verificando dependências; não feche nem recarregue a página…';
      try {
        const result = await service.install({ confirm: true, plan: state.plan, settings: { ...(state.settings ?? {}), siteName, siteDescription }, ...(listPrefix === undefined ? {} : { listPrefix }), ...(state.adopt === true ? { adopt: true } : {}), isCurrent: () => isCurrent(revision), onStage: stage => progressController.update(stage), onProgress(progress) {
          if (!isCurrent(revision)) return;
          progressController.update({ ...progress, message: `Lista ${progress.completed} de ${progress.total} verificada. Preparando a próxima etapa…` });
          const status = root.querySelector('[data-install-status]');
          if (status) status.textContent = typeof progress.message === 'string' ? progress.message : `Lista ${progress.completed} de ${progress.total} verificada. Instalando…`;
        } });
        if (!isCurrent(revision)) return;
        if (result.status === 'installed' && typeof onInstalled === 'function') { await transition(result.configuration); }
        else { progressController.stop(); busy = false; await refresh(result.message); }
      } catch { showError(); }
      finally { progressController?.stop(); busy = false; }
    });
  }
  function showError() {
    progressController?.stop();
    if (!active) return;
    const status = root.querySelector?.('[data-install-status]');
    if (status) status.textContent = 'Instalação interrompida. Verifique o diário e o destino; não há repetição automática.';
    else root.innerHTML = '<section class="spjoomla-loading" role="alert"><p>Não foi possível carregar o SPJOOMLA. Recarregue a página para verificar novamente. Nenhuma instalação foi iniciada automaticamente.</p></section>';
    const form = root.querySelector?.('[data-install-form]');
    if (form) form.querySelector('button[type="submit"]').disabled = true;
  }
  await refresh();
  return Object.freeze({ stop() { unload(); globalThis.removeEventListener?.('pagehide', unload); }, refresh });
}
