import { escapeHtml } from '../../../../../libraries/spjoomla/security/sanitize.js';
import { MAX_EXTENSION_ROOTS } from '../../../../../libraries/spjoomla/application/joomla-host-config.js';
import { beginInstallerBusy } from '../View/busy.js';

export async function loadExtensionRootsPage({ service, documentRef, router, shell, isCurrent = () => true } = {}) {
  const link = path => router.link(path);
  const state = service ? await service.inspect({ isCurrent }) : { status: 'unavailable', message: 'Configuração de raízes não está disponível neste host.' };
  const available = state.status === 'ready';
  const roots = state.configuration?.joomlaDiscoveryRoots ?? [];
  const rows = roots.map(root => `<tr><td>${escapeHtml(root.id)}</td><td>${escapeHtml(root.baseUrl)}<br><small>Ordem de inclusão: ${escapeHtml(root.includedSeq ?? 'legada (anterior às raízes ordenadas; empate pela lista gravada)')}<br>SHA-256: ${escapeHtml(root.inventoryHash ?? '')}</small></td><td>${root.discover ? 'Incluída na descoberta' : 'Retida para revisão/rollback'}</td><td><form data-root-discovery="${escapeHtml(root.id)}"><input type="checkbox" name="confirmed" required aria-label="Confirmar mudança de descoberta da raiz ${escapeHtml(root.id)}"><button type="submit" class="admin-btn"${available && !state.overCapacity ? '' : ' disabled'}>${root.discover ? 'Ocultar da descoberta' : 'Incluir na descoberta'}</button></form></td></tr>`).join('');
  const bodyHtml = `<p>Raízes são aprovações de pacotes já copiados no site. Configurá-las não instala, habilita ou seleciona extensões/templates. Todas as revisões retidas contam no limite de ${MAX_EXTENSION_ROOTS} raízes.</p>
    <p role="status" aria-live="polite" data-roots-status>${escapeHtml(state.message ?? '')}</p>
    ${state.reconciliation ? `<div class="admin-install" data-root-reconciliation><p>O diário registra uma troca incompleta (${escapeHtml(state.reconciliation.stage)}). Reconciliar lê novamente o arquivo e o diário atuais; não repete uma escrita incerta nem apaga listas ou bibliotecas. Se outra alteração venceu, ela é preservada para revisão.</p><pre data-root-recovery>${escapeHtml(JSON.stringify({ roots: state.reconciliation.roots, beforeETag: state.reconciliation.before?.etag, writeState: state.reconciliation.writeState }))}</pre><button type="button" class="admin-btn" data-root-reconcile>Reconciliar estado atual</button></div>` : ''}
    ${roots.length ? `<div class="admin-table-wrap"><table class="admin-list"><caption>Raízes aprovadas (${roots.length}/${MAX_EXTENSION_ROOTS})</caption><thead><tr><th scope="col">ID</th><th scope="col">Pasta</th><th scope="col">Estado</th><th scope="col">Descoberta</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p>Nenhuma raiz configurada.</p>'}
    ${available ? `<form data-root-add class="admin-install"><label for="admin-root-config">host-config.json de um pacote imutável</label><textarea id="admin-root-config" name="configuration" rows="12" maxlength="262144" required spellcheck="false"></textarea>
      <p>Informe uma única raiz, hash do inventário e seus vínculos CSS por revisão. O inventário e os arquivos serão lidos e verificados antes de salvar. Ao atingir o limite, a raiz mais antiga será substituída automaticamente, com reconciliação das referências.</p>
      <label><input type="checkbox" name="confirmed" required> Confirmo a aprovação desta raiz e seus recursos, sem instalar extensões.</label>
      <button type="submit" class="admin-btn">Verificar e adicionar raiz</button></form>` : ''}
    <p>A aprovação da sexta raiz substitui a raiz aprovada primeiro, remove suas referências e recicla somente sua pasta; listas e bibliotecas não são apagadas. Se a lista estiver acima do limite, aprovar uma raiz nova reconcilia pelas mais antigas. As alterações de descoberta ficam bloqueadas até a reconciliação.</p>
    <p>Depois de salvar, recarregue a página para utilizar a nova configuração na descoberta e no site. O arquivo da instalação inicial não será alterado.</p>`;
  return {
    html: shell({ activeKey: 'extensionRoots', pageTitle: 'Raízes de extensões', breadcrumbItems: [{ label: 'Painel de controle', href: link('/') }, { label: 'Raízes de extensões' }], bodyHtml, link }),
    bind() {
      let busy = false, consumed = false;
      const root = documentRef.body;
      const report = message => { if (isCurrent()) { const node = root.querySelector('[data-roots-status]'); if (node) node.textContent = message; } };
      const bind = (form, operation) => form?.addEventListener('submit', async event => {
        event.preventDefault();
        if (!available || busy || consumed || !isCurrent() || form.querySelector('[name="confirmed"]')?.checked !== true) return;
        busy = true;
        consumed = true;
        const finish = beginInstallerBusy(root, root.querySelector('[data-roots-status]'), 'Verificando e salvando a configuração de raízes…');
        const button = form.querySelector('button[type="submit"]'); if (button) button.disabled = true;
        try {
          const result = await operation();
          if (!isCurrent()) return;
          report(result.message ?? 'Não foi possível confirmar a configuração.');
          // Keep the captured ETag invalidated after any attempt. Reopen this
          // route explicitly for a fresh snapshot; never repeat a write here.
        } catch { report('Operação interrompida. Verifique a configuração antes de tentar novamente; nenhuma escrita será repetida automaticamente.'); }
        finally { busy = false; finish(); availableForms().forEach(item => { const control = item.querySelector('button[type="submit"]'); if (control) control.disabled = true; }); }
      });
      const availableForms = () => Array.from(root.querySelectorAll?.('[data-root-add], [data-root-discovery]') ?? []);
      const reconcile = root.querySelector('[data-root-reconcile]');
      reconcile?.addEventListener('click', async () => {
        if (busy || consumed || !isCurrent() || typeof service.reconcile !== 'function') return;
        busy = true; consumed = true; reconcile.disabled = true;
        const finish = beginInstallerBusy(root, root.querySelector('[data-roots-status]'), 'Revalidando a configuração e o diário atuais…');
        try {
          const result = await service.reconcile({ confirm: true, isCurrent });
          report(result.message ?? 'Reconciliação não confirmada. Inspecione o estado atual.');
        } catch { report('Reconciliação interrompida sem repetição de escrita; leia o estado atual antes de continuar.'); }
        finally { busy = false; finish(); availableForms().forEach(item => { const control = item.querySelector('button[type="submit"]'); if (control) control.disabled = true; }); }
      });
      const add = root.querySelector('[data-root-add]');
      bind(add, async () => {
        const raw = add.querySelector('[name="configuration"]')?.value;
        if (typeof raw !== 'string' || raw.length > 262144) throw new TypeError('Configuração inválida.');
        return service.add({ confirm: true, input: JSON.parse(raw), expectedETag: state.etag, isCurrent });
      });
      root.querySelectorAll?.('[data-root-discovery]')?.forEach(form => {
        const id = form.dataset.rootDiscovery;
        const selected = roots.find(item => item.id === id);
        bind(form, () => service.setDiscover({ confirm: true, rootId: id, discover: !selected.discover, expectedETag: state.etag, isCurrent }));
      });
    }
  };
}
