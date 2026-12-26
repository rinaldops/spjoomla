import { escapeHtml, safeUrl, sanitizeHtml } from '../../../../libraries/spjoomla/security/sanitize.js';
import { renderEmptyResult, renderPagination } from '../article/default.js';
import { renderBlog } from './blog.js';

const COLUMNS = [['title', 'Título'], ['publishUp', 'Data de publicação'], ['author', 'Autor']];

// Descrição da subcategoria só entra quando há conteúdo visível: texto que não
// seja só espaço/`&nbsp;` depois de tirar as tags, ou uma <img>. Sem isto o <li>
// permanece byte a byte igual ao markup anterior (0.17.35).
function subcategoryDescription(description) {
  const html = sanitizeHtml(description ?? '');
  if (!html) return '';
  const text = html.replace(/<[^>]*>/g, '');
  return /<img\b/i.test(html) || /\S/.test(text.replace(/&nbsp;/gi, '')) ? `<div class="subcategory-desc">${html}</div>` : '';
}

function renderSubcategories(children = [], categoryLink) {
  if (!children.length || !categoryLink) return '';
  return `<div class="cat-children"><h2>Subcategorias</h2><ul>${children.map(({ category, count }) => `<li><a href="${escapeHtml(categoryLink(category.alias))}">${escapeHtml(category.title)}</a>${count === undefined ? '' : ` <span class="badge" title="Artigos">${Number(count)}</span>`}${subcategoryDescription(category.description)}</li>`).join('')}</ul></div>`;
}

// Formulário "Filtrar por título" (0.17.39): sai depois das subcategorias e
// antes da lista em QUALQUER formato (blog, tabela) e também no Nenhum — o
// campo de filtro é independente da lista. Sem campos ocultos de
// configuração: o envio (form[data-mj-route]) gera só
// `#/category/<alias>?filter=...` e a página segue o item de menu.
function renderFilterForm({ filter = '', route }) {
  return `<form class="filter-form" data-mj-route="${escapeHtml(route)}" aria-label="Filtrar artigos"><label for="filter-search">Filtrar por título</label><input id="filter-search" name="filter" value="${escapeHtml(filter)}" maxlength="120" autocomplete="off"><button type="submit">Filtrar</button></form>`;
}

// tmpl/category/default.php: table sortable by links, filtered by title.
// A tabela só sai com articleList === 'table' (formato do item de menu).
function renderTable(vm, { listLink, timezone = 'America/Sao_Paulo', articleLink, sort = 'publishUp', direction = 'desc' }) {
  if (!vm.items?.length) return renderEmptyResult(vm, (page) => listLink({ page }));
  const head = COLUMNS.map(([key, label]) => {
    const active = sort === key;
    const next = active && direction === 'asc' ? 'desc' : 'asc';
    return `<th scope="col"${active ? ` aria-sort="${direction === 'asc' ? 'ascending' : 'descending'}"` : ''}><a href="${escapeHtml(listLink({ sort: key, dir: next }))}">${label}</a></th>`;
  }).join('');
  const date = (value) => { const parsed = new Date(value); if (!value || Number.isNaN(parsed.getTime())) return ''; try { return parsed.toLocaleDateString('pt-BR', { timeZone: timezone }); } catch { return parsed.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }); } };
  const rows = vm.items.map((article) => `<tr><td><a href="${escapeHtml(articleLink(article.alias))}">${escapeHtml(article.title)}</a></td><td>${escapeHtml(date(article.publishUp))}</td><td>${escapeHtml(String(article.authorAlias ?? '').trim() || article.author || '')}</td></tr>`).join('');
  return `<table class="category-table"><caption class="visually-hidden">Artigos da categoria</caption><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>${renderPagination(vm, (page) => listLink({ page }))}`;
}

export function renderCategory(viewModel = {}, options = {}) {
  const { articleList = '', showFilter, children, categoryLink, filter = '', route, onHeader, ...rest } = options;
  const category = viewModel.category ?? {};
  const categoryAlias = typeof category.alias === 'string' && category.alias.length ? ` data-mj-category-alias="${escapeHtml(category.alias)}"` : '';
  const image = category.image ? safeUrl(String(category.image)) : '#';
  const imageHtml = image === '#' ? '' : `<img src="${image}" alt="${escapeHtml(category.imageAlt ?? '')}" loading="lazy">`;
  // `descriptionInner` isola o conteúdo (imagem + HTML já sanitizado) do
  // invólucro `.category-desc`, para que o contrato aditivo abaixo (onHeader)
  // possa entregar exatamente o mesmo HTML sem a marcação de invólucro —
  // o template consumidor decide o próprio invólucro/classe.
  const descriptionInner = category.description ? `${imageHtml}${sanitizeHtml(category.description)}` : '';
  const description = category.description ? `<div class="category-desc">${descriptionInner}</div>` : '';
  const eyebrow = 'Categoria';
  const titleHtml = escapeHtml(category.title);
  /*
   * Contrato aditivo de cabeçalho estruturado (opt-in via `options.onHeader`,
   * SPJOOMLA/docs/TEMPLATES.md "Cabeçalho estruturado opcional"): quando o
   * template ativo declara suporte (`supportsStructuredHeader`), o host
   * passa este callback aqui. O renderer entrega os MESMOS dados que
   * inlinearia — título já escapado, rótulo fixo "Categoria" e a descrição
   * JÁ SANITIZADA (byte a byte o que `description` acima conteria, sem o
   * invólucro `<div class="category-desc">`) — e OMITE a marcação inline
   * (eyebrow/h1/descrição) do corpo retornado, para NUNCA duplicar o H1.
   * SEM `onHeader` (todo chamador hoje, e qualquer template sem o flag), o
   * comportamento é IDÊNTICO ao histórico: eyebrow/h1/descrição inline,
   * nada muda — compatibilidade dos templates existentes preservada.
   * O callback nunca pode derrubar o render (try/catch), mesma diretriz já
   * aplicada a outros callbacks de log/aviso deste pacote.
   */
  let headerMarkup = `<p class="eyebrow">${eyebrow}</p><h1>${titleHtml}</h1>${description}`;
  if (typeof onHeader === 'function') {
    try {
      onHeader(Object.freeze({ title: titleHtml, eyebrow, description: descriptionInner }));
      headerMarkup = '';
    } catch { /* Preserve the complete legacy header when delivery fails. */ }
  }
  // 0.17.39: sem lista (Nenhum) não sai blog, tabela, paginação nem mensagem de
  // vazio — só título, descrição e subcategorias (e o formulário, se ativo).
  const form = showFilter === true ? renderFilterForm({ filter, route }) : '';
  const items = articleList === 'table' ? renderTable(viewModel, rest)
    : articleList === 'blog' ? renderBlog(viewModel, rest) : '';
  return `<section class="category-page"${categoryAlias}>${headerMarkup}${renderSubcategories(children, categoryLink)}${form}${items}</section>`;
}
