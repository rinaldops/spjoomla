/*
 * Módulo `mod_org_tree` — organograma top-down (árvore descendente) a partir
 * de um gerente selecionado no painel.
 *
 * Fonte de dados: SharePoint REST PeopleManager `GetPropertiesFor`, lendo
 * DirectReports recursivamente até maxDepth ou maxPeople. A árvore é
 * SEMÂNTICA (ul/li aninhados, cada ramo com expandir/recolher acessível),
 * preservando as relações pai-filho — não nivela as pessoas.
 */

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

const BLOCKED_URL = /^(?:javascript|data|vbscript|file):/i;

/* Valida a URL e devolve TEXTO PURO (uma única etapa de escape: quem injeta
 * em HTML escapa uma vez, na borda). '#' quando não navegável. */
export function safeUrlText(value = '') {
  const url = String(value ?? '').trim();
  let parsed;
  try { parsed = new URL(url, 'https://spjoomla.invalid'); } catch { return '#'; }
  const protocol = parsed.protocol.toLowerCase();
  if (!url || BLOCKED_URL.test(url) || /[\u0000-\u0020\u007f]/.test(url) || parsed.username || parsed.password || url.startsWith('//') || url.includes('\\') || (!['http:', 'https:', 'mailto:'].includes(protocol) && !url.startsWith('/') && !url.startsWith('#'))) return '#';
  return url;
}

function isOn(value, defaultWhenMissing = true) {
  if (value === undefined || value === null || value === '') return defaultWhenMissing;
  return value === true || value === 1 || String(value) === '1';
}

function clampInt(value, { min, max, fallback }) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const int = Math.floor(number);
  return Math.max(min, Math.min(max, int));
}

/* Expansão VISUAL, independente dos limites de carregamento. Valores
 * ausentes, vazios, fracionários ou fora de 0..10 usam o padrão 1. */
export function normalizeExpandedLevels(value) {
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === '') return 1;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 10 ? number : 1;
}

export function normalizeOrientation(value) {
  return value === 'horizontal' ? 'horizontal' : 'vertical';
}

export function orgTreeLayout(options = {}) {
  const integer = (value, min, max, fallback) => {
    if (!['number', 'string'].includes(typeof value) || String(value).trim() === '') return fallback;
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  };
  return { columns: integer(options.columns, 1, 6, 3), columnWidth: integer(options.columnWidth, 140, 600, 260), gap: integer(options.gap, 0, 80, 16) };
}

export function zoomPercent(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(25, Math.min(200, n)) : 100;
}

/* Camera: independent external viewport, intrinsic drawing, stage-only transform. */
export function bindOrgTreeCanvas(element) {
  const viewport = element.querySelector('[data-role="viewport"]');
  const canvas = element.querySelector('[data-role="canvas"]');
  const output = element.querySelector('[data-role="zoom-status"]');
  let percent = 100;
  let fitting = false;
  let x = 0;
  let y = 12;
  let initialized = false;
  let previousWidth = 0;
  let cameraTouched = false;
  let disposed = false;
  let drag = null;
  let hovered = false;
  let space = false;
  const ownerWindow = element.ownerDocument?.defaultView ?? globalThis;
  const paint = () => {
    if (!canvas || disposed) return;
    canvas.style.transform = `translate(${x}px, ${y}px) scale(${percent / 100})`;
    if (output) output.textContent = `${Math.round(percent)}%`;
    for (const button of element.querySelectorAll?.('[data-org-action]') ?? []) {
      const action = button.getAttribute('data-org-action');
      if (action === 'zoom-in') button.disabled = percent >= 200;
      if (action === 'zoom-out') button.disabled = percent <= 25;
      if (action === 'fit' || action === 'reset') button.setAttribute('aria-pressed', String(action === 'fit' ? fitting : !fitting && percent === 100));
    }
  };
  const zoomAt = (next, anchorX = viewport.clientWidth / 2, anchorY = viewport.clientHeight / 2) => {
    const ratio = next / percent;
    x = anchorX - (anchorX - x) * ratio;
    y = anchorY - (anchorY - y) * ratio;
    percent = next;
  };
  const measure = () => {
    if (!viewport || !canvas || disposed) return;
    const width = Math.max(canvas.offsetWidth || 0, canvas.scrollWidth || 0);
    if (width > 0 && (!initialized || fitting || (!cameraTouched && width !== previousWidth))) {
      // Fit may go below manual 25% to show a large tree on a narrow screen.
      if (fitting) percent = Math.min(200, Math.max(1, viewport.clientWidth - 24) / width * 100);
      x = (viewport.clientWidth - width * percent / 100) / 2;
      y = 12;
      initialized = true;
    }
    previousWidth = width;
    paint();
  };
  const onClick = (event) => {
    const button = event.target?.closest?.('[data-org-action]');
    if (!button || !element.contains?.(button)) return;
    const action = button.getAttribute('data-org-action');
    if (action === 'expand-all' || action === 'collapse-all') {
      const expanded = action === 'expand-all';
      for (const toggle of element.querySelectorAll?.('[data-mj-org-tree-action="toggle"]') ?? []) {
        const item = toggle.closest('.mod-mj-org-tree__item');
        const branch = item?.querySelector(':scope > .mod-mj-org-tree__branch');
        if (!branch) continue;
        setBranchExpanded(toggle, branch, expanded);
      }
    } else {
      cameraTouched = true;
      fitting = action === 'fit';
      if (action === 'zoom-in') zoomAt(zoomPercent(percent + 25));
      if (action === 'zoom-out') zoomAt(zoomPercent(percent - 25));
      if (action === 'reset') { percent = 100; initialized = false; cameraTouched = false; }
    }
    measure();
  };
  const interactive = (target) => target?.closest?.('a,button,input,select,textarea,label,[contenteditable],.mod-mj-org-tree__card,.mod-mj-org-tree__group-heading');
  const control = (target) => target?.closest?.('a,button,input,select,textarea,label,[contenteditable],[role="button"],[role="textbox"]');
  const endDrag = (event) => {
    if (!drag || (event && event.pointerId !== drag.id)) return;
    const id = drag.id;
    drag = null;
    viewport.classList?.remove('mod-mj-org-tree__viewport--panning');
    if (viewport.hasPointerCapture?.(id)) viewport.releasePointerCapture(id);
  };
  const onPointerDown = (event) => {
    if (!space || disposed || drag || event.isPrimary === false || (event.button !== undefined && event.button !== 0) || interactive(event.target)) return;
    fitting = false;
    cameraTouched = true;
    drag = { id: event.pointerId, clientX: event.clientX, clientY: event.clientY, x, y };
    viewport.setPointerCapture?.(event.pointerId);
    viewport.focus?.({ preventScroll: true });
  };
  const onPointerMove = (event) => {
    if (!space || !drag || event.pointerId !== drag.id) return;
    x = drag.x + event.clientX - drag.clientX;
    y = drag.y + event.clientY - drag.clientY;
    if (Math.abs(x - drag.x) + Math.abs(y - drag.y) > 3) {
      viewport.classList?.add('mod-mj-org-tree__viewport--panning');
      event.preventDefault();
    }
    paint();
  };
  const onKeyDown = (event) => {
    if (event.target !== viewport) return;
    const step = event.shiftKey ? 160 : 40;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (!moves[event.key]) return;
    event.preventDefault();
    fitting = false;
    cameraTouched = true;
    x += moves[event.key][0];
    y += moves[event.key][1];
    paint();
  };
  const releaseSpace = () => {
    space = false;
    endDrag();
    viewport?.classList?.remove('mod-mj-org-tree__viewport--space');
  };
  const isSpace = (event) => event.code === 'Space' || event.key === ' ';
  const onSpaceDown = (event) => {
    const active = element.ownerDocument?.activeElement;
    if (!viewport || disposed || !isSpace(event) || event.altKey || event.ctrlKey || event.metaKey || control(event.target) || control(active)) return;
    if (!hovered && active !== viewport && event.target !== viewport) return;
    space = true;
    viewport.classList?.add('mod-mj-org-tree__viewport--space');
    event.preventDefault();
  };
  const onSpaceUp = (event) => { if (isSpace(event)) releaseSpace(); };
  const onWheel = (event) => {
    if (!space || disposed || control(event.target) || control(element.ownerDocument?.activeElement)) return;
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
    if (!Number.isFinite(pixels) || !pixels) return;
    event.preventDefault();
    fitting = false;
    cameraTouched = true;
    const bounds = viewport.getBoundingClientRect();
    // Clamp the current fit scale first: manual zoom always starts at 25%,
    // including when Fit has shown a very large drawing below that scale.
    const base = zoomPercent(percent);
    const next = zoomPercent(base * Math.exp(-Math.max(-100, Math.min(100, pixels)) * 0.002));
    zoomAt(next, event.clientX - bounds.left, event.clientY - bounds.top);
    paint();
  };
  const listeners = { pointerenter: () => { hovered = true; }, pointerleave: () => { hovered = false; releaseSpace(); }, blur: releaseSpace, pointerdown: onPointerDown, pointermove: onPointerMove, pointerup: endDrag, pointercancel: endDrag, lostpointercapture: endDrag, keydown: onKeyDown, wheel: onWheel };
  // Explicit non-passive listener only consumes wheel with the modifier.
  for (const [type, handler] of Object.entries(listeners)) viewport?.addEventListener(type, handler, type === 'wheel' ? { passive: false } : undefined);
  ownerWindow.addEventListener?.('keydown', onSpaceDown);
  ownerWindow.addEventListener?.('keyup', onSpaceUp);
  ownerWindow.addEventListener?.('blur', releaseSpace);
  element.addEventListener('click', onClick);
  const observer = typeof globalThis.ResizeObserver === 'function' && viewport && canvas ? new ResizeObserver(measure) : null;
  observer?.observe(viewport);
  observer?.observe(canvas);
  measure();
  return { measure, dispose() {
    releaseSpace();
    disposed = true;
    observer?.disconnect();
    element.removeEventListener('click', onClick);
    for (const [type, handler] of Object.entries(listeners)) viewport?.removeEventListener(type, handler);
    ownerWindow.removeEventListener?.('keydown', onSpaceDown);
    ownerWindow.removeEventListener?.('keyup', onSpaceUp);
    ownerWindow.removeEventListener?.('blur', releaseSpace);
  } };
}

function setBranchExpanded(button, branch, expanded) {
  button.setAttribute('aria-expanded', String(expanded));
  button.setAttribute('aria-label', `${expanded ? 'Recolher' : 'Expandir'} ramo de ${button.getAttribute('data-person-name') ?? ''}`);
  button.classList.toggle('mod-mj-org-tree__toggle--collapsed', !expanded);
  branch.classList.toggle('mod-mj-org-tree__branch--collapsed', !expanded);
  branch.hidden = !expanded;
}

export function initialsFrom(name) {
  return String(name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || '?';
}

export function profileProps(properties) {
  const map = {};
  for (const item of Array.isArray(properties) ? properties : []) {
    if (item && item.Key !== undefined && map[item.Key] === undefined) map[item.Key] = item.Value;
  }
  return map;
}

/* Terminação case-insensitive: o REST/PeopleManager devolve chaves com
 * caixa variável por tenant (PictureURL, PictureUrl, …). */
function pick(source, names) {
  for (const name of names) {
    const wanted = name.toLowerCase();
    for (const key of Object.keys(source)) {
      if (key.toLowerCase() === wanted) return source[key];
    }
  }
  return undefined;
}

export function mapProfile(payload, propsMap) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const props = propsMap ?? profileProps(source.UserProfileProperties);
  return {
    account: String(source.AccountName ?? '').trim(),
    displayName: String(pick(source, ['DisplayName']) ?? props.DisplayName ?? '').trim(),
    title: String(pick(source, ['Title']) ?? props.Title ?? '').trim(),
    email: String(pick(source, ['Email', 'WorkEmail']) ?? props.Email ?? props.WorkEmail ?? '').trim(),
    pictureUrl: String(pick(source, ['PictureUrl']) ?? props.PictureUrl ?? props['PictureURL'] ?? props.pictureUrl ?? '').trim(),
    profileUrl: String(pick(source, ['PersonalUrl', 'UserUrl']) ?? props.PersonalUrl ?? props.Url ?? '').trim(),
    directReports: (Array.isArray(source.DirectReports) ? source.DirectReports : []).map((account) => String(account))
  };
}

export function personPhotoUrl(webUrl, person, options = {}) {
  if (options.showPhotos === false) return '';
  /* Texto PURO: quem injeta em src escapa UMA vez (nada de &amp;amp;). */
  if (person.pictureUrl) {
    const photo = safeUrlText(person.pictureUrl);
    return photo === '#' ? '' : photo;
  }
  const account = person.email || person.account;
  if (!account) return '';
  const base = String(webUrl ?? '/').replace(/\/$/, '') || '';
  return `${base}/_layouts/15/userphoto.aspx?size=M&accountname=${encodeURIComponent(account)}`;
}

export function cardHtml(person, webUrl, options = {}) {
  const photoUrl = personPhotoUrl(webUrl, person, options);
  const photo = photoUrl
    ? `<img class="mod-mj-org-tree__photo" src="${escapeHtml(photoUrl)}" alt="${escapeHtml(person.displayName)}" data-role="photo" loading="lazy" />`
    : `<span class="mod-mj-org-tree__photo mod-mj-org-tree__photo--initials" aria-hidden="true">${escapeHtml(initialsFrom(person.displayName))}</span>`;
  const body = `${photo}
    <span class="mod-mj-org-tree__info">
      <span class="mod-mj-org-tree__name">${escapeHtml(person.displayName)}</span>
      ${person.title ? `<span class="mod-mj-org-tree__job">${escapeHtml(person.title)}</span>` : ''}
    </span>`;
  /* Mesma aba (pedido do usuário): card navega ao perfil SEM target=_blank. */
  const href = person.profileUrl ? safeUrlText(person.profileUrl) : '';
  return href && href !== '#'
    ? `<a class="mod-mj-org-tree__card" href="${escapeHtml(href)}">${body}</a>`
    : `<div class="mod-mj-org-tree__card">${body}</div>`;
}

/* Chave de conta case-insensitive, para ciclos e duplicidades. */
export function accountKey(account) {
  return String(account ?? '').trim().toLowerCase();
}

const MEMBERSHIP_CLAIM = /^i:0(?:\.0|#)\.f\|membership\|(.+)$/i;

/* Identidade de REQUISIÇÃO: preserva o texto original da conta. O tenant
 * real resolve `GetPropertiesFor` com o CLAIM membership cru — o e-mail
 * sozinho devolve HTTP 200 com `odata.null` (perfil ausente). Claim NUNCA é
 * desmontado antes de pedir; identidades diferentes não são misturadas. */
export function normalizeAccount(value) {
  return String(value ?? '').trim();
}

/* Claim membership a partir de um e-mail: forma de BUSCA preferida quando
 * o painel só tem o e-mail. Só deriva de texto com cara de e-mail (com @,
 * sem |) — outros formatos de conta NÃO são convertidos (misturaria
 * identidades). Devolve '' quando não há como montar. */
export function membershipClaim(account) {
  const text = String(account ?? '').trim();
  if (!text || text.includes('|') || !text.includes('@')) return '';
  if (MEMBERSHIP_CLAIM.test(text)) return text;
  return `i:0#.f|membership|${text}`;
}

/* Chave CANÔNICA: case-insensitive + alias membership resolvido. SÓ para
 * comparação/dedupe (ciclos, fila, indexação de perfis) — NUNCA para
 * montar a conta da requisição. */
export function canonicalKey(account) {
  const raw = String(account ?? '').trim();
  if (!raw) return '';
  const claim = MEMBERSHIP_CLAIM.exec(raw);
  return accountKey(claim ? claim[1] : raw);
}

/* Formas de pedido de um perfil, na ordem: (1) CLAIM como chegou — forma
 * única, sem reescrever; (2) raiz configurada por E-MAIL: o claim membership
 * derivado é a forma PRINCIPAL (o tenant real resolve pelo claim) e o
 * e-mail digitado é a reserva controlada; (3) qualquer outra conta é pedida
 * como está. A primeira forma que devolve um perfil com nome vence; nunca
 * se misturam identidades diferentes. */
export function accountRequestForms(rootAccount) {
  const raw = String(rootAccount ?? '').trim();
  if (!raw) return [];
  if (MEMBERSHIP_CLAIM.test(raw)) return [raw];
  const claim = membershipClaim(raw);
  if (claim) return [claim, raw];
  return [raw];
}

export function normalizeRoot(value) {
  const list = Array.isArray(value) ? value : [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const normalized = normalizeAccount(item);
    if (normalized) return normalized;
  }
  return '';
}

export function renderOrgTree(context = {}) {
  const settings = context.settings ?? {};
  const title = String(settings.title ?? 'Organograma').trim();
  const rootAccount = normalizeRoot(settings.root);
  const showPhotos = isOn(settings.showPhotos);
  const titleMarkup = title ? `<h2 class="mod-mj-org-tree__title">${escapeHtml(title)}</h2>` : '';
  const maxDepth = clampInt(settings.maxDepth, { min: 1, max: 10, fallback: 6 });
  const maxPeople = clampInt(settings.maxPeople, { min: 10, max: 400, fallback: 200 });
  const expandedLevels = normalizeExpandedLevels(settings.expandedLevels);
  const orientation = normalizeOrientation(settings.orientation);
  const layout = orgTreeLayout(settings);
  const body = rootAccount
    ? '<p class="mod-mj-org-tree__loading" role="status">Carregando…</p>'
    : '<p class="mod-mj-org-tree__empty" role="note">Escolha um gerente (raiz) para montar o organograma.</p>';
  /* A raiz viaja em ATRIBUTO escapado (não em JSON cru dentro de <script>:
   * texto de script no host pode ser escapado de novo e quebrar o JSON.parse).
   * Dentro da seção, `div.mod-org-tree` é a classe raiz da convenção do
   * manifesto (mod_org_tree) que prefixa as regras de botão no CSS
   * (scripts/padrao-modulos-check.mjs); a família visual continua sendo
   * mod-mj-org-tree na seção. */
  return `<section class="mod-mj-org-tree mod-mj-org-tree--${orientation}" data-mj-module="mod_mj_org_tree" data-show-photos="${showPhotos ? '1' : '0'}" data-max-depth="${maxDepth}" data-max-people="${maxPeople}" data-expanded-levels="${expandedLevels}" data-orientation="${orientation}" data-columns="${layout.columns}" data-column-width="${layout.columnWidth}" data-gap="${layout.gap}">
    ${titleMarkup}
    <div class="mod-org-tree">
      <div class="mod-mj-org-tree__toolbar" role="group" aria-label="Controles do organograma">
        ${[['zoom-out', 'Diminuir zoom'], ['zoom-in', 'Aumentar zoom'], ['reset', '100%'], ['fit', 'Ajustar largura'], ['expand-all', 'Expandir tudo'], ['collapse-all', 'Recolher tudo']].map(([action, label]) => `<button type="button" data-org-action="${action}">${label}</button>`).join('')}
        <output data-role="zoom-status" aria-live="polite">100%</output>
      </div>
      <div class="mod-mj-org-tree__viewport" data-role="viewport" tabindex="0" role="region" aria-label="Organograma — segure Espaço e arraste o fundo para mover; Espaço e roda para zoom; com foco, use as setas. Em telas de toque, role a página e use os botões de zoom."><div class="mod-mj-org-tree__spacer" data-role="spacer"><div class="mod-mj-org-tree__canvas" data-role="canvas"><div class="mod-mj-org-tree__content" data-role="content">
        ${body}
      </div></div></div></div>
      <span class="mod-mj-org-tree__data" data-role="root" data-root-account="${escapeHtml(rootAccount)}" hidden aria-hidden="true"></span>
    </div>
  </section>`;
}

function fetchJson(url, signal) {
  return fetch(url, {
    headers: { Accept: 'application/json;odata=nometadata' },
    credentials: 'same-origin',
    signal
  }).then((response) => {
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  });
}

function errorHtml() {
  return '<p class="mod-mj-org-tree__error" role="alert">Não foi possível montar o organograma agora.</p>';
}

/* Nota específica quando a árvore foi truncada: nunca fingir completa. */
export function truncationNoteHtml(reasons) {
  const parts = [];
  if (reasons.has('maxPeople')) parts.push('limite de pessoas');
  if (reasons.has('maxDepth')) parts.push('profundidade máxima');
  if (reasons.has('maxRequests')) parts.push('limite de requisições');
  if (reasons.has('serviceUnavailable')) parts.push('indisponibilidade temporária do serviço (HTTP 429/503; tente novamente mais tarde)');
  const reasonText = parts.join(' e ');
  return reasonText
    ? `<p class="mod-mj-org-tree__note" role="note">Organograma incompleto: alguns ramos pararam por ${escapeHtml(reasonText)}. Aumente os limites ou escolha uma raiz mais baixa.</p>`
    : '';
}

const siblingCollator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
const compareText = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const isManager = (profile) => Array.isArray(profile.directReports) && profile.directReports.length > 0;

/* Gerente = evidência hierárquica do REST, mesmo se os subordinados não
 * carregaram (erro/limite). Title é cargo livre, não um indicador gerencial.
 * Desempates por nome exato e conta tornam a ordem independente da entrada. */
function compareSiblings(left, right) {
  const a = left.profile;
  const b = right.profile;
  const aManager = isManager(a);
  const bManager = isManager(b);
  const aAccount = canonicalKey(a.account);
  const bAccount = canonicalKey(b.account);
  return Number(bManager) - Number(aManager)
    || siblingCollator.compare(a.displayName, b.displayName)
    || compareText(a.displayName, b.displayName)
    || siblingCollator.compare(aAccount, bAccount)
    || compareText(aAccount, bAccount)
    || compareText(String(a.account ?? ''), String(b.account ?? ''));
}

/*
 * buildTree: árvore REAL (nós aninhados) a partir dos perfis conhecidos,
 * com contas case-insensitive. Ciclos (descendente apontando de volta para
 * um ancestral) cortam o ramo sem duplicar a pessoa; filhos sem perfil
 * contam como missing. Devolve { tree, truncated, missing }.
 */
export function buildTree(rootProfile, byAccount, { maxDepth, maxPeople } = {}) {
  const profiles = byAccount instanceof Map ? byAccount : new Map(byAccount ?? []);
  const depthLimit = Number.isInteger(maxDepth) && maxDepth >= 1 ? maxDepth : 6;
  let remaining = Number.isInteger(maxPeople) && maxPeople >= 0 ? maxPeople - 1 : Infinity;
  const truncated = new Set();
  const missing = [];
  const included = new Set([canonicalKey(rootProfile?.account)]);

  if (!rootProfile || !rootProfile.displayName) return { tree: null, truncated, missing };

  const buildNode = (profile, depth, ancestry) => {
    const node = { profile, children: [] };
    const reports = Array.isArray(profile.directReports) ? profile.directReports : [];
    if (!reports.length) return node;
    if (depth + 1 >= depthLimit) { truncated.add('maxDepth'); return node; }
    for (const childAccount of reports) {
      const childKey = canonicalKey(childAccount);
      if (!childKey) continue;
      /* Ciclo case-insensitive: o ramo para aqui, sem duplicar nem recursar. */
      if (ancestry.has(childKey) || included.has(childKey)) continue;
      if (remaining <= 0) { truncated.add('maxPeople'); break; }
      const child = profiles.get(childKey) ?? null;
      if (!child || !child.displayName) { if (!missing.includes(childKey)) missing.push(childKey); continue; }
      remaining -= 1;
      included.add(childKey);
      node.children.push(buildNode(child, depth + 1, new Set([...ancestry, canonicalKey(profile.account)])));
    }
    /* Só ordena irmãos já admitidos: preserva relações, dedupe e limites,
     * sem depender da ordem do REST, das requisições ou do DOM anterior. */
    node.children.sort(compareSiblings);
    return node;
  };

  return { tree: buildNode(rootProfile, 0, new Set([canonicalKey(rootProfile.account)])), truncated, missing };
}

export function treeStats(tree) {
  let total = 0;
  let branches = 0;
  const walk = (node) => {
    total += 1;
    if (node.children.length) branches += 1;
    for (const child of node.children) walk(child);
  };
  if (tree) walk(tree);
  return { total, branches };
}

/*
 * orgTreeHtml: árvore SEMÂNTICA conectada — um <ul class="__tree"> na raiz,
 * <li class="__item"> por pessoa e um <ul class="__branch"> aninhado por
 * ramo (herdando a relação pai-filho no DOM). Cada ramo ganha um <button>
 * com aria-expanded/aria-controls apontando para o sub-<ul>. Renderizado
 * com depth < expandedLevels (padrão 1): a raiz abre seus diretos, sem
 * descartar os descendentes carregados nos ramos inicialmente recolhidos.
 *
 * `options.idPrefix` (texto, opcional) qualifica os ids do ramo: o bind
 * enumera as instâncias da página (prefixo único determinístico, sem
 * aleatoriedade) para que duas instâncias nunca emitam o mesmo id —
 * cada aria-controls resolve o sub-<ul> local à instância.
 */
export function orgTreeHtml(tree, webUrl, options = {}) {
  if (!tree) return '';
  const prefix = String(options.idPrefix ?? '').replace(/[^a-z0-9-]/gi, '');
  const idFor = (index) => prefix
    ? `mod-mj-org-tree-${prefix}-list-${index}`
    : `mod-mj-org-tree-list-${index}`;
  let nodeIndex = 0;
  const expandedLevels = normalizeExpandedLevels(options.expandedLevels);
  const layout = orgTreeLayout(options);
  const renderNode = (node, depth = 0, startsEmployees = false) => {
    const index = nodeIndex++;
    const hasChildren = node.children.length > 0;
    const listId = idFor(index);
    const expanded = depth < expandedLevels;
    // Ordered managers consume complete grid rows, including unloaded reports.
    // Only the first employee restarts at column 1: no artificial grid cells
    // or extra row when the manager count is a multiple of the column count.
    const firstEmployee = node.children.findIndex((child) => !isManager(child.profile));
    const toggle = hasChildren
      ? `<button type="button" class="mod-mj-org-tree__toggle${expanded ? '' : ' mod-mj-org-tree__toggle--collapsed'}" aria-expanded="${expanded}" aria-controls="${listId}" data-mj-org-tree-action="toggle" data-person-name="${escapeHtml(node.profile.displayName)}" aria-label="${expanded ? 'Recolher' : 'Expandir'} ramo de ${escapeHtml(node.profile.displayName)}"><span class="mod-mj-org-tree__toggle-icon" aria-hidden="true">▾</span></button>`
      : '<span class="mod-mj-org-tree__toggle mod-mj-org-tree__toggle--leaf" aria-hidden="true"></span>';
    const branch = hasChildren
      ? `<div class="mod-mj-org-tree__group mod-mj-org-tree__branch${expanded ? '' : ' mod-mj-org-tree__branch--collapsed'}" id="${listId}" role="group" aria-labelledby="${listId}-heading"${expanded ? '' : ' hidden'}><h3 class="mod-mj-org-tree__group-heading" id="${listId}-heading">Pessoas que se reportam a ${escapeHtml(node.profile.displayName)} <span class="mod-mj-org-tree__count">(${node.children.length})</span></h3><ul class="mod-mj-org-tree__reports" style="grid-template-columns:repeat(${layout.columns},minmax(${layout.columnWidth}px,max-content));gap:${layout.gap}px">${node.children.map((child, childIndex) => renderNode(child, depth + 1, firstEmployee > 0 && childIndex === firstEmployee)).join('')}</ul></div>`
      : '';
    return `<li class="mod-mj-org-tree__item${hasChildren ? ' mod-mj-org-tree__item--branch' : ''}${startsEmployees ? ' mod-mj-org-tree__item--employees-start' : ''}"><div class="mod-mj-org-tree__node" style="width:${layout.columnWidth}px">${cardHtml(node.profile, webUrl, options)}${toggle}</div>${branch}</li>`;
  };
  return `<ul class="mod-mj-org-tree__tree mod-mj-org-tree__tree--${normalizeOrientation(options.orientation)}">${renderNode(tree)}</ul>`;
}

/*
 * Compat buildLevels (formato antigo de "níveis" achatados): quem consumia
 * continua funcionando, agora DERIVADO da árvore real — mesmas pessoas e
 * mesmas relações, agrupadas por profundidade.
 */
export function buildLevels(rootProfile, byAccount, { maxDepth, maxPeople } = {}) {
  const { tree } = buildTree(rootProfile, byAccount, { maxDepth, maxPeople });
  if (!tree) return [];
  const levels = [];
  let frontier = [tree];
  while (frontier.length) {
    levels.push(frontier.map((node) => node.profile));
    frontier = frontier.flatMap((node) => node.children);
  }
  return levels;
}

export function photoFallbackHandler() {
  return (event) => {
    const img = event.target;
    if (!img || img.getAttribute('data-role') !== 'photo') return;
    const card = img.closest('.mod-mj-org-tree__card');
    if (!card) return;
    const fallback = card.ownerDocument.createElement('span');
    fallback.className = 'mod-mj-org-tree__photo mod-mj-org-tree__photo--initials';
    fallback.setAttribute('aria-hidden', 'true');
    const name = card.querySelector('.mod-mj-org-tree__name');
    fallback.textContent = initialsFrom(name ? name.textContent : '');
    img.replaceWith(fallback);
  };
}

/* Each admitted identity needs at most two HTTP requests: primary claim and
 * an odata.null fallback. Bound load with concurrency, not a ceiling smaller
 * than the requested population. No automatic retries on throttling. */
export function requestBudget(maxPeople) {
  const people = clampInt(maxPeople, { min: 10, max: 400, fallback: 200 });
  return people * 2;
}

const MAX_CONCURRENCY = 4;

/* Pool de concorrência limitada: executa as tarefas em janelas de `limit`
 * simultâneas, resolvendo com a lista de resultados na ordem original. */
export function runPool(tasks, { limit = MAX_CONCURRENCY } = {}) {
  return new Promise((resolve, reject) => {
    const results = new Array(tasks.length);
    let cursor = 0;
    let active = 0;
    let settled = false;
    const finish = () => { if (!settled && cursor >= tasks.length && active === 0) { settled = true; resolve(results); } };
    const fail = (error) => { if (!settled) { settled = true; reject(error); } };
    const launch = () => {
      if (settled) return;
      if (cursor >= tasks.length) { finish(); return; }
      const index = cursor++;
      active += 1;
      Promise.resolve()
        .then(() => tasks[index]())
        .then((result) => {
          results[index] = result;
          active -= 1;
          if (!settled) launch();
          finish();
        })
        .catch((error) => { active -= 1; fail(error); });
    };
    const windows = Math.max(1, Math.min(limit, tasks.length));
    for (let i = 0; i < windows; i += 1) launch();
    if (!tasks.length) finish();
  });
}

export function bindOrgTree(root, context = {}) {
  const webUrl = context.webUrl || '/';
  const cleanups = [];
  if (webUrl === '/') return () => { for (const cleanup of cleanups) cleanup(); };
  const instances = root.querySelectorAll('[data-mj-module="mod_mj_org_tree"]');
  const base = webUrl.replace(/\/$/, '');
  /* Instâncias enumeradas em ordem: cada uma pinta com um prefixo de id
   * PRÓPRIO (determinístico, sem aleatoriedade) para que os ids de ramo e
   * os aria-controls nunca colidam entre duas instâncias na mesma página. */
  let instanceIndex = 0;
  for (const element of instances) {
    const instanceId = `i${instanceIndex}`;
    instanceIndex += 1;
    const controller = new AbortController();
    cleanups.push(() => controller.abort());
    const showPhotos = (element.getAttribute('data-show-photos') ?? '1') !== '0';
    const maxDepth = clampInt(element.getAttribute('data-max-depth'), { min: 1, max: 10, fallback: 6 });
    const maxPeople = clampInt(element.getAttribute('data-max-people'), { min: 10, max: 400, fallback: 200 });
    const expandedLevels = normalizeExpandedLevels(element.getAttribute('data-expanded-levels'));
    const orientation = normalizeOrientation(element.getAttribute('data-orientation'));
    const layout = orgTreeLayout({ columns: element.getAttribute('data-columns'), columnWidth: element.getAttribute('data-column-width'), gap: element.getAttribute('data-gap') });
    const canvasBinding = bindOrgTreeCanvas(element);
    cleanups.push(() => canvasBinding.dispose());
    const maxRequests = requestBudget(maxPeople);
    const onPhotoError = photoFallbackHandler();
    element.addEventListener('error', onPhotoError, true);
    cleanups.push(() => element.removeEventListener('error', onPhotoError, true));

    const content = element.querySelector('[data-role="content"]');
    const rootTag = element.querySelector('[data-role="root"]');
    const rootAccount = normalizeAccount(rootTag ? rootTag.getAttribute('data-root-account') : '');
    if (!content || !rootAccount) continue;

    /* Expansão/recolhimento por ramo (delegado na instância): o botão
     * __toggle alterna o sub-<ul> irmão, o próprio aria-expanded e a
     * classe de estado --collapsed (fotografada pelo CSS). */
    const onToggle = (event) => {
      const button = event && event.target && event.target.closest
        ? event.target.closest('[data-mj-org-tree-action="toggle"]') : null;
      if (!button) return;
      const item = button.parentElement?.closest?.('.mod-mj-org-tree__item') ?? button.parentElement;
      const branch = item ? item.querySelector(':scope > .mod-mj-org-tree__branch') : null;
      if (!branch) return;
      const expanded = button.getAttribute('aria-expanded') !== 'false';
      setBranchExpanded(button, branch, !expanded);
      canvasBinding.measure();
    };
    element.addEventListener('click', onToggle);
    cleanups.push(() => element.removeEventListener('click', onToggle));

    const urlFor = (account) => `${base}/_api/SP.UserProfiles.PeopleManager/GetPropertiesFor(accountName=@v)?@v='${encodeURIComponent(account).replace(/'/g, "''")}'`;
    const profiles = new Map();

    /*
     * Busca BFS em janelas com concorrência limitada (runPool) e teto de
     * requisições por instância (requestBudget/maxRequests). A CONTA CHEGA
     * COMO ESTÁ (claim membership do painel/REST) e é PEDIDA assim: o
     * tenant real resolve `GetPropertiesFor` pelo claim cru — e-mail sozinho
     * devolve HTTP 200 com odata.null (perfil ausente). canonicalKey só
     * compara/dedupe (fila, ciclos, indexação); NUNCA monta a conta do
     * pedido. Para uma raiz configurada por e-mail, o claim membership
     * derivado é a forma PRINCIPAL e o e-mail é reserva controlada.
     * odata.null = perfil ausente NAQUELA forma: cai para a próxima forma
     * da MESMA identidade (sem misturar pessoas); erro de transporte = a
     * pessoa não desce, sem apagar a árvore; raiz sem perfil em nenhuma
     * forma = erro geral.
     */
    const work = async () => {
      let requests = 0;
      let requestsExhausted = false;
      let peopleExhausted = false;
      let serviceUnavailable = false;
      const queue = [{ account: rootAccount, depth: 0 }];
      const queued = new Set([canonicalKey(rootAccount)]);

      const fetchProfile = async (account) => {
        for (const form of accountRequestForms(account)) {
          if (controller.signal.aborted) throw controller.signal.reason;
          if (serviceUnavailable) return null;
          if (requests >= maxRequests) { requestsExhausted = true; return null; }
          requests += 1;
          let payload;
          try {
            payload = await fetchJson(urlFor(form), controller.signal);
          } catch (error) {
            if (controller.signal.aborted) throw error;
            // Stop scheduling on throttling/outage; only the other in-flight
            // requests (at most three) can finish. No retry storm or timer.
            if (error.status === 429 || error.status === 503) serviceUnavailable = true;
            /* Erro parcial: a pessoa não desce NEM apaga o que já veio. */
            return null;
          }
          const profile = mapProfile(payload);
          /* odata.null / perfil sem nome NESTA forma: reserva controlada
           * para a próxima forma da MESMA identidade. */
          if (!profile || !profile.displayName) continue;
          if (!profile.account) profile.account = account;
          return profile;
        }
        return null;
      };

      while (queue.length && !serviceUnavailable) {
        if (controller.signal.aborted) throw controller.signal.reason;
        const batch = [];
        while (queue.length && batch.length < MAX_CONCURRENCY && requests < maxRequests) batch.push(queue.shift());
        if (!batch.length) {
          if (queue.length) requestsExhausted = true;
          break;
        }
        const fetched = await runPool(batch.map(({ account }) => () => fetchProfile(account)), { limit: MAX_CONCURRENCY });
        fetched.forEach((fetchedProfile, index) => {
          if (!fetchedProfile) return;
          const { depth } = batch[index];
          profiles.set(canonicalKey(fetchedProfile.account), fetchedProfile);
          if (depth + 1 < maxDepth) {
            for (const child of fetchedProfile.directReports) {
              /* Subordinados PRESERVADOS como chegam (claim cru do REST). */
              const childAccount = normalizeAccount(child);
              const key = canonicalKey(childAccount);
              if (!key || queued.has(key)) continue;
              if (queued.size >= maxPeople) { peopleExhausted = true; continue; }
              queued.add(key);
              queue.push({ account: childAccount, depth: depth + 1 });
            }
          }
        });
      }
      /* Sobrou fila quando o teto de requisições bateu: truncado por limite
       * de requests, não silenciosamente. */
      if (queue.length && !serviceUnavailable) requestsExhausted = true;
      return { requestsExhausted, peopleExhausted, serviceUnavailable };
    };

    work().then(({ requestsExhausted, peopleExhausted, serviceUnavailable } = {}) => {
      if (controller.signal.aborted) return;
      const rootProfile = profiles.get(canonicalKey(rootAccount));
      const { tree, truncated } = buildTree(rootProfile, profiles, { maxDepth, maxPeople });
      /* Truncamento real (limites): perfis que faltam no REST não geram nota
       * de limite — o que corta a árvore é maxDepth/maxPeople/maxRequests. */
      if (requestsExhausted) truncated.add('maxRequests');
      if (peopleExhausted) truncated.add('maxPeople');
      if (serviceUnavailable) truncated.add('serviceUnavailable');
      const treeMarkup = tree ? orgTreeHtml(tree, base, { showPhotos, idPrefix: instanceId, expandedLevels, orientation, ...layout }) : '';
      const note = tree ? truncationNoteHtml(truncated) : '';
      content.innerHTML = treeMarkup ? treeMarkup + note : errorHtml();
      canvasBinding.measure();
    }).catch(() => {
      if (controller.signal.aborted) return;
      content.innerHTML = errorHtml();
    });
  }
  return () => { for (const cleanup of cleanups) cleanup(); };
}

const orgTreeModule = {
  name: 'mod_org_tree',
  settings: { title: 'Organograma', root: [], maxDepth: 6, maxPeople: 200, expandedLevels: 1, orientation: 'vertical', columns: 3, columnWidth: 260, gap: 16, showPhotos: true },
  settingsSchema: [
    { name: 'title', type: 'text', label: 'Título próprio da seção (vazio oculta)' },
    { name: 'root', type: 'people', label: 'Gerente (raiz)' },
    { name: 'maxDepth', type: 'number', label: 'Profundidade máxima' },
    { name: 'maxPeople', type: 'number', label: 'Limite total de pessoas' },
    { name: 'expandedLevels', type: 'number', label: 'Níveis inicialmente expandidos (0 a 10)' },
    { name: 'orientation', type: 'list', label: 'Orientação', options: [{ value: 'vertical', label: 'Vertical' }, { value: 'horizontal', label: 'Horizontal' }] },
    { name: 'columns', type: 'number', label: 'Número de colunas (1 a 6)' },
    { name: 'columnWidth', type: 'number', label: 'Largura da coluna (px)' },
    { name: 'gap', type: 'number', label: 'Espaçamento entre colunas/linhas (px)' },
    { name: 'showPhotos', type: 'boolean', label: 'Mostrar fotos' }
  ],
  render(context = {}) { return renderOrgTree(context); },
  bind(root, context = {}) { return bindOrgTree(root, context); }
};

export default orgTreeModule;
