/*
 * Módulo `mod_people` — cartões de identificação de pessoas (SharePoint),
 * equivalentes ao web part People.
 *
 * Host api1 explícito: attach nativo em slot vazio, sem navegação PersonalUrl;
 * provider é proprietário do botão/clique e da experiência de cartão nativo.
 * Sem provider, preserva o cartão legado <a> na MESMA aba (sem
 * target="_blank"). A `PersonalUrl` do perfil vence quando existe e passa
 * pela validação de URL; sem ela, o fallback é a página pessoal do site
 * `_layouts/15/user.aspx?accountname=<conta codificada>` (AccountName do
 * perfil, e-mail como reserva).
 *
 * Fonte de dados: SharePoint REST PeopleManager `GetPropertiesFor`, sem
 * Graph, com `odata=nometadata` (payload enxuto, sem metadados oData).
 * Configuração: lista de pessoas em settings.people (array de strings:
 * e-mail ou AccountName), definida exclusivamente no painel do SPJoomla.
 *
 * Transporte JSON (render -> bind): a lista sai no ATRIBUTO `data-people`
 * do contêiner raiz, escapado como atributo HTML uma única vez. Nada de
 * <script> raw-text: o HTML do módulo é escapado pelo núcleo ao inserir e
 * um bloco script receberia `&quot;` sem desserializar de volta.
 *
 * Erros parciais: cada pessoa é buscada isoladamente (allSettled); quem
 * falha vira um cartão discreto de indisponível sem derrubar as demais.
 * Cancelamento: AbortController por instância; o cleanup aborta as
 * requisições pendentes e remove os listeners.
 */

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

const BLOCKED_URL = /^(?:javascript|data|vbscript|file):/i;

/* Devolve a URL validada em texto puro (uma única etapa de escape: quem
 * injeta em HTML chama escapeHtml uma vez) ou '' quando não navegável. */
function safeUrl(value = '') {
  const url = String(value ?? '').trim();
  let parsed;
  try { parsed = new URL(url, 'https://spjoomla.invalid'); } catch { return ''; }
  const protocol = parsed.protocol.toLowerCase();
  if (!url || BLOCKED_URL.test(url) || /[\u0000-\u0020\u007f]/.test(url) || parsed.username || parsed.password || url.startsWith('//') || url.includes('\\') || (!['http:', 'https:', 'mailto:'].includes(protocol) && !url.startsWith('/') && !url.startsWith('#'))) return '';
  return url;
}

function isOn(value, defaultWhenMissing = true) {
  if (value === undefined || value === null || value === '') return defaultWhenMissing;
  return value === true || value === 1 || String(value) === '1';
}

export function initialsFrom(name) {
  return String(name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || '?';
}

export function normalizePeopleList(value) {
  const list = Array.isArray(value) ? value : [];
  const cleaned = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (!text) continue;
    const key = text.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(text);
    if (cleaned.length >= 60) break;
  }
  return cleaned;
}

export function profileProps(properties) {
  const map = {};
  for (const item of Array.isArray(properties) ? properties : []) {
    if (item && item.Key !== undefined) map[item.Key] = item.Value;
  }
  return map;
}

/* Leitura case-insensitive de UserProfileProperties: o tenant real devolve
 * "PictureURL" (caixa alta no final), "SPS-JobTitle", etc. Primeiro alias
 * existente vence, na ordem dada. */
function propValue(props, ...aliases) {
  const wanted = aliases.map((alias) => alias.toLocaleLowerCase());
  for (const key of Object.keys(props)) {
    if (wanted.includes(key.toLocaleLowerCase())) return props[key];
  }
  return '';
}

export function mapProfile(payload, propsMap) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const props = propsMap ?? profileProps(source.UserProfileProperties);
  return {
    account: String(source.AccountName ?? '').trim(),
    displayName: String(source.DisplayName ?? props.DisplayName ?? propValue(props, 'DisplayName', 'PreferredName') ?? '').trim(),
    title: String(source.Title ?? props.Title ?? propValue(props, 'Title', 'SPS-JobTitle', 'JobTitle') ?? '').trim(),
    email: String(source.Email ?? props.Email ?? props.WorkEmail ?? propValue(props, 'Email', 'WorkEmail') ?? '').trim(),
    pictureUrl: String(source.PictureUrl ?? props.PictureUrl ?? propValue(props, 'PictureUrl', 'PictureURL', 'pictureUrl') ?? '').trim(),
    profileUrl: String(source.PersonalUrl ?? source.UserUrl ?? props.PersonalUrl ?? propValue(props, 'PersonalUrl', 'PersonalURL', 'PersonalSpace', 'Url') ?? '').trim()
  };
}

export function personProfileUrl(webUrl, person = {}) {
  const direct = safeUrl(person.profileUrl);
  if (direct) return direct;
  /* Sem MySites o PersonalUrl vem vazio: a conta do perfil (ou o e-mail,
   * como reserva) abre a página pessoal do próprio site, MESMA aba. */
  const account = person.account || person.email;
  if (!account) return '';
  const base = String(webUrl ?? '/').replace(/\/$/, '') || '';
  return `${base}/_layouts/15/user.aspx?accountname=${encodeURIComponent(account)}`;
}

export function personPhotoUrl(webUrl, person = {}, options = {}) {
  if (options.showPhotos === false) return '';
  if (person.pictureUrl) return safeUrl(person.pictureUrl);
  const account = person.email || person.account;
  if (!account) return '';
  const base = String(webUrl ?? '/').replace(/\/$/, '') || '';
  return `${base}/_layouts/15/userphoto.aspx?size=M&accountname=${encodeURIComponent(account)}`;
}

function cardBody(person, webUrl, options) {
  const photoUrl = personPhotoUrl(webUrl, person, options);
  const photo = photoUrl
    ? `<img class="mod-mj-people__photo" src="${escapeHtml(photoUrl)}" alt="${escapeHtml(person.displayName)}" data-role="photo" loading="lazy" />`
    : `<span class="mod-mj-people__photo mod-mj-people__photo--initials" aria-hidden="true">${escapeHtml(initialsFrom(person.displayName))}</span>`;
  return `${photo}
      <span class="mod-mj-people__info">
        <span class="mod-mj-people__name">${escapeHtml(person.displayName)}</span>
        ${person.title ? `<span class="mod-mj-people__job">${escapeHtml(person.title)}</span>` : ''}
      </span>`;
}

/* Cartão de identificação: <a> para a página pessoal na MESMA aba
 * (sem target/rel), ou bloco recuado quando não há URL navegável. */
export function cardHtml(person, webUrl, options = {}) {
  if (options.nativeProfile) {
    const body = cardBody(person, webUrl, options);
    return `<div class="mod-mj-people__card">${body}<span data-profile-index="${options.index}"></span></div>`;
  }
  const href = personProfileUrl(webUrl, person);
  const body = cardBody(person, webUrl, options);
  return href
    ? `<a class="mod-mj-people__card" href="${escapeHtml(href)}">${body}</a>`
    : `<div class="mod-mj-people__card">${body}</div>`;
}

/* Cartão da pessoa que falhou no REST: mesmo padrão do avatar, sem link,
 * com a conta identificada (dado de configuração, sem dado do perfil). */
function unavailableHtml(account) {
  return `<div class="mod-mj-people__card mod-mj-people__card--unavailable" data-unavailable="${escapeHtml(account)}">
      <span class="mod-mj-people__photo mod-mj-people__photo--initials" aria-hidden="true">?</span>
      <span class="mod-mj-people__info">
        <span class="mod-mj-people__name">Perfil indisponível</span>
        <span class="mod-mj-people__job">${escapeHtml(account)}</span>
      </span>
    </div>`;
}

export function renderPeople(context = {}) {
  const settings = context.settings ?? {};
  const title = String(settings.title ?? '').trim();
  const people = normalizePeopleList(settings.people);
  const showPhotos = isOn(settings.showPhotos);
  const titleMarkup = title ? `<h2 class="mod-mj-people__title">${escapeHtml(title)}</h2>` : '';
  const body = people.length
    ? `<p class="mod-mj-people__loading" role="status">Carregando…</p>`
    : '<p class="mod-mj-people__empty" role="note">Selecione ao menos uma pessoa para exibir o cartão.</p>';
  return `<section class="mod-mj-people" data-mj-module="mod_mj_people" data-show-photos="${showPhotos ? '1' : '0'}" data-people="${escapeHtml(JSON.stringify(people))}">
    ${titleMarkup}
    <div class="mod-mj-people__content" data-role="content">
      ${body}
    </div>
  </section>`;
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

/* Formas limitadas da MESMA identidade, como no OrgTree: contas/claims
 * explícitos são pedidos sem reescrita. Só e-mail admite a forma membership
 * como reserva após perfil ausente; não é retry de erro de transporte. */
function accountRequestForms(account) {
  return /^[^\s@|]+@[^\s@|]+$/.test(account)
    ? [account, `i:0#.f|membership|${account}`]
    : [account];
}

function errorHtml() {
  return '<p class="mod-mj-people__error">Não foi possível carregar as pessoas agora.</p>';
}

export function photoFallbackHandler() {
  return (event) => {
    const img = event.target;
    if (!img || img.getAttribute('data-role') !== 'photo') return;
    const card = img.closest('.mod-mj-people__card');
    if (!card) return;
    const fallback = card.ownerDocument.createElement('span');
    fallback.setAttribute('class', 'mod-mj-people__photo mod-mj-people__photo--initials');
    fallback.setAttribute('aria-hidden', 'true');
    const name = card.querySelector('.mod-mj-people__name');
    fallback.textContent = initialsFrom(name ? name.textContent : '');
    img.replaceWith(fallback);
  };
}

export function bindPeople(root, context = {}) {
  const webUrl = context.webUrl || '/';
  const cleanups = [];
  const host = context.personProfileHost;
  const nativeAvailable = host?.apiVersion === 1 && host.capabilities?.attach === true && typeof host.attach === 'function';
  if (!root || webUrl === '/') return () => { for (const cleanup of cleanups) cleanup(); };
  const base = webUrl.replace(/\/$/, '');
  const instances = root.querySelectorAll('[data-mj-module="mod_mj_people"]');
  for (const element of instances) {
    const controller = new AbortController();
    cleanups.push(() => controller.abort());
    const showPhotos = (element.getAttribute('data-show-photos') ?? '1') !== '0';
    const onPhotoError = photoFallbackHandler();
    element.addEventListener('error', onPhotoError, true);
    cleanups.push(() => element.removeEventListener('error', onPhotoError, true));

    const content = element.querySelector('[data-role="content"]');
    /* Transporte: o atributo data-people (escapado como atributo HTML pelo
     * render; o DOM devolve o valor já desserializado). */
    let accounts = [];
    try {
      accounts = normalizePeopleList(JSON.parse(element.getAttribute('data-people') ?? '[]'));
    } catch {
      accounts = [];
    }
    if (!content || !accounts.length) continue;

    const urlFor = (account) => `${base}/_api/SP.UserProfiles.PeopleManager/GetPropertiesFor(accountName=@v)?@v='${encodeURIComponent(account).replace(/'/g, "''")}'`;
    /* Erros parciais: cada pessoa isolada; a falha de uma não derruba a
     * lista — quem falha vira cartão de indisponível. Cancelado => nada
     * é pintado (a instância já saiu da página). */
    const requests = accounts.map(async (account) => {
      for (const form of accountRequestForms(account)) {
        if (controller.signal.aborted) throw controller.signal.reason;
        const payload = await fetchJson(urlFor(form), controller.signal);
        if (controller.signal.aborted) throw controller.signal.reason;
        const profile = mapProfile(payload);
        if (profile.displayName) return { account, profile };
      }
      return { account, profile: null };
    });
    Promise.allSettled(requests).then((results) => {
      if (controller.signal.aborted) return;
      const cards = [];
      const profiles = [];
      let failures = 0;
      results.forEach((result, index) => {
        const account = accounts[index];
        if (result.status === 'fulfilled' && result.value.profile && result.value.profile.displayName) {
          const profile = result.value.profile;
          profiles.push({ profile, index });
          cards.push(cardHtml(profile, base, { showPhotos, nativeProfile: nativeAvailable, index }));
          return;
        }
        failures += 1;
        cards.push(unavailableHtml(account));
      });
      if (!cards.length) {
        content.innerHTML = errorHtml();
        return;
      }
      content.innerHTML = `<div class="mod-mj-people__grid">${cards.join('')}</div>`;
      if (nativeAvailable) {
        for (const { profile, index } of profiles) {
          const slot = content.querySelector(`[data-profile-index="${index}"]`);
          if (!slot) continue;
          const accountUpn = String(profile.account || '').replace(/^i:0#\.f\|membership\|/i, '');
          const upn = /^[^\s@|]+@[^\s@|]+$/.test(accountUpn) ? accountUpn : profile.email;
          Promise.resolve().then(() => {
            if (controller.signal.aborted) return null;
            return host.attach({ element: slot, person: { upn, displayName: profile.displayName }, signal: controller.signal });
          }).then((handle) => {
            if (!handle) return;
            if (typeof handle.dispose !== 'function') throw new TypeError('Invalid profile attachment.');
            if (controller.signal.aborted) handle.dispose();
            else cleanups.push(() => handle.dispose());
          }).catch(() => {
            if (controller.signal.aborted) return;
            slot.textContent = 'Cartão nativo indisponível';
            slot.setAttribute('role', 'status');
          });
        }
      }
      if (failures) {
        content.insertAdjacentHTML('beforeend', `<p class="mod-mj-people__note" role="note">${failures} perfil(is) não puderam ser carregado(s).</p>`);
      }
    });
  }
  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    for (const cleanup of cleanups) { try { cleanup(); } catch { /* One attachment cannot prevent another instance cleanup. */ } }
  };
}

const peopleModule = {
  name: 'mod_people',
  settings: { title: '', people: [], showPhotos: true },
  settingsSchema: [
    { name: 'title', type: 'text', label: 'Título próprio da seção (vazio oculta)' },
    { name: 'people', type: 'people', label: 'Pessoas' },
    { name: 'showPhotos', type: 'boolean', label: 'Mostrar fotos' }
  ],
  render(context = {}) { return renderPeople(context); },
  bind(root, context = {}) { return bindPeople(root, context); }
};

export default peopleModule;
