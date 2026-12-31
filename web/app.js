'use strict';
/* Notiziario — interfaccia. Dati da /api/news e /api/config (server.py). */

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const normTxt = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

const SCOPE = { nazionale: 'Nazionale', internazionale: 'Internazionale' };
const PALETTE = ['#B42318', '#C2410C', '#A16207', '#15803D', '#0E7490', '#1D4ED8', '#6D28D9', '#BE185D', '#7C4A2D', '#334155'];
const PAGE = 60;

const S = {
  news: null, config: null, error: null, loading: false,
  scope: 'entrambe', q: '', src: 'tutte', limit: PAGE,
  byId: null, rendered: new Map(), tickerGen: null,
  saved: null, savedError: null, savedRead: 'tutte', savedTag: '', newFamilyFor: null, manageOpen: false,
  cloud: { state: '', msg: '' },
};

/* ---------------- dati ---------------- */
async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  let r;
  try { r = await fetch(path, init); } catch {
    throw new Error('Il server del notiziario non risponde. Avvialo con Avvia-Notiziario.cmd e ricarica la pagina.');
  }
  let j = {};
  try { j = await r.json(); } catch { /* risposta vuota */ }
  if (!r.ok) throw new Error(j.error || `Il server ha risposto con un errore (${r.status}).`);
  return j;
}

/* Due modalità:
   - "server": c'è server.py in locale, fonti e temi stanno in config.json;
   - "static": sito pubblicato (GitHub Pages), le notizie arrivano da data/*.json
     generati da GitHub Actions; temi personali e fonti nascoste restano nel browser. */
let MODE = null;

async function detectMode() {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return 'static';
  try {
    const r = await fetch('/api/config', { cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) return 'server';
  } catch { /* nessun server */ }
  return 'static';
}

const LS = 'notiziario.';
function lsGet(k, def) { try { return JSON.parse(localStorage.getItem(LS + k)) ?? def; } catch { return def; } }
function lsSet(k, v) { localStorage.setItem(LS + k, JSON.stringify(v)); }

async function fetchJSON(url) {
  const r = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('Le notizie non sono ancora disponibili: il sito viene aggiornato ogni 30 minuti, riprova più tardi.');
  return r.json();
}

function applyLocal() {
  const hidden = new Set(lsGet('hiddenSources', []));
  const sources = S.baseConfig.sources.map((s) => ({ ...s, enabled: !hidden.has(s.id) }));
  const on = new Set(sources.filter((s) => s.enabled).map((s) => s.id));
  const items = S.rawNews.items.filter((i) => on.has(i.source));
  const ids = new Set(items.map((i) => i.id));
  const clusters = S.rawNews.clusters.filter((c) => ids.has(c.lead))
    .map((c) => ({ ...c, items: c.items.filter((id) => ids.has(id)) }));
  S.news = { ...S.rawNews, items, clusters };
  // temi del sito (da config.json del repository) + temi creati in questo browser
  const local = lsGet('themes', []);
  const hiddenThemes = new Set(lsGet('hiddenThemes', []));
  const shared = (S.baseConfig.customThemes || [])
    .filter((t) => !hiddenThemes.has(t.id) && !local.some((l) => l.id === t.id))
    .map((t) => ({ ...t, shared: true }));
  S.config = { ...S.baseConfig, sources, customThemes: [...shared, ...local] };
  S.byId = null;
  S.tickerGen = null;
}

async function load(refresh = false) {
  S.loading = true;
  $('#refresh').disabled = true;
  setStatus();
  try {
    if (!MODE) MODE = await detectMode();
    // le salvate si aprono anche se le notizie del giorno non arrivano
    try { S.saved = await savedQueue.then(readSaved); S.savedError = null; } catch (e) { S.savedError = e.message; }
    if (route()[0] === 'salvate' && !S.news) renderMain();
    if (MODE === 'server') {
      const [news, config] = await Promise.all([
        api('/api/news' + (refresh ? '?refresh=1' : '')),
        api('/api/config'),
      ]);
      S.news = news; S.config = config; S.byId = null;
    } else {
      const [news, config] = await Promise.all([fetchJSON('data/news.json'), fetchJSON('data/config.json')]);
      S.rawNews = news; S.baseConfig = config;
      applyLocal();
    }
    S.error = null;
    if (refresh) toast('Notizie aggiornate');
    attempt(finishAccess);
    syncSoon();
  } catch (e) {
    S.error = e.message;
  }
  S.loading = false;
  $('#refresh').disabled = false;
  render();
  attempt(saveFromLink);
}

async function reloadConfig() {
  if (MODE === 'server') S.config = await api('/api/config');
  else applyLocal();
}

function newThemeId(name) {
  return 't-' + normTxt(name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) + '-' + Math.random().toString(16).slice(2, 6);
}

/* Temi salvati nel browser; un tema del sito modificato qui diventa una copia locale */
function localThemesWith(themeId) {
  const list = lsGet('themes', []);
  if (!list.some((t) => t.id === themeId)) {
    const shared = (S.baseConfig?.customThemes || []).find((t) => t.id === themeId);
    if (shared) list.push(JSON.parse(JSON.stringify(shared)));
  }
  return list;
}

/* Operazioni su temi e fonti, valide in entrambe le modalità */
const store = {
  async saveTheme(draft) {
    if (MODE === 'server') return (await api('/api/themes', { method: 'POST', body: draft })).theme;
    const list = lsGet('themes', []);
    const th = { ...draft, id: draft.id || newThemeId(draft.name) };
    const i = list.findIndex((t) => t.id === th.id);
    delete th.shared;
    if (i >= 0) { th.pinned = list[i].pinned || []; list[i] = th; } else { th.pinned = draft.pinned || []; list.push(th); }
    lsSet('themes', list);
    return th;
  },
  async deleteTheme(id) {
    if (MODE === 'server') return api(`/api/themes/${encodeURIComponent(id)}`, { method: 'DELETE' });
    lsSet('themes', lsGet('themes', []).filter((t) => t.id !== id));
    if ((S.baseConfig.customThemes || []).some((t) => t.id === id)) {
      lsSet('hiddenThemes', [...new Set([...lsGet('hiddenThemes', []), id])]);
    }
  },
  async pin(themeId, item) {
    if (MODE === 'server') return api(`/api/themes/${encodeURIComponent(themeId)}/pin`, { method: 'POST', body: { item } });
    const list = localThemesWith(themeId);
    const th = list.find((t) => t.id === themeId);
    if (!th) throw new Error('Tema non trovato.');
    th.pinned = th.pinned || [];
    if (!th.pinned.some((p) => p.id === item.id)) {
      const keep = {};
      ['id', 'title', 'link', 'summary', 'image', 'ts', 'date', 'source', 'sourceName', 'outlet', 'themes', 'scope']
        .forEach((k) => { keep[k] = item[k]; });
      th.pinned.unshift(keep);
    }
    lsSet('themes', list);
  },
  async unpin(themeId, id) {
    if (MODE === 'server') return api(`/api/themes/${encodeURIComponent(themeId)}/unpin`, { method: 'POST', body: { id } });
    const list = localThemesWith(themeId);
    const th = list.find((t) => t.id === themeId);
    if (th) th.pinned = (th.pinned || []).filter((p) => p.id !== id);
    lsSet('themes', list);
  },
  async toggleSource(id) {
    if (MODE === 'server') return api(`/api/sources/${encodeURIComponent(id)}/toggle`, { method: 'POST' });
    const hidden = new Set(lsGet('hiddenSources', []));
    if (hidden.has(id)) hidden.delete(id); else hidden.add(id);
    lsSet('hiddenSources', [...hidden]);
  },
};

const byId = () => S.byId || (S.byId = new Map(S.news.items.map((i) => [i.id, i])));
const baseThemes = () => (S.news ? S.news.themes : []);
const customThemes = () => (S.config ? S.config.customThemes : []);
const themeById = (id) => baseThemes().find((t) => t.id === id) || customThemes().find((t) => t.id === id);
const themeColor = (id) => themeById(id)?.color || '#475569';
const isCustom = (t) => customThemes().includes(t);
const sourceName = (id) => S.config?.sources.find((s) => s.id === id)?.name || id;

function kwRegex(k) {
  const n = normTxt(k).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[^a-z0-9])' + n);
}

/* Notizie di un tema personale: temi scelti OR parole chiave, limitati a fonti/ambito, più quelle salvate a mano */
function customItems(ct) {
  const kws = (ct.keywords || []).filter(Boolean).map(kwRegex);
  const ths = new Set(ct.themes || []);
  const srcs = new Set(ct.sources || []);
  const noRule = !kws.length && !ths.size;
  const found = (S.news?.items || []).filter((it) => {
    if (srcs.size && !srcs.has(it.source)) return false;
    if (ct.scope && ct.scope !== 'tutte' && it.scope !== ct.scope) return false;
    if (noRule) return srcs.size > 0;
    if (it.themes.some((t) => ths.has(t))) return true;
    if (kws.length) {
      const txt = normTxt(it.title + ' ' + (it.summary || '') + ' ' + (it.titleOriginal || ''));
      return kws.some((r) => r.test(txt));
    }
    return false;
  });
  const pinIds = new Set((ct.pinned || []).map((p) => p.id));
  const ids = new Set(found.map((i) => i.id));
  const pinnedOnly = (ct.pinned || []).filter((p) => !ids.has(p.id)).map((p) => ({ ...p, pinned: true }));
  return [...pinnedOnly, ...found.map((i) => (pinIds.has(i.id) ? { ...i, pinned: true } : i))]
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

function themeItems(id) {
  const ct = customThemes().find((t) => t.id === id);
  if (ct) return customItems(ct);
  // le notizie cercate apposta per i temi personali restano nei loro temi
  return (S.news?.items || []).filter((i) => !i.topic && i.themes.includes(id));
}

const gnSearchURL = (q) => `https://news.google.com/search?q=${encodeURIComponent(q)}&hl=it&gl=IT&ceid=IT:it`;
const gnLink = (q, label) => `<a href="${esc(gnSearchURL(q))}" target="_blank" rel="noopener noreferrer">${label || `Cerca “${esc(q)}” su Google News`}</a>`;

const scoped = (items) => (S.scope === 'entrambe' ? items : items.filter((i) => i.scope === S.scope));
function searched(items) {
  if (!S.q) return items;
  const q = normTxt(S.q);
  return items.filter((i) => normTxt(`${i.title} ${i.summary || ''} ${i.outlet || ''} ${i.titleOriginal || ''}`).includes(q));
}
const bySource = (items) => (S.src === 'tutte' ? items : items.filter((i) => i.source === S.src));

function ago(ts) {
  if (!ts) return '';
  const s = Date.now() / 1000 - ts;
  if (s < 90) return 'adesso';
  if (s < 3600) return `${Math.round(s / 60)} min fa`;
  if (s < 86400) { const h = Math.round(s / 3600); return h === 1 ? '1 ora fa' : `${h} ore fa`; }
  if (s < 172800) return 'ieri';
  return new Date(ts * 1000).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
}

function route() {
  return location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
}

/* ---------------- frammenti ---------------- */
const tagHTML = (id) => {
  const t = themeById(id);
  return t ? `<a class="tag" href="#/tema/${esc(id)}" style="--c:${esc(t.color)}">${esc(t.name)}</a>` : '';
};
const extLink = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
/* Articoli in altre lingue: si aprono già tradotti in italiano (i link di Google News restano diretti) */
const isForeign = (it) => it.lang && it.lang !== 'it';
function artURL(it) {
  if (!isForeign(it) || /news\.google\./.test(it.link)) return it.link;
  return `https://translate.google.com/translate?sl=${encodeURIComponent(it.lang)}&tl=it&u=${encodeURIComponent(it.link)}`;
}
const artLink = (it) => `<a href="${esc(artURL(it))}" target="_blank" rel="noopener noreferrer"${it.titleOriginal ? ` title="${esc(it.titleOriginal)}"` : ''}>${esc(it.title)}</a>`;
const origLink = (it) => isForeign(it)
  ? `<a class="orig" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer" lang="${esc(it.lang)}">Originale in inglese</a>` : '';

function clusterHTML(c, isLead) {
  const map = byId();
  const L = map.get(c.lead);
  if (!L) return '';
  const color = themeColor(c.themes[0]);
  const members = c.items.map((id) => map.get(id)).filter(Boolean);
  const sq = Math.min(c.coverage, 16);
  const listId = `o-${c.id}`;
  const cover = `
    <div class="cover">
      <span class="meter" aria-hidden="true">${'<i></i>'.repeat(sq)}</span>
      <span>Riportata da ${c.coverage} testate</span>
      <span>${ago(c.ts)}</span>
      <span>${SCOPE[c.scope]}</span>
      <button class="linkbtn" type="button" data-toggle="${listId}" aria-expanded="false" aria-controls="${listId}">Mostra gli articoli (${members.length})</button>
    </div>`;
  const list = `<ul class="outlets" id="${listId}" hidden>${members.map((m) =>
    `<li><b>${esc(m.outlet || m.sourceName)}</b> ${artLink(m)}</li>`).join('')}</ul>`;
  if (isLead) {
    const img = L.image ? `<img src="${esc(L.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '';
    return `<article class="lead" style="--c:${color}">${img}
      <div class="inner">
        <h3>${artLink(L)}</h3>
        ${L.summary ? `<p class="sum">${esc(L.summary)}</p>` : ''}
        ${cover}
        <div class="meta" style="margin-top:10px">${c.themes.map(tagHTML).join('')}</div>
        ${list}
      </div>${saveBtn(L)}</article>`;
  }
  return `<article class="story" style="--c:${color}"><h3>${artLink(L)}</h3>${cover}${list}${saveBtn(L)}</article>`;
}

function miniHTML(it) {
  return `<li>${artLink(it)}
    <span class="meta"><span class="src">${esc(it.outlet || it.sourceName)}</span><span>${ago(it.ts)}</span>${origLink(it)}</span>${saveBtn(it)}</li>`;
}

function cardHTML(it, customId) {
  S.rendered.set(it.id, it);
  const color = themeColor(it.themes?.[0]);
  const customs = customThemes();
  let action = '';
  if (customId && it.pinned) {
    action = `<button class="btn ghost" type="button" data-unpin="${esc(it.id)}" data-theme="${esc(customId)}">Rimuovi dal tema</button>`;
  } else if (customs.length) {
    action = `<label><span class="sr">Aggiungi a un tuo tema</span>
      <select data-pin="${esc(it.id)}"><option value="">Aggiungi a un tema…</option>
      ${customs.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></label>`;
  }
  const img = it.image
    ? `<a class="thumb" href="${esc(artURL(it))}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true"><img src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.closest('.card').classList.remove('has-img');this.parentNode.remove()"></a>`
    : '';
  const via = it.outlet && it.outlet !== it.sourceName ? `<span>via ${esc(it.sourceName)}</span>` : '';
  return `<article class="card${it.image ? ' has-img' : ''}" style="--c:${color}">
    ${img}
    <div>
      <h3>${artLink(it)}</h3>
      ${it.summary ? `<p class="sum">${esc(it.summary)}</p>` : ''}
      <div class="meta">
        <span class="src">${esc(it.outlet || it.sourceName)}</span>${via}${it.also?.length ? `<span>anche su ${esc(it.also.join(', '))}</span>` : ''}
        <span>${ago(it.ts)}</span><span>${SCOPE[it.scope] || ''}</span>
        ${(it.themes || []).map(tagHTML).join('')}
        ${origLink(it)}
        ${it.pinned ? '<span>Aggiunta da te</span>' : ''}
      </div>
    </div>
    <div class="actions">${action}</div>
    ${saveBtn(it)}
  </article>`;
}

/* ---------------- pagine ---------------- */
function renderHome() {
  const map = byId();
  let clusters = S.news.clusters.filter((c) => S.scope === 'entrambe' || c.scope === S.scope);
  if (S.q) {
    const q = normTxt(S.q);
    clusters = clusters.filter((c) => c.items.some((id) => normTxt(map.get(id)?.title).includes(q)));
  }
  const core = S.news.coreSources.map(sourceName);
  const coreTxt = core.length === 2 ? `sia da ${core[0]} sia da ${core[1]}` : `da più fonti principali (${core.join(', ')})`;

  let h = `<section class="common" aria-labelledby="common-h">
    <div class="section-head"><h2 id="common-h">Le notizie in comune</h2>
    <p>Storie delle ultime 48 ore riportate ${esc(coreTxt)}, ordinate per numero di testate e attualità.</p></div>`;
  if (!clusters.length) {
    h += `<p class="empty">Nessuna storia in comune ${S.scope !== 'entrambe' ? 'per questo ambito ' : ''}in questo momento. Prova con “Aggiorna” fra qualche minuto.</p>`;
  } else {
    h += `<div class="common-grid">${clusterHTML(clusters[0], true)}
      <div class="stories">${clusters.slice(1, 8).map((c) => clusterHTML(c, false)).join('')}</div></div>`;
  }
  h += '</section>';

  const cols = S.scope === 'entrambe' ? ['nazionale', 'internazionale'] : [S.scope];
  const order = [...baseThemes().filter((t) => t.id !== 'altro'), ...customThemes(), ...baseThemes().filter((t) => t.id === 'altro')];
  h += `<section class="scopes" style="--cols:${cols.length}" aria-label="Notizie per tema">`;
  for (const sc of cols) {
    h += `<div class="scope-col"><h2>${SCOPE[sc]}</h2><p>${sc === 'nazionale' ? 'Le notizie più recenti dall’Italia, tema per tema.' : 'Le notizie più recenti dal mondo, tema per tema.'}</p>`;
    let any = false;
    for (const t of order) {
      const its = searched(themeItems(t.id).filter((i) => i.scope === sc));
      if (!its.length) continue;
      any = true;
      h += `<div class="tblock" style="--c:${esc(t.color)}"><header><h3>${esc(t.name)}</h3>
        <a href="#/tema/${esc(t.id)}">Tutte (${its.length})</a></header>
        <ul class="mini">${its.slice(0, 4).map(miniHTML).join('')}</ul></div>`;
    }
    if (!any) h += S.q
      ? `<p class="empty">Nessuna delle notizie raccolte parla di “${esc(S.q)}”. ${gnLink(S.q)}.</p>`
      : '<p class="empty">Nessuna notizia trovata.</p>';
    h += '</div>';
  }
  return h + '</section>';
}

function renderList(items, customId) {
  const pool = searched(scoped(items));
  const counts = new Map();
  pool.forEach((i) => counts.set(i.source, (counts.get(i.source) || 0) + 1));
  if (S.src !== 'tutte' && !counts.has(S.src)) S.src = 'tutte';
  const shown = bySource(pool);
  let h = '<div class="filters" role="group" aria-label="Filtra per fonte">';
  h += `<button type="button" class="chip" data-chip-src="tutte" aria-pressed="${S.src === 'tutte'}">Tutte le fonti (${pool.length})</button>`;
  for (const [id, n] of counts) {
    h += `<button type="button" class="chip" data-chip-src="${esc(id)}" aria-pressed="${S.src === id}">${esc(sourceName(id))} (${n})</button>`;
  }
  h += '</div>';
  if (!shown.length) {
    const ct = customId ? customThemes().find((t) => t.id === customId) : null;
    if (S.q) {
      h += `<p class="empty">Nessuna delle notizie raccolte parla di “${esc(S.q)}”. ${gnLink(S.q)}, oppure seleziona “Entrambe” in alto.</p>`;
    } else if (ct?.keywords?.length && !items.length) {
      const q = ct.keywords.map((k) => (k.includes(' ') ? `"${k}"` : k)).join(' OR ');
      h += `<p class="empty">Nessuna delle notizie raccolte negli ultimi giorni contiene ${ct.keywords.length === 1 ? 'la parola chiave' : 'le parole chiave'} del tema.
        ${MODE === 'server' ? 'Il Notiziario le cerca anche su Google News: se non compare nulla, in questi giorni non ne parla nessuno. ' : ''}${gnLink(q, 'Cerca su Google News')}.</p>`;
    } else {
      h += '<p class="empty">Nessuna notizia corrisponde ai filtri scelti. Prova a selezionare “Entrambe” in alto.</p>';
    }
    return h;
  }
  h += `<div class="list">${shown.slice(0, S.limit).map((i) => cardHTML(i, customId)).join('')}</div>`;
  if (shown.length > S.limit) {
    h += `<div class="more"><button type="button" class="btn ghost" data-more>Mostra altre notizie (${shown.length - S.limit})</button></div>`;
  }
  return h;
}

function renderTheme(id) {
  const t = themeById(id);
  if (!t) return '<p class="empty">Questo tema non esiste più. <a href="#/">Torna alla prima pagina</a>.</p>';
  let h = '';
  if (isCustom(t)) {
    const parts = [];
    if (t.themes?.length) parts.push('temi: ' + t.themes.map((x) => themeById(x)?.name || x).join(', '));
    if (t.keywords?.length) parts.push('parole chiave: ' + t.keywords.join(', '));
    if (t.sources?.length) parts.push('solo da: ' + t.sources.map(sourceName).join(', '));
    if (t.scope && t.scope !== 'tutte') parts.push('ambito ' + SCOPE[t.scope].toLowerCase());
    h += `<div class="section-head"><p>${t.shared ? 'Tema proposto dal sito: raccoglie' : 'Il tuo tema raccoglie'} ${esc(parts.join('; ') || 'solo le notizie aggiunte a mano')}.</p>
      <a class="btn ghost" href="#/temi/${esc(t.id)}/modifica">Modifica il tema</a></div>`;
  }
  return h + renderList(themeItems(id), isCustom(t) ? t.id : null);
}

function renderSources() {
  const stats = S.news?.stats || {};
  const themeOpts = baseThemes().filter((t) => t.id !== 'altro')
    .map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
  let h = `<div class="panel"><h2>Le tue fonti</h2>
    <p>RaiNews e Google News sono le fonti principali: la prima pagina mostra le storie che riportano entrambe. ${MODE === 'static'
      ? 'Togli la spunta a una fonte per nasconderla da tutte le pagine: la scelta vale solo su questo browser.'
      : 'Disattiva una fonte per toglierla da tutte le pagine.'}</p>
    <ul class="srclist">`;
  for (const s of S.config.sources) {
    const st = stats[s.id] || { items: 0, errors: [] };
    const on = s.enabled !== false;
    const info = [`${s.feeds.length} ${s.feeds.length === 1 ? 'feed' : 'feed'}`];
    if (on) info.push(`${st.items} notizie ora`);
    if (s.core) info.push('fonte principale');
    if (s.scope && s.scope !== 'auto') info.push(`ambito ${SCOPE[s.scope].toLowerCase()}`);
    h += `<li class="srcitem" style="--c:${esc(s.color)}"><span class="swatch"></span>
      <div><div class="name">${esc(s.name)}</div><div class="info">${esc(info.join(', '))}</div>
      ${on && st.errors?.length ? `<div class="err">${st.errors.length} feed non raggiungibili ora (${esc(st.errors[0].error)})</div>` : ''}</div>
      <div class="ctrl"><label class="toggle"><input type="checkbox" data-toggle-src="${esc(s.id)}" ${on ? 'checked' : ''}> Attiva</label>
      ${s.builtin || MODE === 'static' ? '' : `<button type="button" class="btn danger" data-del-src="${esc(s.id)}">Elimina</button>`}</div></li>`;
  }
  h += '</ul></div>';
  if (MODE === 'static') {
    const repo = S.config.repo;
    h += `<div class="panel"><h2>Aggiungere altri siti</h2>
      <p>In questa versione web le fonti sono le stesse per tutti e le notizie vengono raccolte ogni 30 minuti.
      Il proprietario del sito aggiunge nuove fonti nel file <code>fonti.json</code> del repository${repo
        ? ` (<a href="https://github.com/${esc(repo)}/edit/main/fonti.json" target="_blank" rel="noopener noreferrer">modifica fonti.json su GitHub</a>)` : ''}:
      al successivo aggiornamento compaiono qui per tutti.</p></div>`;
    return h;
  }
  h += `

  <div class="panel"><h2>Aggiungi un sito</h2>
    <p>Incolla l’indirizzo di un sito di notizie o direttamente del suo feed RSS. Cerco io il feed nella pagina.</p>
    <form class="form" id="addSource">
      <label class="field">Indirizzo del sito o del feed
        <input name="url" type="url" inputmode="url" required placeholder="https://www.ansa.it">
      </label>
      <div class="row">
        <label class="field">Nome <small>Facoltativo: se lo lasci vuoto uso il titolo del feed.</small>
          <input name="name" type="text" maxlength="60"></label>
        <label class="field">Ambito
          <select name="scope"><option value="auto">Automatico, in base al testo</option>
          <option value="nazionale">Sempre nazionale</option><option value="internazionale">Sempre internazionale</option></select></label>
        <label class="field">Tema prevalente
          <select name="theme"><option value="auto">Automatico, in base al testo</option>${themeOpts}</select></label>
      </div>
      <div class="form-actions"><button class="btn" type="submit">Aggiungi la fonte</button></div>
    </form>
  </div>

  <div class="panel"><h2>Segui un argomento su Google News</h2>
    <p>Aggiunge come fonte i risultati di Google News degli ultimi due giorni per le parole che scrivi.</p>
    <form class="form" id="addSearch">
      <div class="row">
        <label class="field">Parole da cercare <input name="q" type="text" required placeholder="esplorazione spaziale"></label>
        <label class="field">Tema prevalente
          <select name="theme"><option value="auto">Automatico, in base al testo</option>${themeOpts}</select></label>
      </div>
      <div class="form-actions"><button class="btn" type="submit">Segui l’argomento</button></div>
    </form>
  </div>`;
  return h;
}

function renderEditor(id) {
  const existing = id ? customThemes().find((x) => x.id === id) : null;
  if (id && !existing) return '<p class="empty">Questo tema non esiste più. <a href="#/temi/nuovo">Creane uno nuovo</a>.</p>';
  const d = existing || { name: '', color: PALETTE[customThemes().length % PALETTE.length], themes: [], keywords: [], sources: [], scope: 'tutte' };
  const themeChecks = baseThemes().filter((t) => t.id !== 'altro').map((t) =>
    `<label class="check" style="--c:${esc(t.color)}"><input type="checkbox" name="themes" value="${esc(t.id)}" ${d.themes.includes(t.id) ? 'checked' : ''}>${esc(t.name)}</label>`).join('');
  const srcChecks = S.config.sources.map((s) =>
    `<label class="check" style="--c:${esc(s.color)}"><input type="checkbox" name="sources" value="${esc(s.id)}" ${d.sources.includes(s.id) ? 'checked' : ''}>${esc(s.name)}</label>`).join('');
  const colors = PALETTE.map((c, i) =>
    `<label style="--c:${c}"><input type="radio" name="color" value="${c}" ${c === d.color ? 'checked' : ''} aria-label="Colore ${i + 1}"></label>`).join('');
  return `<div class="panel">
    <p>Un tema tuo unisce i temi che scegli e le notizie che contengono le tue parole chiave. Puoi anche aggiungerci a mano singole notizie da qualsiasi elenco.${MODE === 'static' ? ' I tuoi temi restano salvati in questo browser.' : ''}</p>
    <form class="form" id="themeForm" data-id="${esc(existing?.id || '')}">
      <div class="row">
        <label class="field">Nome del tema <input name="name" type="text" maxlength="40" value="${esc(d.name)}" placeholder="Spazio e universo"></label>
        <div class="field">Colore<div class="colors" role="radiogroup" aria-label="Colore del tema">${colors}</div></div>
      </div>
      <fieldset class="checks"><legend>Temi da unire</legend>${themeChecks}</fieldset>
      <label class="field">Parole chiave <small>Separate da virgola. Entra nel tema ogni notizia che ne contiene almeno una.</small>
        <input name="keywords" type="text" value="${esc(d.keywords.join(', '))}" placeholder="marte, telescopio, astronauti"></label>
      <fieldset class="checks"><legend>Solo da queste fonti <small style="font-weight:400;color:var(--muted)">(nessuna scelta = tutte)</small></legend>${srcChecks}</fieldset>
      <label class="field" style="max-width:320px">Ambito
        <select name="scope">
          <option value="tutte" ${d.scope === 'tutte' ? 'selected' : ''}>Nazionale e internazionale</option>
          <option value="nazionale" ${d.scope === 'nazionale' ? 'selected' : ''}>Solo nazionale</option>
          <option value="internazionale" ${d.scope === 'internazionale' ? 'selected' : ''}>Solo internazionale</option>
        </select></label>
      <div class="preview" id="preview" aria-live="polite"></div>
      <div class="form-actions">
        <button class="btn" type="submit">${existing ? 'Salva le modifiche' : 'Crea il tema'}</button>
        <a class="btn ghost" href="${existing ? `#/tema/${esc(existing.id)}` : '#/'}" style="text-decoration:none">Annulla</a>
        ${existing ? `<button class="btn danger" type="button" data-del-theme="${esc(existing.id)}">Elimina il tema</button>` : ''}
      </div>
    </form></div>`;
}

function readThemeForm(form) {
  const fd = new FormData(form);
  return {
    id: form.dataset.id || undefined,
    name: String(fd.get('name') || '').trim(),
    color: fd.get('color') || PALETTE[0],
    themes: fd.getAll('themes'),
    keywords: String(fd.get('keywords') || '').split(',').map((s) => s.trim()).filter(Boolean),
    sources: fd.getAll('sources'),
    scope: fd.get('scope') || 'tutte',
    pinned: customThemes().find((t) => t.id === form.dataset.id)?.pinned || [],
  };
}

function updatePreview() {
  const form = $('#themeForm');
  const box = $('#preview');
  if (!form || !box || !S.news) return;
  const draft = readThemeForm(form);
  if (!draft.themes.length && !draft.keywords.length && !draft.sources.length) {
    box.innerHTML = '<p class="empty">Scegli almeno un tema, una parola chiave o una fonte per vedere quali notizie entrano.</p>';
    return;
  }
  const its = customItems(draft);
  box.innerHTML = `<h3>${its.length} notizie entrano ora in questo tema</h3>
    <ul>${its.slice(0, 6).map((i) => `<li>${esc(i.title)} <span class="meta" style="display:inline">${esc(i.outlet || i.sourceName)}</span></li>`).join('')}</ul>`;
}

/* ---------------- notizie salvate ----------------
   Raccolta personale: sul PC sta in salvate.json (fuori da GitHub), sul sito nel browser;
   se chi legge lo collega, una copia sta nel suo OneDrive o Google Drive.
   { items: [notizia + savedAt, family, tags, read, m], families: [{ id, name, color, m }],
     gone: { id notizia: quando }, goneFamilies: { id famiglia: quando } } */
const SAVED_KEYS = ['id', 'title', 'link', 'summary', 'image', 'ts', 'source', 'sourceName', 'outlet', 'themes', 'scope', 'lang', 'titleOriginal'];
const SAVE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="bm" d="M6.5 3.5h11a1.5 1.5 0 0 1 1.5 1.5v15.5l-7-4.6-7 4.6V5a1.5 1.5 0 0 1 1.5-1.5z"/><path class="ck" d="M8.6 9.6l2.5 2.5 4.4-4.7"/></svg>';
const isHttp = (u) => /^https?:\/\//i.test(u || '');
const cleanTag = (s) => String(s || '').replace(/[#,]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
const cleanFamily = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 40);

/* Controlla la raccolta letta da file o dal browser: un file importato può contenere qualsiasi cosa */
function cleanSaved(doc) {
  const families = [];
  for (const f of Array.isArray(doc?.families) ? doc.families : []) {
    const name = cleanFamily(f?.name);
    if (!name || !f.id || families.some((x) => x.id === String(f.id))) continue;
    families.push({ id: String(f.id), name, color: /^#[0-9a-f]{6}$/i.test(f.color) ? f.color : PALETTE[families.length % PALETTE.length], m: Number(f.m) || 1 });
  }
  const items = [];
  const seen = new Set();
  for (const raw of Array.isArray(doc?.items) ? doc.items : []) {
    if (!raw?.id || !raw.title || !isHttp(raw.link) || seen.has(String(raw.id))) continue;
    const it = {};
    SAVED_KEYS.forEach((k) => { if (raw[k] !== undefined && raw[k] !== null) it[k] = raw[k]; });
    it.id = String(raw.id);
    seen.add(it.id);
    if (!isHttp(it.image)) delete it.image;
    it.themes = (Array.isArray(raw.themes) ? raw.themes : []).filter((t) => typeof t === 'string');
    it.savedAt = Number(raw.savedAt) || 0;
    it.family = families.some((f) => f.id === raw.family) ? raw.family : '';
    it.tags = [...new Set((Array.isArray(raw.tags) ? raw.tags : []).map(cleanTag).filter(Boolean))];
    it.read = !!raw.read;
    it.m = Number(raw.m) || it.savedAt * 1000 || 1;
    items.push(it);
  }
  const times = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, t]) => Number(t) > 0).map(([id, t]) => [id, Number(t)]));
  return { v: 2, items, families, gone: times(doc?.gone), goneFamilies: times(doc?.goneFamilies) };
}

async function readSaved() {
  return cleanSaved(MODE === 'server' ? await api('/api/saved') : lsGet('salvate', {}));
}
async function writeSaved(doc) {
  if (MODE === 'server') { await api('/api/saved', { method: 'POST', body: doc }); return; }
  try { lsSet('salvate', doc); } catch {
    throw new Error('Non riesco a salvare: la memoria di questo browser è piena o bloccata.');
  }
}

/* Ogni modifica rilegge la raccolta, così due schede aperte non si cancellano le notizie a vicenda */
let savedQueue = Promise.resolve();
function withSaved(fn) {
  const job = savedQueue.then(async () => { S.saved = await fn(await readSaved()); return S.saved; });
  savedQueue = job.catch(() => {});
  return job;
}
async function changeSaved(fn) {
  await withSaved(async (doc) => {
    const before = copySaved(doc);
    fn(doc);
    stampSaved(before, doc);
    await writeSaved(doc);
    return doc;
  });
  syncSoon();
}

const savedItems = () => S.saved?.items || [];
const families = () => S.saved?.families || [];
const familyById = (id) => families().find((f) => f.id === id);
const allTags = () => {
  const n = new Map();
  savedItems().forEach((i) => i.tags.forEach((t) => n.set(t, (n.get(t) || 0) + 1)));
  return [...n].sort((a, b) => a[0].localeCompare(b[0], 'it'));
};
/* "Nasa" e "nasa" sono lo stesso tag: vale la forma già usata */
const sameTag = (a, b) => normTxt(a) === normTxt(b);

function saveBtn(it) {
  S.rendered.set(it.id, it);
  const on = savedItems().some((x) => x.id === it.id);
  return `<button type="button" class="save" data-save="${esc(it.id)}" aria-pressed="${on}" aria-label="Salva per dopo: ${esc(it.title)}" title="${on ? 'Togli dalle salvate' : 'Salva per dopo'}">${SAVE_ICON}</button>`;
}

/* Aggiorna segnalibri e contatori senza ridisegnare la pagina */
function syncSaved() {
  const ids = new Set(savedItems().map((i) => i.id));
  document.querySelectorAll('[data-save]').forEach((b) => {
    const on = ids.has(b.dataset.save);
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'Togli dalle salvate' : 'Salva per dopo';
  });
  document.querySelectorAll('[data-saved-count]').forEach((c) => { c.textContent = ids.size || ''; });
}

/* Ridisegna la pagina Salvate e rimette il cursore dov'era */
function refreshSaved(focus) {
  syncSaved();
  if (route()[0] !== 'salvate') return;
  renderMain();
  if (focus) $(focus)?.focus({ preventScroll: true });
}

/* Modifica con "Annulla": rimette com'erano solo le voci toccate, il resto può essere cambiato nel frattempo */
async function undoable(msg, fn) {
  let before;
  await changeSaved((doc) => { before = copySaved(doc); fn(doc); });
  const after = S.saved;
  refreshSaved();
  toast(msg, false, { label: 'Annulla', run: async () => {
    await changeSaved((doc) => {
      for (const list of ['families', 'items']) {
        const old = keyed(before[list]);
        const now = keyed(after[list]);
        const touched = [...new Set([...old.keys(), ...now.keys()])]
          .filter((id) => !old.has(id) || !now.has(id) || bare(old.get(id)) !== bare(now.get(id)));
        for (const id of touched) {
          const i = doc[list].findIndex((x) => x.id === id);
          if (!old.has(id)) { if (i >= 0) doc[list].splice(i, 1); }
          else if (i >= 0) doc[list][i] = old.get(id);
          else doc[list].push(old.get(id));
        }
      }
      doc.items.sort((a, b) => b.savedAt - a.savedAt);
    });
    refreshSaved();
  } });
}

async function toggleSave(id) {
  if (savedItems().some((x) => x.id === id)) {
    await undoable('Notizia tolta dalle salvate', (doc) => { doc.items = doc.items.filter((x) => x.id !== id); });
    return;
  }
  const item = S.rendered.get(id);
  if (!item) return;
  await changeSaved((doc) => {
    if (doc.items.some((x) => x.id === id)) return;
    const keep = { savedAt: Math.floor(Date.now() / 1000), family: '', tags: [], read: false };
    SAVED_KEYS.forEach((k) => { if (item[k] !== undefined && item[k] !== null) keep[k] = item[k]; });
    doc.items.unshift(keep);
  });
  if (MODE === 'static') navigator.storage?.persist?.().catch(() => {});   // chiede al browser di non cancellarla
  refreshSaved();
  const link = cloudLink();
  if (link && S.cloud.state === 'login' && cloudId(link.provider)) {
    toast('Notizia salvata su questo dispositivo', false, { label: `Ricollega ${CLOUDS[link.provider].name}`, run: () => connectCloud(link.provider) });
  } else toast('Notizia salvata', false, { label: 'Vai alle salvate', run: () => { location.hash = '#/salvate'; } });
}

/* Indirizzo #/salva/<articolo>, aperto dal segnalibro del widget per PC.
   Salva solo articoli presenti nel Notiziario: un link esterno non può aggiungere altro. */
async function saveFromLink() {
  const p = route();
  if (p[0] !== 'salva' || !S.news) return;
  history.replaceState(null, '', '#/salvate');
  const plain = (u) => { try { const x = new URL(u); return x.hostname === 'translate.google.com' ? x.searchParams.get('u') : u; } catch { return u; } };
  const link = plain(p[1] || '');
  const item = [...S.news.items, ...customThemes().flatMap((t) => t.pinned || [])].find((i) => i.link === link);
  render();
  if (savedItems().some((x) => x.link === link)) toast('Questa notizia è già tra le salvate');
  else if (!item) toast('Questa notizia non è più nel Notiziario: aprila dal widget per leggerla', true);
  else { S.rendered.set(item.id, item); await toggleSave(item.id); }
}

const editSaved = (id, fn) => changeSaved((doc) => { const it = doc.items.find((x) => x.id === id); if (it) fn(it, doc); });

function addFamily(doc, name) {
  const old = doc.families.find((f) => normTxt(f.name) === normTxt(name));
  if (old) return old;
  const f = { id: 'f-' + Math.random().toString(36).slice(2, 9), name, color: PALETTE[doc.families.length % PALETTE.length] };
  doc.families.push(f);
  return f;
}

/* ---- unione di più raccolte ----
   Ogni notizia e famiglia porta l'ora dell'ultima modifica (m); le cancellazioni restano
   annotate in gone/goneFamilies, altrimenti un altro dispositivo le farebbe ricomparire. */
const SAVED_LISTS = [['items', 'gone'], ['families', 'goneFamilies']];
const GONE_KEEP = 180 * 86400 * 1000;
const keyed = (list) => new Map(list.map((x) => [x.id, x]));
const bare = (x) => JSON.stringify({ ...x, m: 0 });
const copySaved = (doc) => JSON.parse(JSON.stringify(doc));

/* Annota cosa è cambiato rispetto a prima */
function stampSaved(before, doc) {
  const now = Date.now();
  for (const [list, gone] of SAVED_LISTS) {
    const old = keyed(before[list]);
    for (const x of doc[list]) {
      const o = old.get(x.id);
      if (!o || bare(o) !== bare(x)) {
        x.m = Math.max(now, (o?.m || 0) + 1, (doc[gone][x.id] || 0) + 1);
        delete doc[gone][x.id];
      }
      old.delete(x.id);
    }
    old.forEach((o, id) => { doc[gone][id] = Math.max(now, o.m + 1); });
  }
}

function mergeSaved(a, b) {
  const out = { v: 2 };
  for (const [list, gone] of SAVED_LISTS) {
    const del = { ...a[gone] };
    for (const [id, t] of Object.entries(b[gone])) del[id] = Math.max(del[id] || 0, t);
    const map = keyed(a[list]);
    for (const x of b[list]) {
      const mine = map.get(x.id);
      if (!mine || x.m > mine.m || (x.m === mine.m && bare(x) > bare(mine))) map.set(x.id, x);
    }
    out[list] = [...map.values()].filter((x) => x.m > (del[x.id] || 0)).map((x) => ({ ...x }));
    out[list].forEach((x) => { delete del[x.id]; });
    for (const id of Object.keys(del)) if (del[id] < Date.now() - GONE_KEEP) delete del[id];
    out[gone] = del;
  }
  // la stessa famiglia creata su due dispositivi diventa una sola
  const names = new Map();
  for (const f of [...out.families].sort((x, y) => (x.id < y.id ? -1 : 1))) {
    const first = names.get(normTxt(f.name));
    if (!first) { names.set(normTxt(f.name), f); continue; }
    out.items.forEach((i) => { if (i.family === f.id) { i.family = first.id; i.m += 1; } });
    out.families = out.families.filter((x) => x.id !== f.id);
    out.goneFamilies[f.id] = f.m + 1;
  }
  out.items.sort((x, y) => y.savedAt - x.savedAt);
  return cleanSaved(out);
}

/* Stesso contenuto, qualunque sia l'ordine */
function sameSaved(a, b) {
  const flat = (d) => JSON.stringify(SAVED_LISTS.map(([list, gone]) => [
    d[list].map((x) => JSON.stringify(Object.entries(x).sort((p, q) => (p[0] < q[0] ? -1 : 1)))).sort(),
    Object.entries(d[gone]).sort((p, q) => (p[0] < q[0] ? -1 : 1))]));
  return flat(a) === flat(b);
}

/* ---- cloud: OneDrive o Google Drive ----
   Il Notiziario parla direttamente con il cloud di chi legge, senza server in mezzo, e vede solo
   il proprio file. I codici delle app (pubblici) stanno in config.json, alla voce "cloud". */
const CLOUD_FILE = 'notiziario-salvate.json';
const MS_AUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const MS_SCOPE = 'Files.ReadWrite.AppFolder offline_access';
const G_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const G_API = 'https://www.googleapis.com';
const MS_PATH = `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${CLOUD_FILE}`;

class CloudError extends Error {
  constructor(kind, msg) { super(msg || kind); this.kind = kind; }   // login, offline, error
}

async function cloudFetch(url, token, init = {}) {
  let r;
  try { r = await fetch(url, { ...init, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers } }); } catch { throw new CloudError('offline'); }
  if (r.ok || r.status === 404) return r;
  if (r.status === 401) throw new CloudError('login');
  const txt = await r.text().catch(() => '');
  if (/serviceReadOnly|pending provisioning/i.test(txt)) throw new CloudError('error', 'OneDrive non apre la cartella del Notiziario: è un problema di Microsoft con i collegamenti nuovi. Riprova più tardi o passa a Google Drive.');
  if (r.status === 507 || /quota/i.test(txt)) throw new CloudError('error', 'Il tuo spazio nel cloud è pieno.');
  throw new CloudError('error', `Il cloud ha risposto con un errore (${r.status}). Riprova più tardi.`);
}
const mustBeOk = (r) => { if (!r.ok) throw new CloudError('error', `Il cloud ha risposto con un errore (${r.status}). Riprova più tardi.`); return r; };

const CLOUDS = {
  microsoft: {
    name: 'OneDrive',
    where: `nella cartella App del tuo OneDrive, file ${CLOUD_FILE}`,
    authURL: (id, redirect, state, challenge, again) => `${MS_AUTH}/authorize?` + new URLSearchParams({
      client_id: id, response_type: 'code', redirect_uri: redirect, response_mode: 'fragment', scope: MS_SCOPE, state,
      code_challenge: challenge, code_challenge_method: 'S256', ...(again ? {} : { prompt: 'select_account' }),
    }),
    async pull(token) {
      const r = await cloudFetch(MS_PATH, token);
      if (r.status === 404) return null;
      const url = (await r.json())['@microsoft.graph.downloadUrl'];   // /content non è permesso dal browser
      return mustBeOk(await cloudFetch(url, null, { cache: 'no-store' })).text();
    },
    async push(token, body) {
      mustBeOk(await cloudFetch(`${MS_PATH}:/content`, token, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }));
    },
  },
  google: {
    name: 'Google Drive',
    where: `nel tuo Google Drive, file ${CLOUD_FILE}`,
    authURL: (id, redirect, state, challenge, again) => 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: id, response_type: 'token', redirect_uri: redirect, scope: G_SCOPE, state, ...(again ? {} : { prompt: 'select_account' }),
    }),
    async find(token) {
      const q = new URLSearchParams({ q: `name='${CLOUD_FILE}' and trashed=false`, orderBy: 'createdTime', fields: 'files(id)' });
      return (await mustBeOk(await cloudFetch(`${G_API}/drive/v3/files?${q}`, token, { cache: 'no-store' })).json()).files?.[0]?.id;
    },
    async pull(token) {
      const id = await this.find(token);
      return id ? mustBeOk(await cloudFetch(`${G_API}/drive/v3/files/${encodeURIComponent(id)}?alt=media`, token, { cache: 'no-store' })).text() : null;
    },
    async push(token, body) {
      const id = await this.find(token);
      if (id) {
        mustBeOk(await cloudFetch(`${G_API}/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media`, token, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body }));
        return;
      }
      const cut = 'notiziario-' + Math.random().toString(36).slice(2);
      const part = (json) => `--${cut}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${json}\r\n`;
      mustBeOk(await cloudFetch(`${G_API}/upload/drive/v3/files?uploadType=multipart`, token, {
        method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${cut}` },
        body: `${part(JSON.stringify({ name: CLOUD_FILE, mimeType: 'application/json' }))}${part(body)}--${cut}--`,
      }));
    },
  },
};

const cloudId = (p) => String(S.config?.cloud?.[p] || '').trim();
const cloudLink = () => { const c = lsGet('cloud', null); return CLOUDS[c?.provider] ? c : null; };
/* Aggiorna il collegamento solo se nel frattempo non è stato cambiato o tolto */
function patchCloud(provider, data) {
  const c = cloudLink();
  if (c?.provider === provider) lsSet('cloud', { ...c, ...data });
}
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomKey = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
function redirectURL() {
  if (location.hostname === '127.0.0.1') return `http://localhost:${location.port}/accesso.html`;
  return new URL('accesso.html', location.href.split(/[?#]/)[0]).href;
}

async function connectCloud(provider) {
  const win = window.open('', '_blank', 'popup,width=520,height=680');   // subito, o il browser la blocca
  const state = randomKey() + (location.hostname === '127.0.0.1' ? '.ip' : '');
  const verifier = randomKey();
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const redirect = redirectURL();
  lsSet('accessoAtteso', { state, verifier, provider, redirect, t: Date.now() });
  const url = CLOUDS[provider].authURL(cloudId(provider), redirect, state, challenge, cloudLink()?.provider === provider);
  if (win) win.location.replace(url); else location.assign(url);
}

async function msToken(body) {
  let r;
  try { r = await fetch(`${MS_AUTH}/token`, { method: 'POST', body: new URLSearchParams({ client_id: cloudId('microsoft'), scope: MS_SCOPE, ...body }) }); } catch { throw new CloudError('offline'); }
  if (r.status >= 500) throw new CloudError('error', 'Microsoft non risponde. Riprova più tardi.');
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new CloudError('login');
  return { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000, refresh: j.refresh_token || body.refresh_token || '' };
}

/* Raccoglie la risposta lasciata da accesso.html */
async function finishAccess() {
  const res = lsGet('accesso', null);
  const wait = lsGet('accessoAtteso', null);
  if (!res) return;
  localStorage.removeItem(LS + 'accesso');
  if (!wait || res.state !== wait.state || Date.now() - wait.t > 15 * 60 * 1000) return;
  localStorage.removeItem(LS + 'accessoAtteso');
  const C = CLOUDS[wait.provider];
  if (res.error) {
    toast(res.error === 'access_denied' ? `Accesso a ${C.name} annullato.` : `${C.name} non ha accettato l’accesso (${res.error}).`, true);
    return;
  }
  let auth;
  if (wait.provider === 'google') {
    if (!res.access_token || !String(res.scope || '').split(' ').includes(G_SCOPE)) { toast('Google Drive non ha dato il permesso di salvare il file del Notiziario: riprova e lascia la spunta.', true); return; }
    auth = { token: res.access_token, exp: Date.now() + (Number(res.expires_in) - 60) * 1000, refresh: '' };
  } else auth = await msToken({ grant_type: 'authorization_code', code: res.code, redirect_uri: wait.redirect, code_verifier: wait.verifier });
  const old = cloudLink();
  lsSet('cloud', { provider: wait.provider, lastSync: old?.provider === wait.provider ? old.lastSync : 0, ...auth });
  if (await syncCloud()) toast(`${C.name} collegato: le notizie salvate sono al sicuro.`);
}

async function cloudToken(c) {
  if (c.token && c.exp > Date.now()) return c.token;
  if (c.provider !== 'microsoft' || !c.refresh) throw new CloudError('login');
  const auth = await msToken({ grant_type: 'refresh_token', refresh_token: c.refresh });
  patchCloud(c.provider, auth);
  return auth.token;
}

/* Legge dal cloud, unisce, riscrive. Restituisce true se tutto è allineato */
let syncRun = null;
let syncAgain = false;
let syncTimer;
function syncCloud() {
  if (syncRun) { syncAgain = true; return syncRun; }
  syncRun = (async () => {
    let ok;
    do { syncAgain = false; ok = await syncOnce(); } while (syncAgain && ok);
    return ok;
  })().finally(() => { syncRun = null; });
  return syncRun;
}
const syncSoon = () => { if (cloudLink()) { clearTimeout(syncTimer); syncTimer = setTimeout(syncCloud, 1200); } };

async function syncOnce() {
  const c = cloudLink();
  if (!c || !S.config) return false;
  const C = CLOUDS[c.provider];
  setCloud('sync');
  try {
    const token = await cloudToken(c);
    const txt = await C.pull(token);
    let remote = null;
    if (txt !== null) {
      try { remote = JSON.parse(txt); } catch { remote = null; }
      // meglio fermarsi che sovrascrivere un file che non si capisce
      if (!Array.isArray(remote?.items)) throw new CloudError('error', `Il file ${CLOUD_FILE} nel cloud è rovinato: rinominalo o eliminalo, poi sincronizza di nuovo.`);
      remote = cleanSaved(remote);
    }
    let changed = false;
    const merged = await withSaved(async (local) => {
      const doc = remote ? mergeSaved(local, remote) : local;
      changed = !sameSaved(doc, local);
      if (changed) await writeSaved(doc);
      return doc;
    });
    if (!remote || !sameSaved(merged, remote)) await C.push(token, JSON.stringify(merged));
    patchCloud(c.provider, { lastSync: Date.now() });
    if (changed) { if (typingInSaved()) syncSaved(); else refreshSaved(); }
    setCloud('ok');
    return true;
  } catch (e) {
    if (e.kind === 'login') patchCloud(c.provider, { token: '', exp: 0, refresh: c.exp > Date.now() ? c.refresh : '' });
    setCloud(e.kind || 'error', e.message);
    return false;
  }
}

/* Riga di stato in cima alle salvate */
function setCloud(state, msg = '') {
  S.cloud = { state, msg };
  const bar = $('#cloudBar');
  if (!bar) return;
  const had = bar.contains(document.activeElement);
  bar.outerHTML = cloudHTML();
  if (had) $('#cloudBar button:not([disabled])')?.focus({ preventScroll: true });
}

function cloudHTML() {
  const c = cloudLink();
  const btn = (p, label, ghost) => `<button type="button" class="btn${ghost ? ' ghost' : ''}" data-cloud="${p}" ${cloudId(p) ? '' : 'disabled'}>${label}</button>`;
  if (!c) {
    const off = Object.keys(CLOUDS).filter((p) => !cloudId(p)).map((p) => CLOUDS[p].name);
    return `<div class="panel cloud" id="cloudBar"><h2>Conserva le notizie nel tuo cloud</h2>
      <p>Scegli dove tenerle: le ritrovi uguali su telefono e PC. Il Notiziario usa solo il proprio file e non vede gli altri tuoi documenti. Finché non scegli, restano su questo dispositivo.</p>
      <div class="form-actions">${btn('microsoft', 'Collega OneDrive')}${btn('google', 'Collega Google Drive')}</div>
      ${off.length ? `<p class="cloud-note">${off.join(' e ')}: collegamento ancora da attivare.</p>` : ''}</div>`;
  }
  const C = CLOUDS[c.provider];
  const other = c.provider === 'google' ? 'microsoft' : 'google';
  const { state, msg } = S.cloud;
  const at = c.lastSync ? new Date(c.lastSync) : null;
  const when = at ? `${at.toDateString() === new Date().toDateString() ? 'alle' : `il ${at.toLocaleDateString('it-IT', { day: 'numeric', month: 'long' })} alle`} ${at.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}` : '';
  const text = {
    sync: 'Sincronizzo…',
    login: `Accesso scaduto: le ultime modifiche sono su questo dispositivo. Ricollega ${C.name} per inviarle.`,
    offline: 'Nessuna connessione: le modifiche restano qui e partono appena torna la rete.',
    error: msg,
  }[state] || (when ? `Sincronizzato ${when}, ${C.where}.` : 'In attesa della prima sincronizzazione.');
  return `<div class="panel cloud linked${['login', 'error'].includes(state) ? ' warn' : ''}" id="cloudBar">
    <p role="status"><strong>${C.name}</strong> ${esc(text)}</p>
    <div class="form-actions">${state === 'login' ? btn(c.provider, `Ricollega ${C.name}`) : `<button type="button" class="btn ghost" data-cloud-sync ${state === 'sync' ? 'disabled' : ''}>Sincronizza ora</button>`}
      ${cloudId(other) ? btn(other, `Passa a ${CLOUDS[other].name}`, true) : ''}
      <button type="button" class="btn ghost" data-cloud-off>Scollega</button></div></div>`;
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('#cloudBar button');
  if (!t) return;
  if (t.dataset.cloud) attempt(() => connectCloud(t.dataset.cloud));
  else if (t.hasAttribute('data-cloud-sync')) syncCloud();
  else if (t.hasAttribute('data-cloud-off')) {
    const { name } = CLOUDS[cloudLink().provider];
    localStorage.removeItem(LS + 'cloud');
    setCloud('');
    toast(`${name} scollegato: le notizie restano qui e nel file del cloud.`);
  }
});
window.addEventListener('storage', (e) => {
  if (e.key === LS + 'accesso' && e.newValue) attempt(finishAccess);
});
window.addEventListener('online', syncSoon);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - (cloudLink()?.lastSync || 0) > 60000) syncSoon();
});

/* ---- pagina ---- */
const SAVED_VIEWS = [['famiglia', 'Famiglia'], ['tema', 'Tema'], ['tag', 'Tag'], ['data', 'Data']];
const savedView = () => { const v = lsGet('savedView', 'famiglia'); return SAVED_VIEWS.some(([id]) => id === v) ? v : 'famiglia'; };

function savedDay(ts) {
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const d = day.getTime() / 1000;
  if (ts >= d) return 'Oggi';
  if (ts >= d - 86400) return 'Ieri';
  if (ts >= d - 6 * 86400) return 'Ultimi 7 giorni';
  return 'Meno recenti';
}

function savedGroups(items, view, showEmpty) {
  if (view === 'famiglia') {
    const groups = [{ name: 'Da organizzare', items: items.filter((i) => !i.family) },
      ...families().map((f) => ({ name: f.name, color: f.color, family: true, items: items.filter((i) => i.family === f.id) }))];
    return groups.filter((g) => g.items.length || (g.family && showEmpty));
  }
  const map = new Map();
  const put = (key, name, color, it) => {
    if (!map.has(key)) map.set(key, { name, color, items: [] });
    map.get(key).items.push(it);
  };
  if (view === 'tag') {
    for (const it of items) for (const t of it.tags) put(t, `#${t}`, null, it);
    const groups = [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'it'));
    const none = items.filter((i) => !i.tags.length);
    if (none.length) groups.push({ name: 'Senza tag', items: none });
    return groups;
  }
  for (const it of items) {
    if (view === 'data') put(savedDay(it.savedAt), savedDay(it.savedAt), null, it);
    else {
      const t = themeById(it.themes[0]);
      put(t?.id || 'altro', t?.name || 'Altri argomenti', t?.color, it);
    }
  }
  return [...map.values()];
}

function savedCardHTML(it) {
  const f = familyById(it.family);
  const id = esc(it.id);
  const img = it.image
    ? `<a class="thumb" href="${esc(artURL(it))}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true"><img src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.closest('.card').classList.remove('has-img');this.parentNode.remove()"></a>`
    : '';
  const family = S.newFamilyFor === it.id
    ? `<form class="inline-form" data-new-family="${id}"><label><span class="sr">Nome della nuova famiglia</span>
        <input name="name" type="text" maxlength="40" placeholder="Nome della famiglia" autocomplete="off"></label>
        <button class="btn" type="submit">Crea</button><button class="btn ghost" type="button" data-family-cancel>Annulla</button></form>`
    : `<label class="fam-pick"><span>Famiglia</span><select data-family-for="${id}">
        <option value="">Da organizzare</option>
        ${families().map((x) => `<option value="${esc(x.id)}" ${x.id === it.family ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
        <option value="+">Nuova famiglia…</option></select></label>`;
  return `<article class="card saved-card${it.image ? ' has-img' : ''}${it.read ? ' is-read' : ''}" style="--c:${esc(f?.color || themeColor(it.themes[0]))}">
    ${img}
    <div>
      <h3>${artLink(it)}</h3>
      ${it.summary ? `<p class="sum">${esc(it.summary)}</p>` : ''}
      <div class="meta">
        <span class="src">${esc(it.outlet || it.sourceName)}</span><span>${ago(it.ts)}</span>
        ${it.themes.map(tagHTML).join('')}${origLink(it)}
      </div>
    </div>
    <div class="organize">
      ${family}
      <div class="tags">
        ${it.tags.map((t) => `<span class="utag">#${esc(t)}<button type="button" data-untag="${id}" data-tag="${esc(t)}" aria-label="Togli il tag ${esc(t)}">×</button></span>`).join('')}
        <form class="inline-form" data-add-tag="${id}"><label><span class="sr">Aggiungi un tag a: ${esc(it.title)}</span>
          <input name="tag" type="text" list="tagList" maxlength="80" placeholder="Nuovo tag" autocomplete="off"></label>
          <button class="btn ghost" type="submit">Aggiungi</button></form>
      </div>
      <button type="button" class="btn ghost" data-read="${id}">${it.read ? 'Segna da leggere' : 'Segna come letta'}</button>
    </div>
    ${saveBtn(it)}
  </article>`;
}

function renderSaved() {
  if (!S.saved) {
    return S.savedError ? `<div class="error-box"><p><strong>Non riesco ad aprire le notizie salvate.</strong></p><p>${esc(S.savedError)}</p></div>`
      : '<p class="loading">Apro le notizie salvate…</p>';
  }
  const all = savedItems();
  const tags = allTags();
  const move = `<div class="panel"><h2>Copia di sicurezza</h2>
    <p>Esporta la raccolta in un file da conservare dove vuoi. Se importi un file, le sue notizie si aggiungono a quelle già presenti.</p>
    <div class="form-actions">${all.length ? '<button type="button" class="btn ghost" data-saved-export>Esporta</button>' : ''}
      <label class="btn ghost file-btn">Importa<input class="sr" type="file" accept="application/json,.json" data-saved-import></label></div></div>`;
  if (!all.length) {
    return `${cloudHTML()}<div class="panel"><h2>Nessuna notizia salvata</h2>
      <p>Tocca il segnalibro in alto a destra di una notizia: la ritrovi qui, da leggere con calma, anche quando non è più negli elenchi.</p>
      <div class="form-actions"><a class="btn" href="#/" style="text-decoration:none">Vai alla prima pagina</a></div></div>${move}`;
  }
  const view = savedView();
  if (S.savedTag && !tags.some(([t]) => t === S.savedTag)) S.savedTag = '';
  const q = normTxt(S.q);
  const pool = scoped(all).filter((i) => (!S.savedTag || i.tags.includes(S.savedTag))
    && (!q || normTxt(`${i.title} ${i.summary || ''} ${i.outlet || ''} ${i.titleOriginal || ''} ${i.tags.join(' ')} ${familyById(i.family)?.name || ''}`).includes(q)));
  const unread = pool.filter((i) => !i.read).length;
  const shown = pool.filter((i) => S.savedRead === 'tutte' || (S.savedRead === 'lette') === i.read);
  const readChip = (id, label, n) => `<button type="button" class="chip" data-saved-read="${id}" aria-pressed="${S.savedRead === id}">${label} (${n})</button>`;

  let h = `${cloudHTML()}<datalist id="tagList">${tags.map(([t]) => `<option value="${esc(t)}"></option>`).join('')}</datalist>
    <div class="saved-bar"><span id="groupBy">Raggruppa per</span>
      <div class="seg" role="group" aria-labelledby="groupBy">${SAVED_VIEWS.map(([id, label]) =>
        `<button type="button" data-saved-view="${id}" aria-pressed="${id === view}">${label}</button>`).join('')}</div></div>
    <div class="filters" role="group" aria-label="Filtra le notizie salvate">
      ${readChip('tutte', 'Tutte', pool.length)}${readChip('da-leggere', 'Da leggere', unread)}${readChip('lette', 'Lette', pool.length - unread)}
      ${tags.map(([t, n]) => `<button type="button" class="chip" data-saved-tag="${esc(t)}" aria-pressed="${S.savedTag === t}">#${esc(t)} (${n})</button>`).join('')}
    </div>
    <details class="panel manage" ${S.manageOpen ? 'open' : ''}><summary>Famiglie e tag</summary>
      <form class="inline-form" data-new-family=""><label class="field">Nuova famiglia
        <input name="name" type="text" maxlength="40" placeholder="Viaggi, Lavoro, Ricette…" autocomplete="off"></label>
        <button class="btn" type="submit">Crea</button></form>
      ${families().length ? `<h3>Famiglie</h3><ul class="manage-list">${families().map((f) => `<li>
        <input type="color" value="${esc(f.color)}" data-family-color="${esc(f.id)}" aria-label="Colore di ${esc(f.name)}">
        <input type="text" maxlength="40" value="${esc(f.name)}" data-family-name="${esc(f.id)}" aria-label="Nome della famiglia ${esc(f.name)}">
        <button type="button" class="btn danger" data-family-del="${esc(f.id)}" aria-label="Elimina la famiglia ${esc(f.name)}">Elimina</button></li>`).join('')}</ul>` : ''}
      ${tags.length ? `<h3>Tag</h3><ul class="manage-list">${tags.map(([t]) => `<li>
        <input type="text" maxlength="30" value="${esc(t)}" data-tag-name="${esc(t)}" aria-label="Nome del tag ${esc(t)}">
        <button type="button" class="btn danger" data-tag-del="${esc(t)}" aria-label="Elimina il tag ${esc(t)}">Elimina</button></li>`).join('')}</ul>` : ''}
    </details>`;
  if (!shown.length) {
    h += `<p class="empty">Nessuna notizia salvata corrisponde ai filtri scelti.${S.scope !== 'entrambe' ? ' Prova a selezionare “Entrambe” in alto.' : ''}</p>`;
  }
  const plain = S.savedRead === 'tutte' && !S.savedTag && !q && S.scope === 'entrambe';
  for (const g of shown.length ? savedGroups(shown, view, plain) : []) {
    h += `<section class="saved-group"><h2>${g.color ? `<span class="swatch" style="--c:${esc(g.color)}"></span>` : ''}${esc(g.name)} <span class="count">${g.items.length}</span></h2>
      ${g.items.length ? `<div class="list">${g.items.map(savedCardHTML).join('')}</div>` : '<p class="empty">Ancora nessuna notizia in questa famiglia.</p>'}</section>`;
  }
  return h + move;
}

/* Sta scrivendo un tag o un nome: l'aggiornamento automatico non deve cancellarglielo */
const typingInSaved = () => route()[0] === 'salvate' && !!document.activeElement?.closest?.('#main .inline-form, #main .manage-list');

function exportSaved() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(S.saved, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `notiziario-salvate-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function importSaved(file) {
  let raw;
  try { raw = JSON.parse(await file.text()); } catch { raw = null; }
  if (!Array.isArray(raw?.items)) throw new Error('Questo file non contiene notizie salvate: scegli un file creato con “Esporta”.');
  const inc = cleanSaved(raw);
  let added = 0;
  await undoable('Importo le notizie…', (doc) => {
    const famId = new Map(inc.families.map((f) => {
      const mine = addFamily(doc, f.name);
      return [f.id, mine.id];
    }));
    for (const it of inc.items) {
      const tags = it.tags.map((t) => doc.items.flatMap((x) => x.tags).find((x) => sameTag(x, t)) || t);
      const mine = doc.items.find((x) => x.id === it.id);
      if (mine) {
        mine.tags = [...new Set([...mine.tags, ...tags])];
        mine.family = mine.family || famId.get(it.family) || '';
      } else { doc.items.push({ ...it, tags, family: famId.get(it.family) || '' }); added += 1; }
    }
    doc.items.sort((a, b) => b.savedAt - a.savedAt);
  });
  $('#toast').firstChild.textContent = added === 1 ? '1 notizia importata' : `${added} notizie importate`;
}

const attempt = async (fn) => { try { await fn(); } catch (e) { toast(e.message, true); } };
const attr = (name, v) => `[${name}="${CSS.escape(v)}"]`;

document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const d = t.dataset;
  if (d.save) attempt(() => toggleSave(d.save));
  else if (d.savedView) { lsSet('savedView', d.savedView); refreshSaved(attr('data-saved-view', d.savedView)); }
  else if (d.savedRead) { S.savedRead = d.savedRead; refreshSaved(attr('data-saved-read', d.savedRead)); }
  else if (d.savedTag) { S.savedTag = S.savedTag === d.savedTag ? '' : d.savedTag; refreshSaved(attr('data-saved-tag', d.savedTag)); }
  else if (d.read) attempt(async () => { await editSaved(d.read, (it) => { it.read = !it.read; }); refreshSaved(attr('data-read', d.read)); });
  else if (d.untag) attempt(async () => {
    await editSaved(d.untag, (it) => { it.tags = it.tags.filter((x) => x !== d.tag); });
    refreshSaved(`${attr('data-add-tag', d.untag)} input`);
  });
  else if (t.hasAttribute('data-family-cancel')) { const id = S.newFamilyFor; S.newFamilyFor = null; refreshSaved(attr('data-family-for', id)); }
  else if (d.familyDel) {
    const f = familyById(d.familyDel);
    attempt(() => undoable(`Famiglia “${f.name}” eliminata, le sue notizie restano`, (doc) => {
      doc.families = doc.families.filter((x) => x.id !== f.id);
      doc.items.forEach((i) => { if (i.family === f.id) i.family = ''; });
    }));
  } else if (d.tagDel) {
    attempt(() => undoable(`Tag #${d.tagDel} eliminato`, (doc) => { doc.items.forEach((i) => { i.tags = i.tags.filter((x) => x !== d.tagDel); }); }));
  } else if (t.hasAttribute('data-saved-export')) exportSaved();
});

document.addEventListener('change', (e) => {
  const el = e.target;
  const d = el.dataset;
  if (d.familyFor !== undefined) {
    const id = d.familyFor;
    if (el.value === '+') { S.newFamilyFor = id; refreshSaved(`${attr('data-new-family', id)} input`); return; }
    const fam = el.value;
    attempt(async () => { await editSaved(id, (it) => { it.family = fam; }); refreshSaved(attr('data-family-for', id)); });
  } else if (d.familyColor) {
    attempt(async () => { await changeSaved((doc) => { const f = doc.families.find((x) => x.id === d.familyColor); if (f) f.color = el.value; }); refreshSaved(); });
  } else if (d.familyName) {
    const name = cleanFamily(el.value);
    attempt(async () => {
      if (families().some((f) => f.id !== d.familyName && normTxt(f.name) === normTxt(name))) { refreshSaved(); throw new Error(`Esiste già una famiglia “${name}”.`); }
      if (name) await changeSaved((doc) => { const f = doc.families.find((x) => x.id === d.familyName); if (f) f.name = name; });
      refreshSaved();
    });
  } else if (d.tagName) {
    const name = cleanTag(el.value);
    attempt(async () => {
      // se il nuovo nome è già di un altro tag, i due si uniscono
      const to = allTags().map(([t]) => t).find((t) => t !== d.tagName && sameTag(t, name)) || name;
      if (name) await changeSaved((doc) => { doc.items.forEach((i) => { i.tags = [...new Set(i.tags.map((x) => (x === d.tagName ? to : x)))]; }); });
      refreshSaved();
    });
  } else if (d.savedImport !== undefined && el.files[0]) {
    const file = el.files[0];
    el.value = '';
    attempt(() => importSaved(file));
  }
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form.dataset.addTag) {
    e.preventDefault();
    const id = form.dataset.addTag;
    const typed = form.elements.tag.value.split(',').map(cleanTag).filter(Boolean);
    if (!typed.length) return;
    attempt(async () => {
      await editSaved(id, (it, doc) => {
        const known = doc.items.flatMap((x) => x.tags);
        for (const t of typed) {
          const tag = known.find((x) => sameTag(x, t)) || t;
          if (!it.tags.some((x) => sameTag(x, tag))) it.tags.push(tag);
        }
      });
      refreshSaved(`${attr('data-add-tag', id)} input`);
    });
  } else if (form.dataset.newFamily !== undefined) {
    e.preventDefault();
    const id = form.dataset.newFamily;
    const name = cleanFamily(form.elements.name.value);
    if (!name) { form.elements.name.focus(); return; }
    attempt(async () => {
      await changeSaved((doc) => {
        const f = addFamily(doc, name);
        const it = id && doc.items.find((x) => x.id === id);
        if (it) it.family = f.id;
      });
      if (id) S.newFamilyFor = null;
      refreshSaved(id ? attr('data-family-for', id) : '.manage [data-new-family] input');
      toast(id ? `Notizia spostata in “${name}”` : `Famiglia creata: ${name}`);
    });
  }
});
document.addEventListener('toggle', (e) => { if (e.target.matches?.('.manage')) S.manageOpen = e.target.open; }, true);
// la raccolta cambia in un'altra scheda del sito
window.addEventListener('storage', (e) => {
  if (e.key !== LS + 'salvate' || MODE !== 'static') return;
  S.saved = cleanSaved(lsGet('salvate', {}));
  if (typingInSaved()) syncSaved(); else refreshSaved();
});

/* ---------------- intestazione, barra scorrevole, rendering ---------------- */
function setStatus() {
  const el = $('#status');
  if (S.loading && !S.news) { el.textContent = 'Raccolgo le notizie dalle fonti…'; return; }
  if (S.loading) { el.textContent = 'Aggiorno le notizie…'; return; }
  if (!S.news) { el.textContent = ''; return; }
  const active = S.config.sources.filter((s) => s.enabled !== false).length;
  const time = new Date(S.news.generated * 1000).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  const day = new Date(S.news.generated * 1000).toDateString() === new Date().toDateString() ? '' : ` del ${new Date(S.news.generated * 1000).toLocaleDateString('it-IT', { day: 'numeric', month: 'long' })}`;
  el.textContent = `${S.news.items.length} notizie da ${active} fonti, aggiornate alle ${time}${day}.`
    + (S.config.public ? ' Apri un titolo per leggere l’articolo sul sito della testata.' : '');
}

/* ---------------- sfondo ---------------- */
const BACKGROUNDS = [["Tinte unite", [["nebbia", "Nebbia"], ["bianco", "Bianco"], ["avorio", "Avorio"], ["sabbia", "Sabbia"], ["salvia", "Salvia"], ["cielo", "Cielo"], ["cipria", "Cipria"], ["lavanda", "Lavanda"], ["grafite", "Grafite"]]], ["Sfumature", [["alba", "Alba"], ["mare", "Mare"], ["tramonto", "Tramonto"], ["bosco", "Bosco"], ["aurora", "Aurora"], ["deserto", "Deserto"]]], ["Fantasie", [["puntini", "Puntini"], ["pois", "Pois"], ["quadretti", "Quadretti"], ["righe", "Righe"], ["rombi", "Rombi"]]]];
function bgPref() { return { bg: 'nebbia', globe: true, ...lsGet('sfondo', {}) }; }
function applyBackground() {
  const { bg, globe } = bgPref();
  const root = document.documentElement;
  if (bg && bg !== 'nebbia') root.dataset.bg = bg; else delete root.dataset.bg;
  root.classList.toggle('no-globe', !globe);
  const color = getComputedStyle(root).getPropertyValue('--bg').trim();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', color));
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyBackground);
applyBackground();

/* ---------------- widget Android ---------------- */
function renderWidget() {
  const repo = S.config?.repo || 'Nicodemo2024/notiziario';
  const apk = `https://github.com/${repo}/releases/download/widget/Notiziario-widget.apk`;
  return `<div class="panel widget-page"><h2>Il Notiziario sulla schermata Home</h2>
    <p>Su Android un sito non può diventare un widget: serve una piccola app. L'app Notiziario mette sulla Home un mosaico con le notizie di questo sito: foto, titolo e sintesi, aggiornate ogni 30 minuti. Puoi scegliere la prima pagina, un tema o uno dei temi del sito, e se vedere tutte le notizie, solo quelle italiane o solo dal mondo.</p>
    <p><a class="btn" href="${esc(apk)}" rel="noopener">Scarica l'app per Android</a></p>
    <h3>Come installarla</h3>
    <ol>
      <li>Apri questa pagina dal telefono e tocca <strong>Scarica l'app per Android</strong>.</li>
      <li>Apri il file scaricato, <em>Notiziario-widget.apk</em>. L'app non è sul Play Store: la prima volta Android chiede di consentire l'installazione da questa fonte (il browser o l'app File). Consentila e torna indietro.</li>
      <li>Tocca <strong>Installa</strong>, poi apri l'app e tocca <strong>Aggiungi il widget alla Home</strong>. In alternativa: tieni premuto su uno spazio vuoto della Home, tocca <strong>Widget</strong> e cerca <strong>Notiziario</strong>.</li>
    </ol>
    <h3>Nel widget</h3>
    <ul>
      <li>Scorri il mosaico: le notizie con la foto hanno le schede più grandi, le altre sono tinte col colore del tema. La sintesi c'è quando la fornisce la testata.</li>
      <li>Tocca una scheda per leggere la notizia; quelle in inglese si aprono già tradotte.</li>
      <li>Tocca il nome della sezione, sotto «Notiziario», per cambiare sezione o ambito.</li>
      <li>Tocca la freccia per aggiornare subito.</li>
      <li>Tienilo premuto per allargarlo: più è grande, più schede vedi. Sui pieghevoli Samsung le colonne diventano tre con lo schermo aperto.</li>
    </ul>
    <p>Per aggiornare l'app basta scaricarla e installarla di nuovo: il widget resta dov'è.</p></div>`;
}

function renderBackground() {
  const { bg, globe } = bgPref();
  let h = `<div class="panel"><h2>Sfondo della pagina</h2>
    <p>Tocca uno sfondo per provarlo subito. Ognuno ha una versione chiara e una scura, che segue l'impostazione del telefono o del PC. La scelta vale solo su questo browser.</p>`;
  for (const [group, opts] of BACKGROUNDS) {
    h += `<h3 class="bg-group">${esc(group)}</h3><div class="bg-grid">`;
    for (const [id, name] of opts) {
      h += `<button type="button" class="bg-opt" data-bg-pick="${esc(id)}" aria-pressed="${id === bg}">
        <span class="bg-sw" data-bg="${esc(id)}" aria-hidden="true"></span><span>${esc(name)}</span></button>`;
    }
    h += '</div>';
  }
  h += `<div class="bg-globe"><label class="toggle"><input type="checkbox" data-globe ${globe ? 'checked' : ''}> Mostra il globo in alto a destra</label></div></div>`;
  return h;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-bg-pick]');
  if (!b) return;
  lsSet('sfondo', { ...bgPref(), bg: b.dataset.bgPick });
  applyBackground();
  document.querySelectorAll('[data-bg-pick]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
});
document.addEventListener('change', (e) => {
  if (!e.target.matches('[data-globe]')) return;
  lsSet('sfondo', { ...bgPref(), globe: e.target.checked });
  applyBackground();
});

function setHeadline(p) {
  const h = $('#headline');
  h.style.removeProperty('--hc');
  let title;
  if (!p.length) {
    const d = new Date().toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
    title = d.charAt(0).toUpperCase() + d.slice(1);
  } else if (p[0] === 'tutte') title = 'Tutte le notizie';
  else if (p[0] === 'salvate') title = 'Notizie salvate';
  else if (p[0] === 'tema') {
    const t = themeById(p[1]);
    title = t ? t.name : 'Tema';
    if (t) h.style.setProperty('--hc', t.color);
  } else if (p[0] === 'fonti') title = 'Fonti di notizie';
  else if (p[0] === 'sfondo') title = 'Sfondo';
  else if (p[0] === 'widget') title = 'Widget Android';
  else if (p[0] === 'temi' && p[1] === 'nuovo') title = 'Nuovo tema';
  else if (p[0] === 'temi') title = 'Modifica il tema';
  else title = 'Notiziario';
  h.textContent = title;
  document.title = p.length ? `${title} – Notiziario` : 'Notiziario';
}

function renderNav() {
  const nav = $('#nav');
  nav.className = 'nav';
  const cur = route().join('/');
  const count = (id) => (S.news ? scoped(themeItems(id)).length : '');
  const link = (href, label, o = {}) => `<a href="#/${href}" ${cur === href ? 'aria-current="page"' : ''} style="--c:${o.color || 'var(--ink)'}">
      ${o.color ? '<span class="swatch"></span>' : ''}<span>${esc(label)}</span>${o.count !== undefined && o.count !== '' ? `<span class="count">${o.count}</span>` : ''}</a>`;
  let h = link('', 'Prima pagina');
  h += link('tutte', 'Tutte le notizie', { count: S.news ? scoped(S.news.items).length : '' });
  h += `<a href="#/salvate" ${cur === 'salvate' ? 'aria-current="page"' : ''}><span>Notizie salvate</span><span class="count" data-saved-count>${savedItems().length || ''}</span></a>`;
  h += '<div class="nav-group">Temi</div>';
  for (const t of baseThemes()) h += link(`tema/${t.id}`, t.name, { color: t.color, count: count(t.id) });
  h += '<div class="nav-group">I tuoi temi</div>';
  for (const t of customThemes()) h += link(`tema/${t.id}`, t.name, { color: t.color, count: count(t.id) });
  h += `<a class="add" href="#/temi/nuovo" ${cur === 'temi/nuovo' ? 'aria-current="page"' : ''}><span class="swatch"></span><span>Crea un tema</span></a>`;
  h += '<div class="nav-group">Impostazioni</div>';
  h += link('fonti', 'Fonti di notizie', { count: S.config ? S.config.sources.filter((s) => s.enabled !== false).length : '' });
  h += link('sfondo', 'Sfondo');
  h += link('widget', 'Widget Android');
  nav.innerHTML = h;
  renderQuick(cur);
}

/* Riga di temi scorrevole, visibile solo su smartphone e pieghevoli */
function renderQuick(cur) {
  const quick = $('#quick');
  if (!quick) return;
  const chip = (href, label, color) => `<a href="#/${href}" ${cur === href ? 'aria-current="page"' : ''} style="--c:${color || 'var(--ink)'}">${color ? '<span class="swatch"></span>' : ''}${esc(label)}</a>`;
  let h = chip('', 'Prima pagina') + chip('tutte', 'Tutte') + chip('salvate', 'Salvate');
  for (const t of [...baseThemes(), ...customThemes()]) h += chip(`tema/${t.id}`, t.name, t.color);
  quick.innerHTML = h;
  const active = quick.querySelector('[aria-current="page"]');
  if (active) active.scrollIntoView({ block: 'nearest', inline: 'center' });
}

/* Menu a scomparsa su schermi stretti */
/* Menu: su telefono apre il pannello laterale, su PC chiude e riapre la colonna dei temi */
const NARROW = matchMedia('(max-width: 859px)');
function syncMenuBtn() {
  const b = document.body.classList;
  $('#menuBtn').setAttribute('aria-expanded', String(NARROW.matches ? b.contains('menu-open') : !b.contains('side-closed')));
}
function setMenu(open) {
  document.body.classList.toggle('menu-open', open);
  $('#scrim').hidden = !open;
  syncMenuBtn();
  if (open) $('#nav a[aria-current="page"], #nav a')?.focus();
}
function setSide(open) {
  document.body.classList.toggle('side-closed', !open);
  lsSet('sideClosed', !open);
  syncMenuBtn();
}
document.body.classList.toggle('side-closed', !!lsGet('sideClosed', false));
syncMenuBtn();
NARROW.addEventListener('change', () => setMenu(false));
$('#menuBtn').addEventListener('click', () => {
  const b = document.body.classList;
  if (NARROW.matches) setMenu(!b.contains('menu-open'));
  else setSide(b.contains('side-closed'));
});
$('#scrim').addEventListener('click', () => setMenu(false));
$('#nav').addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('menu-open')) { setMenu(false); $('#menuBtn').focus(); }
});

function renderTicker() {
  const track = $('#tickerTrack');
  if (!S.news) {
    track.innerHTML = `<span class="ticker-item" style="--c:#8A96A8">${S.error ? 'Notizie non disponibili: il server non risponde.' : 'Raccolgo le notizie più importanti…'}</span>`;
    track.style.animation = 'none';
    return;
  }
  if (S.tickerGen === S.news.generated) return;   // non far ripartire lo scorrimento a ogni clic
  S.tickerGen = S.news.generated;
  const map = byId();
  const picks = S.news.clusters.slice(0, 14).map((c) => ({ it: map.get(c.lead), c })).filter((p) => p.it);
  if (picks.length < 10) {
    const have = new Set(picks.map((p) => p.it.id));
    for (const it of S.news.items) {
      if (picks.length >= 14) break;
      if (!have.has(it.id) && S.news.coreSources.includes(it.source)) picks.push({ it, c: null });
    }
  }
  const one = (tab) => picks.map(({ it, c }) => {
    const color = themeColor((c ? c.themes : it.themes)[0]);
    const note = c ? `${c.coverage} testate, ${SCOPE[c.scope].toLowerCase()}` : `${it.outlet || it.sourceName}, ${ago(it.ts)}`;
    return `<a class="ticker-item" href="${esc(artURL(it))}" target="_blank" rel="noopener noreferrer" style="--c:${color}" ${tab}>${esc(it.title)} <small>${esc(note)}</small></a>`;
  }).join('');
  track.innerHTML = one('') + `<span class="dup" aria-hidden="true">${one('tabindex="-1"')}</span>`;
  track.style.animation = '';
  requestAnimationFrame(() => {
    const half = track.scrollWidth / 2;
    track.style.setProperty('--dur', `${Math.max(40, Math.round(half / 65))}s`);
  });
}

function renderMain() {
  const main = $('#main');
  const p = route();
  S.rendered = new Map();
  if ((!S.news && p[0] !== 'salvate') || p[0] === 'salva') {
    main.innerHTML = S.error
      ? `<div class="error-box"><p><strong>Non riesco a caricare le notizie.</strong></p><p>${esc(S.error)}</p></div>`
      : '<p class="loading">Carico le notizie da RaiNews, Google News e Samsung Newsroom…</p>';
    return;
  }
  let h;
  if (!p.length) h = renderHome();
  else if (p[0] === 'tutte') h = renderList(S.news.items, null);
  else if (p[0] === 'salvate') h = renderSaved();
  else if (p[0] === 'tema') h = renderTheme(p[1]);
  else if (p[0] === 'fonti') h = renderSources();
  else if (p[0] === 'sfondo') h = renderBackground();
  else if (p[0] === 'widget') h = renderWidget();
  else if (p[0] === 'temi' && p[1] === 'nuovo') h = renderEditor(null);
  else if (p[0] === 'temi' && p[2] === 'modifica') h = renderEditor(p[1]);
  else h = '<p class="empty">Pagina non trovata. <a href="#/">Torna alla prima pagina</a>.</p>';
  main.innerHTML = h;
  updatePreview();
}

function render() {
  const p = route();
  setHeadline(p);
  setStatus();
  renderNav();
  if (!typingInSaved() || !$('#main .saved-bar')) renderMain();
  renderTicker();
  document.querySelectorAll('#scope button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === S.scope)));
}

/* ---------------- interazioni ---------------- */
let toastTimer;
function toast(msg, bad = false, action = null) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('bad', bad);
  t.classList.toggle('act', !!action);
  const hide = () => { t.classList.remove('show', 'act'); t.querySelector('button')?.remove(); };
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.addEventListener('click', () => { clearTimeout(toastTimer); hide(); attempt(async () => action.run()); });
    t.append(b);
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, bad || action ? 6000 : 2800);
}

async function busy(btn, fn) {
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Attendi…'; }
  try { await fn(); } catch (e) { toast(e.message, true); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = label; } }
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('button, [data-toggle]');
  if (!t) return;
  if (t.dataset.scope) {
    S.scope = t.dataset.scope; S.limit = PAGE;
    render();
  } else if (t.dataset.toggle) {
    const list = document.getElementById(t.dataset.toggle);
    const open = list.hidden;
    list.hidden = !open;
    t.setAttribute('aria-expanded', String(open));
    t.textContent = open ? 'Nascondi gli articoli' : `Mostra gli articoli (${list.children.length})`;
  } else if (t.dataset.chipSrc) {
    S.src = t.dataset.chipSrc; S.limit = PAGE;
    renderMain();
  } else if (t.hasAttribute('data-more')) {
    S.limit += PAGE;
    renderMain();
  } else if (t.dataset.delSrc) {
    const name = sourceName(t.dataset.delSrc);
    if (!confirm(`Eliminare la fonte “${name}”? Le sue notizie spariranno da tutte le pagine.`)) return;
    await busy(t, async () => {
      await api(`/api/sources/${encodeURIComponent(t.dataset.delSrc)}`, { method: 'DELETE' });
      toast(`Fonte eliminata: ${name}`);
      await load();
    });
  } else if (t.dataset.delTheme) {
    const th = customThemes().find((x) => x.id === t.dataset.delTheme);
    if (!confirm(`Eliminare il tema “${th?.name}”? Le notizie aggiunte a mano a questo tema andranno perse.`)) return;
    await busy(t, async () => {
      await store.deleteTheme(t.dataset.delTheme);
      await reloadConfig();
      toast('Tema eliminato');
      location.hash = '#/';
    });
  } else if (t.dataset.unpin) {
    await busy(t, async () => {
      await store.unpin(t.dataset.theme, t.dataset.unpin);
      await reloadConfig();
      toast('Notizia rimossa dal tema');
      render();
    });
  } else if (t.id === 'refresh') {
    load(true);
  } else if (t.id === 'tickerPause') {
    const paused = $('#ticker').classList.toggle('paused');
    t.setAttribute('aria-pressed', String(paused));
    t.textContent = paused ? 'Riprendi' : 'Pausa';
  }
});

document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.dataset.pin !== undefined && el.value) {
    const themeId = el.value;
    const item = S.rendered.get(el.dataset.pin);
    el.value = '';
    try {
      await store.pin(themeId, item);
      await reloadConfig();
      toast(`Notizia aggiunta a “${themeById(themeId)?.name}”`);
      renderNav();
    } catch (err) { toast(err.message, true); }
  } else if (el.dataset.toggleSrc) {
    el.disabled = true;
    try {
      await store.toggleSource(el.dataset.toggleSrc);
      toast(el.checked ? 'Fonte attivata' : 'Fonte disattivata');
      if (MODE === 'server') await load(); else { applyLocal(); render(); }
    } catch (err) { toast(err.message, true); el.disabled = false; }
  }
});

document.addEventListener('input', (e) => {
  if (e.target.closest('#themeForm')) updatePreview();
});

document.addEventListener('submit', async (e) => {
  const form = e.target;
  e.preventDefault();
  const btn = form.querySelector('[type=submit]');
  if (form.id === 'addSource') {
    const fd = new FormData(form);
    await busy(btn, async () => {
      const r = await api('/api/sources', { method: 'POST', body: {
        url: fd.get('url'), name: fd.get('name'), scope: fd.get('scope'), theme: fd.get('theme'),
        color: PALETTE[S.config.sources.length % PALETTE.length],
      } });
      toast(`Fonte aggiunta: ${r.source.name} (${r.found} notizie nel feed)`);
      form.reset();
      await load();
    });
  } else if (form.id === 'addSearch') {
    const fd = new FormData(form);
    const q = String(fd.get('q') || '').trim();
    if (!q) return;
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q + ' when:2d')}&hl=it&gl=IT&ceid=IT:it`;
    await busy(btn, async () => {
      const r = await api('/api/sources', { method: 'POST', body: {
        url, name: `Google News: ${q}`, scope: 'auto', theme: fd.get('theme'),
        color: PALETTE[S.config.sources.length % PALETTE.length],
      } });
      toast(`Ora segui “${q}” (${r.found} notizie trovate)`);
      form.reset();
      await load();
    });
  } else if (form.id === 'themeForm') {
    const draft = readThemeForm(form);
    if (!draft.name) {
      toast('Scrivi il nome del tema prima di crearlo.', true);
      form.querySelector('[name=name]').focus();
      return;
    }
    await busy(btn, async () => {
      const th = await store.saveTheme(draft);
      // sul PC il server cerca subito le parole chiave del tema su Google News
      if (MODE === 'server' && draft.keywords.length) await load(); else await reloadConfig();
      toast(draft.id ? 'Modifiche salvate' : `Tema creato: ${th.name}`);
      location.hash = `#/tema/${encodeURIComponent(th.id)}`;
    });
  }
});

let qTimer;
$('#q').addEventListener('input', (e) => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { S.q = e.target.value.trim(); S.limit = PAGE; renderMain(); }, 200);
});

window.addEventListener('hashchange', () => {
  S.src = 'tutte'; S.limit = PAGE;
  render();
  window.scrollTo(0, 0);
  attempt(saveFromLink);
});

/* ---------------- meteo (Open-Meteo, senza chiave) ---------------- */
const WX_DEFAULT = { name: 'Roma', admin: 'Lazio', lat: 41.8919, lon: 12.5113 };
const WX_SVG = {
  sun: '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="20" cy="20" r="7" fill="currentColor" stroke="none"/><path d="M20 4v4M20 32v4M4 20h4M32 20h4M8.7 8.7l2.8 2.8M28.5 28.5l2.8 2.8M8.7 31.3l2.8-2.8M28.5 11.5l2.8-2.8"/></svg>',
  moon: '<svg viewBox="0 0 40 40"><path d="M26 30.5A12 12 0 0 1 17.5 8a12 12 0 1 0 14.4 17.6A12 12 0 0 1 26 30.5z" fill="currentColor"/></svg>',
  part: '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="15" cy="14" r="5.5" fill="currentColor" stroke="none" opacity=".85"/><path d="M15 3.5v2.5M5.5 14H3M7.6 6.6l1.8 1.8M22.4 6.6l-1.8 1.8"/><path d="M13 32h17a6 6 0 0 0 .4-12 8 8 0 0 0-15.2 2.3A5 5 0 0 0 13 32z" fill="var(--panel)"/></svg>',
  cloud: '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M11 30h18a7 7 0 0 0 .5-14 9 9 0 0 0-17.3 2.6A5.7 5.7 0 0 0 11 30z" fill="currentColor" fill-opacity=".18"/></svg>',
  fog: '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M7 14h26M4 20h32M7 26h26M12 32h16"/></svg>',
  rain: '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M11 24h18a6.5 6.5 0 0 0 .5-13 8.5 8.5 0 0 0-16.3 2.4A5.3 5.3 0 0 0 11 24z" fill="currentColor" fill-opacity=".18"/><path d="M13 29l-2 5M20 29l-2 5M27 29l-2 5"/></svg>',
  snow: '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M11 23h18a6.5 6.5 0 0 0 .5-13 8.5 8.5 0 0 0-16.3 2.4A5.3 5.3 0 0 0 11 23z" fill="currentColor" fill-opacity=".18"/><path d="M13 28v6M10 31h6M27 28v6M24 31h6M20 30v4M18 32h4"/></svg>',
  storm: '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M11 23h18a6.5 6.5 0 0 0 .5-13 8.5 8.5 0 0 0-16.3 2.4A5.3 5.3 0 0 0 11 23z" fill="currentColor" fill-opacity=".18"/><path d="M21 25l-4 6h5l-3 6" stroke-linecap="round"/></svg>',
};
const WX_COLOR = { sun: '#D97706', moon: '#64748B', part: '#D97706', cloud: '#64748B', fog: '#64748B', rain: '#2563EB', snow: '#0EA5E9', storm: '#7C3AED' };

function wxInfo(code, isDay = 1) {
  const c = Number(code);
  const t = {
    0: 'Sereno', 1: 'Poco nuvoloso', 2: 'Parzialmente nuvoloso', 3: 'Coperto', 45: 'Nebbia', 48: 'Nebbia con brina',
    51: 'Pioviggine debole', 53: 'Pioviggine', 55: 'Pioviggine intensa', 56: 'Pioviggine gelata', 57: 'Pioviggine gelata',
    61: 'Pioggia debole', 63: 'Pioggia', 65: 'Pioggia forte', 66: 'Pioggia gelata', 67: 'Pioggia gelata forte',
    71: 'Neve debole', 73: 'Neve', 75: 'Neve forte', 77: 'Nevischio', 80: 'Rovesci deboli', 81: 'Rovesci', 82: 'Rovesci violenti',
    85: 'Rovesci di neve', 86: 'Forti rovesci di neve', 95: 'Temporale', 96: 'Temporale con grandine', 99: 'Temporale con grandine',
  }[c] || 'Condizioni variabili';
  let k = 'cloud';
  if (c <= 1) k = isDay ? 'sun' : 'moon';
  else if (c === 2) k = isDay ? 'part' : 'cloud';
  else if (c === 45 || c === 48) k = 'fog';
  else if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) k = 'rain';
  else if ((c >= 71 && c <= 77) || c === 85 || c === 86) k = 'snow';
  else if (c >= 95) k = 'storm';
  return { text: t, svg: WX_SVG[k], color: WX_COLOR[k] };
}

async function loadWeather() {
  const place = lsGet('weatherPlace', WX_DEFAULT);
  $('#wxCity').textContent = place.name;
  try {
    const url = 'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${place.lat}&longitude=${place.lon}`
      + '&current=temperature_2m,weather_code,is_day,wind_speed_10m'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=4';
    const r = await fetch(url);
    if (!r.ok) throw new Error();
    const d = await r.json();
    const now = wxInfo(d.current.weather_code, d.current.is_day);
    const icon = $('#wxIcon');
    icon.innerHTML = now.svg;
    icon.style.setProperty('--wx', now.color);
    $('#wxTemp').textContent = `${Math.round(d.current.temperature_2m)}°`;
    $('#wxDesc').textContent = `${now.text}, min ${Math.round(d.daily.temperature_2m_min[0])}° max ${Math.round(d.daily.temperature_2m_max[0])}°`;
    $('#wxNow').setAttribute('aria-label',
      `Meteo a ${place.name}: ${Math.round(d.current.temperature_2m)} gradi, ${now.text.toLowerCase()}. Apri le previsioni e cambia città`);
    $('#wxDays').innerHTML = d.daily.time.map((day, i) => {
      const w = wxInfo(d.daily.weather_code[i], 1);
      const label = i === 0 ? 'Oggi' : new Date(day + 'T12:00').toLocaleDateString('it-IT', { weekday: 'short' });
      return `<li><span class="d">${esc(label)}</span><span class="i" style="--wx:${w.color}" title="${esc(w.text)}">${w.svg}</span>
        <b>${Math.round(d.daily.temperature_2m_max[i])}°</b><span class="lo">${Math.round(d.daily.temperature_2m_min[i])}°</span></li>`;
    }).join('');
  } catch {
    $('#wxDesc').textContent = 'Meteo non disponibile';
    $('#wxTemp').textContent = '--°';
  }
}

function setWeatherPlace(place) {
  lsSet('weatherPlace', place);
  $('#wxResults').innerHTML = '';
  $('#wxQ').value = '';
  toggleWeather(false);
  loadWeather();
}

function toggleWeather(open) {
  const panel = $('#wxPanel');
  const show = open ?? panel.hidden;
  panel.hidden = !show;
  $('#wxNow').setAttribute('aria-expanded', String(show));
  if (show) $('#wxQ').focus();
}

function initWeather() {
  if (!$('#weather') || !$('#wxNow')) return;   // pagina di una versione precedente: niente meteo, il resto funziona
  $('#wxNow').addEventListener('click', () => toggleWeather());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#wxPanel').hidden) { toggleWeather(false); $('#wxNow').focus(); } });
  document.addEventListener('pointerdown', (e) => { if (!$('#wxPanel').hidden && !e.target.closest('#weather')) toggleWeather(false); });

  $('#wxForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const q = $('#wxQ').value.trim();
    const list = $('#wxResults');
    if (q.length < 2) { list.innerHTML = '<li class="wx-note">Scrivi almeno due lettere del nome della città.</li>'; return; }
    list.innerHTML = '<li class="wx-note">Cerco…</li>';
    try {
      const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=it&format=json`);
      if (!r.ok) throw new Error();
      const d = await r.json();
      const res = d.results || [];
      S.wxResults = res;
      list.innerHTML = res.length
        ? res.map((p, i) => `<li><button type="button" data-wx="${i}">${esc(p.name)} <small>${esc([p.admin1, p.country].filter(Boolean).join(', '))}</small></button></li>`).join('')
        : '<li class="wx-note">Nessuna città trovata con questo nome.</li>';
    } catch {
      list.innerHTML = '<li class="wx-note">Ricerca non disponibile in questo momento. Riprova fra poco.</li>';
    }
  });

  $('#wxResults').addEventListener('click', (e) => {
    const b = e.target.closest('[data-wx]');
    if (!b) return;
    const p = S.wxResults[Number(b.dataset.wx)];
    setWeatherPlace({ name: p.name, admin: p.admin1 || '', lat: p.latitude, lon: p.longitude });
  });

  $('#wxGeo').addEventListener('click', () => {
    const btn = $('#wxGeo');
    const fail = (msg) => {
      clearTimeout(guard);
      btn.disabled = false;
      btn.textContent = 'Usa la mia posizione';
      $('#wxResults').innerHTML = `<li class="wx-note">${esc(msg)}</li>`;
    };
    if (!navigator.geolocation || !window.isSecureContext) {
      fail('Questo browser non permette di usare la posizione: cerca la città.');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Cerco la tua posizione…';
    // Se il browser non mostra la richiesta di permesso, getCurrentPosition non risponde mai.
    const guard = setTimeout(() => fail('Nessuna risposta dal browser sulla posizione: consenti l’accesso alla posizione oppure cerca la città.'), 15000);
    navigator.geolocation.getCurrentPosition((pos) => {
      clearTimeout(guard);
      btn.disabled = false;
      btn.textContent = 'Usa la mia posizione';
      setWeatherPlace({ name: 'La tua posizione', admin: '', lat: +pos.coords.latitude.toFixed(3), lon: +pos.coords.longitude.toFixed(3) });
    }, (err) => fail(err && err.code === 1
      ? 'Accesso alla posizione negato: abilitalo nelle impostazioni del browser oppure cerca la città.'
      : 'Posizione non disponibile in questo momento: cerca la città.'),
    { timeout: 12000, maximumAge: 600000 });
  });

  loadWeather();
  setInterval(() => { if (!document.hidden) loadWeather(); }, 30 * 60 * 1000);
}

// Prima le notizie, poi il meteo: un problema del meteo non deve bloccare il resto della pagina.
render();
load();
setInterval(() => { if (!document.hidden) load(); }, 10 * 60 * 1000);
try { initWeather(); } catch (err) { console.error('Meteo non disponibile', err); }
