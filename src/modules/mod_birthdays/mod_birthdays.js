/*
 * Módulo `mod_mj_birthdays` — próximos aniversários da equipe.
 *
 * Origem (react-modern-birthdays, web parts Birthdays e BirthdaysTimeline):
 * unificadas em um módulo com `layout` = cards (Birthdays) ou timeline
 * (BirthdaysTimeline). Os dados vêm de uma LISTA (`listTitle`, default
 * "Birthdays") lida no `bind` por SharePoint REST, apenas GET, com os nomes
 * internos dos campos em parâmetros (`fieldNameEmail`/`fieldNameBirthday`/
 * `fieldNameJobTitle`) com os defaults do original (email/Birthday/JobTitle).
 *
 * `sourceWebUrl` (opcional, default '' ⇒ site de renderização/`context.webUrl`):
 * aponta a lista para outro site ou subweb da MESMA origem exata do site
 * atual — nunca outro tenant,
 * nunca outra origem (ver `resolveSourceWebUrl`). A validação exige
 * correspondência EXATA de protocolo+host+porta com `context.webUrl`; não
 * aceita qualquer host terminando em `.sharepoint.com` (isso aceitaria
 * QUALQUER tenant do mesmo provedor — não é o que "mesmo tenant" exige).
 * Aceita também colar a URL completa de uma lista
 * (".../Lists/<Nome>/AllItems.aspx") — o web é tudo antes de `/Lists/` e o
 * nome da lista preenche `listTitle` quando este não foi informado à parte.
 * Como a sessão já é same-origin (mesmo protocolo/host/porta do site atual),
 * o fetch mantém `credentials: 'same-origin'` tanto para a lista quanto —
 * por padrão — para a foto; não há necessidade de `credentials: 'include'`.
 *
 * Foto do usuário (`userphoto.aspx`): por padrão relativa ao site de
 * RENDERIZAÇÃO (`context.webUrl`), igual a todo módulo de pessoas do
 * SPJoomla (mod_people/mod_org_chart/mod_org_tree) — decisão explícita,
 * não inferida. `photoFromSourceWeb` (radio, default "0"/Não) inverte isso e
 * usa o `sourceWebUrl` resolvido quando configurado; sem `sourceWebUrl`
 * configurado o efeito é nulo (usa o render root). Fonte inválida não busca.
 *
 * Privacidade: dados pessoais existem apenas em tempo de execução; nada é
 * gravado. Sem Microsoft Graph: o original lia a lista pela raiz do tenant
 * via Graph — aqui é uma lista SharePoint via REST (adaptado).
 *
 * Render entrega a raiz com `data-*` e um estado "carregando" discreto;
 * o `bind` consulta o DOM, busca, pagina e monta com funções puras
 * exportadas (testadas no Node).
 */

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

const BLOCKED_URL = /^(?:javascript|data|vbscript|file):/i;

function safeUrl(value = '') {
  const url = String(value ?? '').trim();
  let parsed;
  try { parsed = new URL(url, 'https://spjoomla.invalid'); } catch { return '#'; }
  const protocol = parsed.protocol.toLowerCase();
  if (!url || BLOCKED_URL.test(url) || /[\u0000-\u0020\u007f]/.test(url) || parsed.username || parsed.password || url.startsWith('//') || url.includes('\\') || (!['http:', 'https:', 'mailto:'].includes(protocol) && !url.startsWith('/') && !url.startsWith('#'))) return '#';
  return escapeHtml(url);
}

/* ---------- sourceWebUrl: validação/normalização ---------- */

const PERCENT_PATH_BYPASS = /%(?:2e|2f|5c|25|00)/i;

/* Decodifica em camadas até estabilizar (cobre dupla-codificação); null se
 * qualquer camada tiver percent-encoding inválido ou não estabilizar em
 * poucas rodadas (mesmo limite de mod_news_external.canonicalSitePath). */
function decodeSourceLayers(value) {
  const layers = [String(value)];
  let current = String(value);
  for (let round = 0; round < 6; round += 1) {
    let next;
    try { next = decodeURIComponent(current); } catch { return null; }
    if (next === current) return layers;
    layers.push(next);
    current = next;
  }
  return null;
}

function hasDotSegment(pathname) {
  return pathname.split('/').some((segment) => segment === '.' || segment === '..');
}

/* Recusa, em qualquer camada, bypass por percent-encoding, barra invertida,
 * barra dupla, caracteres de controle e segmentos "."/"..". */
function sourceLayersAreSafe(layers) {
  return layers.every((layer) => !PERCENT_PATH_BYPASS.test(layer)
    && !layer.includes('\\')
    && !layer.includes('//')
    && !/[?#\u0000-\u001f\u007f]/.test(layer)
    && !hasDotSegment(layer));
}

/* Apenas .../Lists/<Nome>/AllItems.aspx é normalizado. O segmento da URL
 * pode diferir do título exibido da lista: nesse caso, listTitle explícito
 * deve informar o título correto para getByTitle. */
function splitListUrlPath(pathname) {
  const match = /^(.*?)\/Lists\/([^/]+)\/AllItems\.aspx\/?$/i.exec(pathname);
  if (!match) return null;
  const web = match[1] || '/';
  let listTitle;
  try { listTitle = decodeURIComponent(match[2]); } catch { return null; }
  if (!listTitle) return null;
  return { web, listTitle };
}

/*
 * Resolve `sourceWebUrl` contra o `webUrl` de contexto (site de
 * renderização). Contrato (decisão do coordenador, fixa — não é escolha do
 * usuário via fetch flag):
 *   - '' ou ausente ⇒ { webUrl: contextWebUrl, listTitle: null } (usa o
 *     contexto atual; comportamento idêntico ao módulo antes deste campo).
 *   - Caminho server-relative seguro ⇒ mesma origem, podendo ser subweb ou
 *     outra coleção de sites. URL HTTPS absoluta ⇒ mesma origem exata do
 *     contextWebUrl absoluto ou deste resolvido na origem do documento.
 *     Sem origem confiável, URL absoluta é recusada. Não basta o sufixo
 *     *.sharepoint.com: outro tenant nunca é autorizado.
 *   - Qualquer forma com credenciais (user:pass@host), query, fragment,
 *     espaço/controle, "\\", protocol-relative ("//host"), segmentos "."/
 *     ".." ou bypass por percent-encoding (%2e/%2f/%5c/%25/%00 em qualquer
 *     camada) ⇒ inválida.
 *   - URL completa de uma lista (".../Lists/<Nome>/AllItems.aspx") ⇒ o web vira tudo antes de
 *     "/Lists/" e o nome da lista decodificado preenche `listTitle` (só
 *     quando o chamador não informou um `listTitle` próprio).
 * Retorna { webUrl, listTitle } (listTitle pode ser null) ou null quando a
 * entrada é inválida — o bind não agenda fetch e mostra erro discreto,
 * nunca troca silenciosamente uma fonte inválida pelo site atual.
 */
export function resolveSourceWebUrl(value, contextWebUrl = '/', documentOrigin) {
  const base = String(contextWebUrl ?? '/') || '/';
  const raw = String(value ?? '').trim();
  if (!raw) return { webUrl: base, listTitle: null };
  if (raw.length > 2048 || /[\s\\?#<>]/.test(raw)) return null;
  let canonical;
  if (/^https:\/\//i.test(raw)) {
    // Validate the original path BEFORE WHATWG collapses dot segments.
    const parts = /^https:\/\/([^/]+)(\/.*)?$/i.exec(raw);
    if (!parts || parts[1].includes('%')) return null;
    const layers = decodeSourceLayers(parts[2] || '/');
    if (!layers || !sourceLayersAreSafe(layers)) return null;
    let parsed;
    try { parsed = new URL(raw); } catch { return null; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    if (parsed.search || parsed.hash) return null;
    let host;
    try {
      host = new URL(base, documentOrigin);
      if (host.protocol !== 'https:' || host.username || host.password || parsed.origin !== host.origin) return null;
      if (documentOrigin && new URL(documentOrigin).origin !== host.origin) return null;
    } catch { return null; }
    canonical = parsed.pathname;
  } else {
    if (!raw.startsWith('/') || raw.startsWith('//')) return null;
    const layers = decodeSourceLayers(raw);
    if (!layers || !sourceLayersAreSafe(layers)) return null;
    try { canonical = new URL(raw, 'https://spjoomla.invalid').pathname; } catch { return null; }
  }
  const canonicalLayers = decodeSourceLayers(canonical);
  if (!canonicalLayers || !sourceLayersAreSafe(canonicalLayers)) return null;
  const listed = splitListUrlPath(canonical);
  if (listed) return { webUrl: listed.web || '/', listTitle: listed.listTitle };
  // A list/page URL is not a web URL; only AllItems normalization above is supported.
  if (/\/(?:Lists|SitePages|Pages)(?:\/|$)/i.test(canonicalLayers.at(-1)) || /\.aspx(?:\/|$)/i.test(canonicalLayers.at(-1))) return null;
  return { webUrl: canonical.replace(/\/$/, '') || '/', listTitle: null };
}

/* ---------- normalização de parâmetros ---------- */

const DEFAULTS = {
  title: '',
  layout: 'cards',
  sourceWebUrl: '',
  listTitle: 'Birthdays',
  fieldNameEmail: 'email',
  fieldNameBirthday: 'Birthday',
  fieldNameJobTitle: 'JobTitle',
  numberDays: 30,
  pageSize: 6,
  gridHeight: 600,
  todayBirthdaysMessage: 'Congratulations !',
  /* Rótulo exibido NO LUGAR da data para quem faz aniversário hoje (badge
   * "Hoje" em cards/timeline) — aditivo (0.26.21): antes disso o valor era
   * fixo "TODAY" dentro de `buildBirthdays` (default do parâmetro interno,
   * preservado para quem já chama a função pura sem o 4º argumento). Vazio
   * explícito oculta SÓ este rótulo, nunca a mensagem de parabéns. */
  todayLabel: 'Hoje',
  upcomingBirthdaysMessage: 'Upcoming Birthdays',
  noBirthdaysMessage: 'No Upcoming Birthdays',
  todayBirthdaysColor: '',
  upcomingBirthdaysColor: '',
  todayImage: '',
  upcomingImage: '',
  photoFromSourceWeb: '0'
};

function clampNumber(value, min, max, fallback) {
  const parsed = Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/* Cor de texto validada: #rgb, #rrggbb, rgb() ou rgba(). Qualquer outra
 * coisa (inclusive "javascript:" disfarçado) vira '' — o CSS aplica o
 * token neutro. Nunca injeta o valor cru em style se inválido. */
export function safeColor(value = '') {
  const color = String(value ?? '').trim();
  if (/^#[0-9a-f]{3}$/i.test(color)) return color;
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  const match = /^rgba?\(\s*([0-9]{1,3})\s*,\s*([0-9]{1,3})\s*,\s*([0-9]{1,3})\s*(?:,\s*(0|1|0?\.\d+)\s*)?\)$/i.exec(color);
  if (match) {
    const [, r, g, b] = match;
    if ([r, g, b].every((part) => Number(part) <= 255)) return color;
  }
  return '';
}

export function resolveSettings(settings = {}) {
  const merged = { ...DEFAULTS, ...Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined && value !== null)) };
  /* "Explícito" é decidido pela entrada CRUA (antes do merge com DEFAULTS),
   * porque DEFAULTS.listTitle já é não-vazio ("Birthdays") — sem isso, todo
   * listTitle pareceria "explícito" mesmo quando o chamador não informou
   * nada. */
  const listTitleExplicitValue = String(settings?.listTitle ?? '').trim();
  return {
    title: String(merged.title ?? '').trim(),
    layout: merged.layout === 'timeline' ? 'timeline' : 'cards',
    sourceWebUrl: String(merged.sourceWebUrl ?? '').trim(),
    listTitle: listTitleExplicitValue || DEFAULTS.listTitle,
    fieldNameBirthday: String(merged.fieldNameBirthday ?? '').trim() || DEFAULTS.fieldNameBirthday,
    fieldNameEmail: String(merged.fieldNameEmail ?? '').trim() || DEFAULTS.fieldNameEmail,
    fieldNameJobTitle: String(merged.fieldNameJobTitle ?? '').trim() || DEFAULTS.fieldNameJobTitle,
    numberDays: clampNumber(merged.numberDays, 1, 60, DEFAULTS.numberDays),
    pageSize: clampNumber(merged.pageSize, 6, 12, DEFAULTS.pageSize),
    gridHeight: clampNumber(merged.gridHeight, 400, 800, DEFAULTS.gridHeight),
    todayBirthdaysMessage: String(merged.todayBirthdaysMessage ?? ''),
    /* Igual ao padrão de todayBirthdaysMessage/upcomingBirthdaysMessage: sem
     * a chave (undefined/null) cai no default "Hoje" do merge com DEFAULTS;
     * string vazia EXPLÍCITA do chamador fica vazia (oculta o rótulo). */
    todayLabel: String(merged.todayLabel ?? ''),
    upcomingBirthdaysMessage: String(merged.upcomingBirthdaysMessage ?? ''),
    noBirthdaysMessage: String(merged.noBirthdaysMessage ?? ''),
    todayBirthdaysColor: safeColor(merged.todayBirthdaysColor),
    upcomingBirthdaysColor: safeColor(merged.upcomingBirthdaysColor),
    todayImage: safeUrl(merged.todayImage),
    upcomingImage: safeUrl(merged.upcomingImage),
    photoFromSourceWeb: merged.photoFromSourceWeb === true || merged.photoFromSourceWeb === 1 || merged.photoFromSourceWeb === '1',
    /* true quando o chamador informou listTitle explicitamente — usado no
     * bind para decidir se um nome de lista extraído de uma URL completa de
     * sourceWebUrl (".../Lists/<Nome>/AllItems.aspx") deve prevalecer. */
    listTitleWasExplicit: Boolean(listTitleExplicitValue)
  };
}

/* ---------- cálculo de datas (funções puras) ---------- */

const MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/* Data "hoje" no fuso do contexto. Sem fuso (testes), assume o fuso local. */
export function todayInTimezone(timezone) {
  const now = new Date();
  if (!timezone) return now;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    return new Date(`${parts}T00:00:00Z`);
  } catch { return now; }
}

/* Converte o valor de data do SharePoint (ISO) em {month, day} — sem ano,
 * sem fuso local (a data de aniversário é dia/mês absoluto do item). */
export function parseBirthday(value) {
  const raw = String(value ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/* Próxima ocorrência do dia/mês a partir de "today" (UTC puro). Regra de
 * 29/02 em ano não bissexto: cai para 01/03 — o mesmo rolamento automático
 * de `new Date(ano, 1, 29)` que o original sofria com date-fns. Devolve
 * {daysAhead, month, day} da ocorrência dentro do ano corrente/seguinte,
 * ou null se o item é inválido. */
export function nextOccurrence(birthday, today) {
  if (!birthday) return null;
  const todayYear = today.getUTCFullYear();
  const todayMs = Date.UTC(todayYear, today.getUTCMonth(), today.getUTCDate());
  for (const year of [todayYear, todayYear + 1]) {
    let month = birthday.month;
    let day = birthday.day;
    if (month === 2 && day === 29 && !isLeapYear(year)) { month = 3; day = 1; }
    const ms = Date.UTC(year, month - 1, day);
    if (ms >= todayMs) return { daysAhead: Math.round((ms - todayMs) / 86400000), month, day };
  }
  return null;
}

/* Monta a lista de aniversariantes da janela: item {name, email, jobTitle,
 * birthdayIso} + hoje (UTC) + numberDays ⇒ registros ordenados por
 * ocorrência {daysAhead, month, day, display, name, email, jobTitle,
 * isToday}. display = "14 de fevereiro"/"TODAY" já resolvido a partir da
 * data EFETIVA da ocorrência (29/02 vira 01/03 do ano comum). */
export function buildBirthdays(items, today, numberDays, todayLabel = 'TODAY') {
  const list = Array.isArray(items) ? items : [];
  const results = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name ?? '').trim();
    if (!name) continue;
    const birthday = parseBirthday(item.birthdayIso);
    if (!birthday) continue;
    const occurrence = nextOccurrence(birthday, today);
    if (!occurrence || occurrence.daysAhead > numberDays) continue;
    const isToday = occurrence.daysAhead === 0;
    results.push({
      daysAhead: occurrence.daysAhead,
      month: occurrence.month,
      day: occurrence.day,
      display: isToday ? todayLabel : formatDayMonth(occurrence.month, occurrence.day),
      name,
      email: String(item.email ?? '').trim(),
      jobTitle: String(item.jobTitle ?? '').trim(),
      isToday
    });
  }
  results.sort((left, right) => left.daysAhead - right.daysAhead || left.name.localeCompare(right.name, 'pt-BR'));
  return results;
}

export function formatDayMonth(month, day) {
  const monthName = MONTH_NAMES[month - 1] ?? '';
  return monthName ? `${day} de ${monthName}` : String(day);
}

/* URL da foto do usuário: userphoto.aspx com o e-mail codificado. Sem
 * e-mail/conta ⇒ '' (o HTML mostra iniciais). */
export function userPhotoUrl(webUrl, email) {
  const clean = String(email ?? '').trim();
  if (!clean) return '';
  const base = String(webUrl ?? '/').replace(/\/$/, '') || '';
  return `${base}/_layouts/15/userphoto.aspx?size=M&accountname=${encodeURIComponent(clean)}`;
}

/* Iniciais para quando não há e-mail: até 2 letras maiúsculas. */
export function initials(name) {
  return String(name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || '?';
}

/* ---------- HTML (funções puras) ---------- */

function cardHtml(person, options) {
  const photo = person.email
    ? `<img class="mod-mj-birthdays__photo" src="${escapeHtml(userPhotoUrl(options.webUrl, person.email))}" alt="" loading="lazy" />`
    : `<span class="mod-mj-birthdays__photo mod-mj-birthdays__photo--initials" aria-hidden="true">${escapeHtml(initials(person.name))}</span>`;
  const message = person.isToday ? options.todayBirthdaysMessage : options.upcomingBirthdaysMessage;
  const colorStyle = person.isToday ? options.todayColorStyle : options.upcomingColorStyle;
  const bgStyle = person.isToday ? options.todayBgStyle : options.upcomingBgStyle;
  const cardClass = person.isToday ? 'mod-mj-birthdays__card mod-mj-birthdays__card--today' : 'mod-mj-birthdays__card';
  /* todayLabel vazio (escolha explícita do usuário) oculta SÓ este span —
   * a mensagem de parabéns (acima) e o resto do card continuam normais.
   * Sem isToday, display é sempre a data formatada (nunca vazio). */
  const dateMarkup = person.isToday && !person.display
    ? ''
    : `<span class="mod-mj-birthdays__date${person.isToday ? ' mod-mj-birthdays__date--today' : ''}">${escapeHtml(person.display)}</span>`;
  return `<article class="${cardClass}">
  <div class="mod-mj-birthdays__card-image" style="${bgStyle}"></div>
  <p class="mod-mj-birthdays__card-message" style="${colorStyle}">${escapeHtml(message)}</p>
  <div class="mod-mj-birthdays__card-user">
    ${photo}
    <span class="mod-mj-birthdays__name">${escapeHtml(person.name)}</span>
    ${person.jobTitle ? `<span class="mod-mj-birthdays__job">${escapeHtml(person.jobTitle)}</span>` : ''}
    ${dateMarkup}
  </div>
</article>`;
}

function groupTimeline(rows) {
  const groups = [];
  const index = new Map();
  for (const person of rows) {
    const key = `${person.month}-${person.day}`;
    if (!index.has(key)) {
      const group = { key, month: person.month, day: person.day, isToday: person.isToday, display: person.display, people: [] };
      index.set(key, group);
      groups.push(group);
    }
    index.get(key).people.push(person);
  }
  return groups;
}

function timelineHtml(rows, options) {
  const groups = groupTimeline(rows);
  const items = groups.map((group) => {
    /* todayLabel vazio oculta SÓ o span do rótulo de hoje — a mensagem de
     * parabéns (__tl-message) continua renderizada normalmente. */
    const title = group.isToday
      ? `<span class="mod-mj-birthdays__tl-message" style="${options.todayColorStyle}">${escapeHtml(options.todayBirthdaysMessage)}</span>${group.display ? `<span class="mod-mj-birthdays__tl-today">${escapeHtml(group.display)}</span>` : ''}`
      : `<span class="mod-mj-birthdays__tl-date">${escapeHtml(group.display)}</span>`;
    const people = group.people.map((person) => {
      const photo = person.email
        ? `<img class="mod-mj-birthdays__tl-photo" src="${escapeHtml(userPhotoUrl(options.webUrl, person.email))}" alt="" loading="lazy" />`
        : `<span class="mod-mj-birthdays__tl-photo mod-mj-birthdays__tl-photo--initials" aria-hidden="true">${escapeHtml(initials(person.name))}</span>`;
      return `<li class="mod-mj-birthdays__tl-person">
  ${photo}
  <span class="mod-mj-birthdays__tl-person-info">
    <span class="mod-mj-birthdays__tl-name">${escapeHtml(person.name)}</span>
    ${person.jobTitle ? `<span class="mod-mj-birthdays__tl-job">${escapeHtml(person.jobTitle)}</span>` : ''}
  </span>
</li>`;
    }).join('');
    return `<li class="mod-mj-birthdays__tl-item">
  <span class="mod-mj-birthdays__tl-bullet${group.isToday ? ' mod-mj-birthdays__tl-bullet--today' : ''}" aria-hidden="true"></span>
  <div class="mod-mj-birthdays__tl-body">
    <div class="mod-mj-birthdays__tl-title">${title}</div>
    <ul class="mod-mj-birthdays__tl-people">${people}</ul>
  </div>
</li>`;
  }).join('');
  return `<ol class="mod-mj-birthdays__timeline">${items}</ol>`;
}

export function emptyStateHtml(message, options) {
  const cardClass = options.layout === 'timeline' ? 'mod-mj-birthdays__empty mod-mj-birthdays__empty--timeline' : 'mod-mj-birthdays__empty';
  return `<p class="${cardClass}">${escapeHtml(message || options.noBirthdaysMessage)}</p>`;
}

function errorHtml() {
  return `<p class="mod-mj-birthdays__error">Não foi possível carregar os aniversários agora.</p>`;
}

/* ---------- render/bind ---------- */

function dataAttributes(resolved) {
  return [
    `data-layout="${escapeHtml(resolved.layout)}"`,
    `data-source-weburl="${escapeHtml(resolved.sourceWebUrl)}"`,
    `data-list-title="${escapeHtml(resolved.listTitle)}"`,
    `data-list-title-explicit="${resolved.listTitleWasExplicit ? '1' : '0'}"`,
    `data-field-email="${escapeHtml(resolved.fieldNameEmail)}"`,
    `data-field-birthday="${escapeHtml(resolved.fieldNameBirthday)}"`,
    `data-field-jobtitle="${escapeHtml(resolved.fieldNameJobTitle)}"`,
    `data-number-days="${resolved.numberDays}"`,
    `data-page-size="${resolved.pageSize}"`,
    `data-grid-height="${resolved.gridHeight}"`,
    `data-photo-from-source="${resolved.photoFromSourceWeb ? '1' : '0'}"`,
    `data-today-message="${escapeHtml(resolved.todayBirthdaysMessage)}"`,
    `data-today-label="${escapeHtml(resolved.todayLabel)}"`,
    `data-upcoming-message="${escapeHtml(resolved.upcomingBirthdaysMessage)}"`,
    `data-no-message="${escapeHtml(resolved.noBirthdaysMessage)}"`,
    `data-today-color="${escapeHtml(resolved.todayBirthdaysColor)}"`,
    `data-upcoming-color="${escapeHtml(resolved.upcomingBirthdaysColor)}"`,
    `data-today-image="${resolved.todayImage}"`,
    `data-upcoming-image="${resolved.upcomingImage}"`
  ].join(' ');
}

export function renderBirthdays(context = {}) {
  const resolved = resolveSettings(context.settings ?? {});
  const titleMarkup = resolved.title
    ? `<h2 class="mod-mj-birthdays__title">${escapeHtml(resolved.title)}</h2>`
    : '';
  return `<section class="mod-mj-birthdays mod-mj-birthdays--${resolved.layout}" data-mj-module="mod_mj_birthdays" ${dataAttributes(resolved)}>
  ${titleMarkup}
  <div class="mod-mj-birthdays__content" data-role="content">
    <p class="mod-mj-birthdays__loading" role="status">Carregando…</p>
  </div>
</section>`;
}

/* Monta o valor do atributo style a partir de cor validada e imagem
 * já-escapada (safeUrl). A cor é validada por safeColor (allowlist
 * estrita), logo inofensiva; a imagem aqui NÃO é re-escapada porque
 * safeUrl já devolve HTML-escape. */
function buildStyle(color, image) {
  const parts = [];
  if (color) parts.push(`color:${color}`);
  if (image && image !== '#') parts.push(`background-image:url('${image}')`);
  return parts.join(';');
}

function paintCards(element, resolved, webUrl, rows) {
  const content = element.querySelector('[data-role="content"]');
  if (!content) return;
  const options = {
    webUrl,
    todayBirthdaysMessage: resolved.todayBirthdaysMessage,
    upcomingBirthdaysMessage: resolved.upcomingBirthdaysMessage,
    todayColorStyle: buildStyle(resolved.todayBirthdaysColor || 'var(--mj-accent, #0b6e4f)'),
    upcomingColorStyle: buildStyle(resolved.upcomingBirthdaysColor || 'var(--mj-muted, #5f6b7a)'),
    todayBgStyle: buildStyle('', resolved.todayImage),
    upcomingBgStyle: buildStyle('', resolved.upcomingImage)
  };
  let shown = 0;
  const paint = () => {
    if (!rows.length) {
      content.innerHTML = emptyStateHtml(resolved.noBirthdaysMessage, { layout: 'cards' });
      return;
    }
    const slice = rows.slice(shown, shown + resolved.pageSize);
    shown = Math.min(shown + resolved.pageSize, rows.length);
    const grid = content.querySelector('[data-role="grid"]');
    if (grid) {
      grid.insertAdjacentHTML('beforeend', slice.map((person) => cardHtml(person, options)).join(''));
    } else {
      content.innerHTML = `<div class="mod-mj-birthdays__scroll" style="max-height:${resolved.gridHeight}px"><div class="mod-mj-birthdays__grid" data-role="grid">${slice.map((person) => cardHtml(person, options)).join('')}</div></div>`;
    }
    const counter = `Exibindo ${shown} de ${rows.length} aniversariantes`;
    let nav = content.querySelector('[data-role="nav"]');
    if (!nav) {
      content.insertAdjacentHTML('beforeend', '<div class="mod-mj-birthdays__nav" data-role="nav"></div>');
      nav = content.querySelector('[data-role="nav"]');
    }
    if (nav) {
      nav.innerHTML = `<span class="mod-mj-birthdays__count">${escapeHtml(counter)}</span>${shown < rows.length ? '<button type="button" class="mod-mj-birthdays__more" data-role="more">Carregar mais</button>' : ''}`;
    }
  };
  paint();
  const onMore = (event) => {
    if (event.target.closest('[data-role="more"]')) paint();
  };
  content.addEventListener('click', onMore);
  return () => content.removeEventListener('click', onMore);
}

function paintTimeline(root, resolved, webUrl) {
  const content = root.querySelector('[data-role="content"]');
  if (!content) return;
  const options = {
    webUrl,
    todayColorStyle: buildStyle(resolved.todayBirthdaysColor || 'var(--mj-accent, #0b6e4f)'),
    todayBirthdaysMessage: resolved.todayBirthdaysMessage
  };
  return (rows) => {
    if (!rows.length) {
      content.innerHTML = resolved.noBirthdaysMessage
        ? emptyStateHtml(resolved.noBirthdaysMessage, { layout: 'timeline' })
        : '';
      return;
    }
    content.innerHTML = timelineHtml(rows, options);
  };
}

function fetchJson(url, signal) {
  return fetch(url, {
    headers: { Accept: 'application/json;odata=nometadata' },
    credentials: 'same-origin',
    signal
  }).then((response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  });
}

/* Mapeia a resposta REST (value: [{Id, Title, email, Birthday, JobTitle}])
 * para itens {name, email, jobTitle, birthdayIso}. Campos internos vindos
 * dos data-attributes. */
/* URL REST da lista. O título entra no getByTitle com aspas simples
 * DUPLICADAS (convenção OData — título com apóstrofo não quebra a URL) e
 * codificado por encodeURIComponent; os nomes internos dos campos entram
 * no $select/$orderby na ordem original da consulta. */
export function listItemsUrl(webUrl, listTitle, fieldNameEmail, fieldNameBirthday, fieldJobTitle) {
  const base = String(webUrl ?? '/').replace(/\/$/, '') || '';
  const titleEscaped = encodeURIComponent(String(listTitle ?? '')).replace(/'/g, '%27%27');
  const select = encodeURIComponent(`Id,Title,${fieldNameEmail},${fieldNameBirthday},${fieldJobTitle}`);
  const orderby = encodeURIComponent(`${fieldNameBirthday} asc`);
  return `${base}/_api/web/lists/getByTitle('${titleEscaped}')/items?$select=${select}&$top=500&$orderby=${orderby}`;
}

export function mapListItems(payload, fieldEmail, fieldBirthday, fieldJobTitle) {
  const value = payload && Array.isArray(payload.value) ? payload.value : [];
  return value.map((item) => ({
    name: String(item?.Title ?? '').trim(),
    email: String(item?.[fieldEmail] ?? '').trim(),
    jobTitle: String(item?.[fieldJobTitle] ?? '').trim(),
    birthdayIso: String(item?.[fieldBirthday] ?? '').trim()
  })).filter((item) => item.name && item.birthdayIso);
}

export function bindBirthdays(root, context = {}) {
  const webUrl = context.webUrl || '/';
  const cleanups = [];
  const instances = root.querySelectorAll('[data-mj-module="mod_mj_birthdays"]');
  if (!instances.length || webUrl === '/') return () => { for (const cleanup of cleanups) cleanup(); };
  /* O bindContext real do núcleo não inclui documentRef/documentOrigin.
   * Usa o documento do root ou location do navegador; contexto absoluto
   * também permite validar a origem em resolveSourceWebUrl. */
  const documentOrigin = context.documentOrigin
    ?? root.ownerDocument?.location?.origin
    ?? context.documentRef?.location?.origin
    ?? root.ownerDocument?.baseURI
    ?? context.documentRef?.baseURI
    ?? (typeof globalThis.location === 'object' && globalThis.location !== null && typeof globalThis.location.origin === 'string' ? globalThis.location.origin : undefined);
  for (const element of instances) {
    const controller = new AbortController();
    cleanups.push(() => controller.abort());
    const resolved = resolveSettings(readData(element));
    const today = todayInTimezone(context.timezone);
    const renderBase = webUrl.replace(/\/$/, '');
    const source = resolveSourceWebUrl(resolved.sourceWebUrl, renderBase, documentOrigin);
    if (!source) {
      /* sourceWebUrl inválido (fora do mesmo site/origem, traversal,
       * credenciais, etc.): nunca tenta a origem crua — aborta o
       * agendamento desta instância e mostra o erro discreto de sempre,
       * sem vazar a URL recusada no HTML. */
      const content = element.querySelector('[data-role="content"]');
      if (content) content.innerHTML = errorHtml();
      continue;
    }
    const dataBase = source.webUrl.replace(/\/$/, '') || '/';
    /* Nome da lista: o explicitamente configurado vence sempre; sem ele, o
     * nome extraído de uma URL completa de sourceWebUrl
     * (".../Lists/<Nome>/AllItems.aspx") vence o default "Birthdays".
     * `resolved.listTitle` já carrega o default quando não explícito —
     * por isso a decisão usa `listTitleWasExplicit`, não uma verificação
     * de truthiness do valor resolvido. */
    const listTitle = resolved.listTitleWasExplicit ? resolved.listTitle : (source.listTitle || resolved.listTitle);
    const url = listItemsUrl(dataBase, listTitle, resolved.fieldNameEmail, resolved.fieldNameBirthday, resolved.fieldNameJobTitle);
    /* Foto: por padrão relativa ao site de RENDERIZAÇÃO (mesma origem de
     * sempre); só usa o site de ORIGEM dos dados quando o usuário marcou
     * `photoFromSourceWeb` explicitamente — nunca inferido. */
    const photoBase = resolved.photoFromSourceWeb ? dataBase : renderBase;
    fetchJson(url, controller.signal).then((payload) => {
      if (controller.signal.aborted) return;
      const items = mapListItems(payload, resolved.fieldNameEmail, resolved.fieldNameBirthday, resolved.fieldNameJobTitle);
      const rows = buildBirthdays(items, today, resolved.numberDays, resolved.todayLabel);
      if (resolved.layout === 'timeline') {
        const paint = paintTimeline(element, resolved, photoBase);
        if (paint) paint(rows);
      } else {
        const cleanupPainter = paintCards(element, resolved, photoBase, rows);
        if (cleanupPainter) cleanups.push(cleanupPainter);
      }
    }).catch((error) => {
      if (controller.signal.aborted) return;
      const content = element.querySelector('[data-role="content"]');
      if (content) content.innerHTML = errorHtml();
    });
  }
  return () => { for (const cleanup of cleanups) cleanup(); };
}

function readData(element) {
  const read = (name) => element.getAttribute(`data-${name}`) ?? '';
  const explicitMarker = element.getAttribute('data-list-title-explicit');
  const listTitleExplicit = explicitMarker === null || explicitMarker === '1';
  return {
    layout: read('layout'),
    sourceWebUrl: read('source-weburl'),
    /* Sem listTitle explícito do usuário, devolve '' (não o default
     * "Birthdays" já gravado no data-attribute pelo render): deixa o bind
     * decidir entre o nome extraído de uma URL de lista em `sourceWebUrl`
     * e o default "Birthdays", na ordem certa (ver bindBirthdays). */
    listTitle: listTitleExplicit ? read('list-title') : '',
    fieldNameEmail: read('field-email'),
    fieldNameBirthday: read('field-birthday'),
    fieldNameJobTitle: read('field-jobtitle'),
    numberDays: read('number-days'),
    pageSize: read('page-size'),
    gridHeight: read('grid-height'),
    photoFromSourceWeb: read('photo-from-source'),
    todayBirthdaysMessage: read('today-message'),
    todayLabel: read('today-label'),
    upcomingBirthdaysMessage: read('upcoming-message'),
    noBirthdaysMessage: read('no-message'),
    todayBirthdaysColor: read('today-color'),
    upcomingBirthdaysColor: read('upcoming-color'),
    todayImage: read('today-image'),
    upcomingImage: read('upcoming-image')
  };
}

const birthdaysModule = {
  name: 'mod_birthdays',
  settings: { ...DEFAULTS },
  settingsSchema: [
    { name: 'title', type: 'text', label: 'Título próprio da seção (vazio oculta)' },
    { name: 'layout', type: 'list', label: 'Layout' },
    { name: 'sourceWebUrl', type: 'text', label: 'URL do site da lista (vazio usa o site atual)' },
    { name: 'listTitle', type: 'text', label: 'Título da lista do site com os aniversários' },
    { name: 'fieldNameEmail', type: 'text', label: 'Nome interno do campo de e-mail' },
    { name: 'fieldNameBirthday', type: 'text', label: 'Nome interno do campo de data de aniversário' },
    { name: 'fieldNameJobTitle', type: 'text', label: 'Nome interno do campo de cargo' },
    { name: 'numberDays', type: 'number', label: 'Janela de próximos dias (1 a 60)' },
    { name: 'pageSize', type: 'number', label: 'Aniversariantes por página (6 a 12)' },
    { name: 'gridHeight', type: 'number', label: 'Altura da área dos cartões, em px (400 a 800)' },
    { name: 'todayBirthdaysMessage', type: 'text', label: 'Mensagem para os aniversariantes de hoje' },
    { name: 'todayLabel', type: 'text', label: 'Rótulo para quem faz aniversário hoje (vazio oculta só o rótulo)', default: 'Hoje', maxlength: 80 },
    { name: 'upcomingBirthdaysMessage', type: 'text', label: 'Mensagem para os próximos aniversariantes' },
    { name: 'noBirthdaysMessage', type: 'text', label: 'Mensagem quando não há aniversários' },
    { name: 'todayBirthdaysColor', type: 'text', label: 'Cor do texto da mensagem de hoje (#rgb, #rrggbb, rgb() ou rgba())' },
    { name: 'upcomingBirthdaysColor', type: 'text', label: 'Cor do texto da mensagem de próximos (#rgb, #rrggbb, rgb() ou rgba())' },
    { name: 'todayImage', type: 'text', label: 'URL da imagem de fundo dos cartões de hoje (vazio usa neutro)' },
    { name: 'upcomingImage', type: 'text', label: 'URL da imagem de fundo dos cartões de próximos (vazio usa neutro)' },
    { name: 'photoFromSourceWeb', type: 'boolean', label: 'Buscar a foto no site da lista (em vez do site onde o módulo está)' }
  ],
  render(context = {}) { return renderBirthdays(context); },
  bind(root, context = {}) { return bindBirthdays(root, context); }
};

export default birthdaysModule;
