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
  } catch (e) {
    S.error = e.message;
  }
  S.loading = false;
  $('#refresh').disabled = false;
  render();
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
      </div></article>`;
  }
  return `<article class="story" style="--c:${color}"><h3>${artLink(L)}</h3>${cover}${list}</article>`;
}

function miniHTML(it) {
  return `<li>${artLink(it)}
    <span class="meta"><span class="src">${esc(it.outlet || it.sourceName)}</span><span>${ago(it.ts)}</span>${origLink(it)}</span></li>`;
}

function cardHTML(it, customId) {
  S.rendered.set(it.id, it);
  const color = themeColor(it.themes?.[0]);
  const customs = customThemes();
  let action = '';
  if (customId && it.pinned) {
    action = `<button class="btn ghost" type="button" data-unpin="${esc(it.id)}" data-theme="${esc(customId)}">Rimuovi dal tema</button>`;
  } else if (customs.length) {
    action = `<label><span class="sr">Salva in un tuo tema</span>
      <select data-pin="${esc(it.id)}"><option value="">Salva in un tema…</option>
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
        ${it.pinned ? '<span>Salvata da te</span>' : ''}
      </div>
    </div>
    <div class="actions">${action}</div>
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
    h += `<div class="section-head"><p>${t.shared ? 'Tema proposto dal sito: raccoglie' : 'Il tuo tema raccoglie'} ${esc(parts.join('; ') || 'solo le notizie salvate a mano')}.</p>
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
    <p>Un tema tuo unisce i temi che scegli e le notizie che contengono le tue parole chiave. Puoi anche salvarci a mano singole notizie da qualsiasi elenco.${MODE === 'static' ? ' I tuoi temi restano salvati in questo browser.' : ''}</p>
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
    <p>Su Android un sito non può diventare un widget: serve una piccola app. L'app Notiziario mette sulla Home un widget con le notizie di questo sito, aggiornate ogni 30 minuti. Puoi scegliere la prima pagina, un tema o uno dei temi del sito, e se vedere tutte le notizie, solo quelle italiane o solo dal mondo.</p>
    <p><a class="btn" href="${esc(apk)}" rel="noopener">Scarica l'app per Android</a></p>
    <h3>Come installarla</h3>
    <ol>
      <li>Apri questa pagina dal telefono e tocca <strong>Scarica l'app per Android</strong>.</li>
      <li>Apri il file scaricato, <em>Notiziario-widget.apk</em>. L'app non è sul Play Store: la prima volta Android chiede di consentire l'installazione da questa fonte (il browser o l'app File). Consentila e torna indietro.</li>
      <li>Tocca <strong>Installa</strong>, poi apri l'app e tocca <strong>Aggiungi il widget alla Home</strong>. In alternativa: tieni premuto su uno spazio vuoto della Home, tocca <strong>Widget</strong> e cerca <strong>Notiziario</strong>.</li>
    </ol>
    <h3>Nel widget</h3>
    <ul>
      <li>Tocca una notizia per leggerla; quelle in inglese si aprono già tradotte.</li>
      <li>Tocca il nome della sezione, sotto «Notiziario», per cambiare sezione o ambito.</li>
      <li>Tocca la freccia per aggiornare subito.</li>
      <li>Tienilo premuto per allargarlo: sui pieghevoli Samsung si adatta allo schermo aperto e chiuso.</li>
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
  let h = chip('', 'Prima pagina') + chip('tutte', 'Tutte');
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
  if (!S.news) {
    main.innerHTML = S.error
      ? `<div class="error-box"><p><strong>Non riesco a caricare le notizie.</strong></p><p>${esc(S.error)}</p></div>`
      : '<p class="loading">Carico le notizie da RaiNews, Google News e Samsung Newsroom…</p>';
    return;
  }
  let h;
  if (!p.length) h = renderHome();
  else if (p[0] === 'tutte') h = renderList(S.news.items, null);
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
  renderMain();
  renderTicker();
  document.querySelectorAll('#scope button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === S.scope)));
}

/* ---------------- interazioni ---------------- */
let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('bad', bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), bad ? 6000 : 2800);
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
    if (!confirm(`Eliminare il tema “${th?.name}”? Le notizie salvate a mano in questo tema andranno perse.`)) return;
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
      toast(`Notizia salvata in “${themeById(themeId)?.name}”`);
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
