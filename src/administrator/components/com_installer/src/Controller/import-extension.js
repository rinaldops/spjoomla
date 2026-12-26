import { beginInstallerBusy } from '../View/busy.js';

const TYPE_LABELS = Object.freeze({ Module: 'módulo', Component: 'componente', Template: 'template' });

function importMessage(result) {
  const items = Array.isArray(result.rows) && result.rows.length ? result.rows
    : [{ type: result.row?.type, title: result.row?.title, existing: result.existing === true }];
  if (items.length === 1) {
    const [item] = items;
    if (item.type === 'Template') {
      return item.existing ? `${item.title} já está instalado. Habilite e escolha o template em Templates.`
        : `${item.title} instalado. Habilite e escolha o template em Templates.`;
    }
    return item.existing ? `${item.title} já está instalada.` : `${item.title} instalada. Você pode habilitá-la na lista de extensões.`;
  }
  const label = item => `${item.title} (${TYPE_LABELS[item.type] ?? 'extensão'})`;
  const added = items.filter(item => !item.existing);
  const present = items.filter(item => item.existing);
  const parts = [added.length ? `${added.length} ${added.length === 1 ? 'item instalado' : 'itens instalados'}: ${added.map(label).join(', ')}.`
    : `Os ${items.length} itens já estavam instalados.`];
  if (added.length && present.length) parts.push(`Já instalados: ${present.map(label).join(', ')}.`);
  if (!added.length) parts.push(`${present.map(label).join(', ')}.`);
  if (added.some(item => item.type !== 'Template')) parts.push('Habilite as extensões na lista de extensões.');
  if (added.some(item => item.type === 'Template')) parts.push('Habilite e escolha o template em Templates.');
  return parts.join(' ');
}

export function loadExtensionImportPage({ service, documentRef, router, shell, isCurrent = () => true } = {}) {
  const link = path => router.link(path);
  const bodyHtml = service ? `<form class="admin-install" data-extension-import>
    <label for="extension-zip">Arquivo ZIP da extensão</label>
    <input id="extension-zip" name="archive" type="file" accept=".zip,application/zip" required>
    <p>Selecione o ZIP com um ou mais módulos, componentes ou templates SPJoomla de uma fonte confiável.</p>
    <button class="admin-btn" type="submit">Importar e instalar</button>
    <p data-extension-import-status role="status" aria-live="polite"></p>
  </form>` : '<p>A importação de ZIP está indisponível neste host.</p>';
  return {
    html: shell({ activeKey: 'extensionImport', pageTitle: 'Importar extensão', breadcrumbItems: [
      { label: 'Painel de controle', href: link('/') }, { label: 'Gerenciar extensões', href: link('/installer') }, { label: 'Importar extensão' }
    ], bodyHtml, link }),
    bind() {
      const form = documentRef.body.querySelector('[data-extension-import]');
      if (!service || !form) return;
      const input = form.querySelector('[name="archive"]');
      const button = form.querySelector('button[type="submit"]');
      const status = form.querySelector('[data-extension-import-status]');
      let busy = false;
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const file = input.files?.[0];
        if (!file || busy || button.disabled || !isCurrent()) return;
        if (!/\.zip$/i.test(file.name) || file.size > 20 * 1024 * 1024) {
          status.textContent = 'Selecione um arquivo ZIP de até 20 MiB.';
          return;
        }
        busy = true;
        const finish = beginInstallerBusy(form, status, 'Verificando e instalando a extensão…', { controls: [button, input] });
        try {
          const result = await service.install(new Uint8Array(await file.arrayBuffer()), { isCurrent });
          if (!isCurrent()) return;
          status.textContent = importMessage(result);
          form.reset();
        } catch (error) {
          if (isCurrent()) status.textContent = error.message || 'A importação falhou.';
        } finally { busy = false; finish(); }
      });
    }
  };
}
