// 精选本机浏览；全集仅在查询和选中时请求列表与全文。
import { CATS, loadPoems, loadPoem, byCat, search, displayText, corpusRequest, selectParagraphs } from './poems.js';
import { reducedMotion } from './water.js';

const PAGE = 12, $ = (id) => document.getElementById(id);
const input = $('poemSearch'), catsEl = $('cats'), listEl = $('list'), label = $('resultLabel'), empty = $('empty'), more = $('more');
const params = new URLSearchParams(location.search);
const state = { scope: params.get('scope') === 'all' || params.get('id')?.startsWith('cp:') ? 'all' : 'featured', cat: CATS.includes(params.get('cat')) ? params.get('cat') : '古文名篇', q: params.get('q') || '', id: params.get('id'), shown: PAGE, collection: params.get('collection') || '', dynasty: params.get('dynasty') || '' };
let all = [], remote = [], next = null, readerPoem = null, queryController, readerController, collectionsPromise, composing = false;

function results() { return state.scope === 'all' ? remote : state.q ? search(all, state.q) : byCat(all, state.cat); }
function syncUrl() {
  const p = new URLSearchParams();
  if (state.scope === 'all') {
    p.set('scope', 'all');
    if (state.collection) p.set('collection', state.collection);
    if (state.dynasty) p.set('dynasty', state.dynasty);
  } else if (!state.q) p.set('cat', state.cat);
  if (state.q) p.set('q', state.q);
  if (state.id) p.set('id', state.id);
  history.replaceState(null, '', '?' + p.toString());
}
function renderScope() {
  const full = state.scope === 'all';
  $('scopeFeatured').setAttribute('aria-pressed', String(!full));
  $('scopeCorpus').setAttribute('aria-pressed', String(full));
  catsEl.hidden = full; $('corpusFilters').hidden = !full; $('searchSubmit').hidden = !full;
  input.value = state.q;
}
function renderCats() {
  catsEl.replaceChildren(...CATS.map((name) => {
    const b = document.createElement('button'); b.type = 'button';
    b.setAttribute('aria-pressed', String(!state.q && name === state.cat)); b.append(name);
    const n = document.createElement('small'); n.textContent = byCat(all, name).length; b.append(n);
    b.addEventListener('click', () => { state.cat = name; state.q = ''; state.id = null; state.shown = PAGE; input.value = ''; updateFeatured(); });
    return b;
  }));
}
function renderList() {
  const full = state.scope === 'all', list = results();
  label.textContent = full ? `已载入 ${list.length} 篇${state.q ? ' · 「' + state.q + '」' : ''}` : state.q ? `「${state.q}」找到 ${list.length} 篇` : `${state.cat} · 共 ${list.length} 篇`;
  listEl.replaceChildren(...(full ? list : list.slice(0, state.shown)).map((p) => {
    const li = document.createElement('li'), b = document.createElement('button'); b.type = 'button';
    b.setAttribute('aria-current', String(p.id === state.id));
    for (const [cls, text] of [['t', p.t_simp], ['a', p.a_simp || '未署名'], ['n', p.missing ? '缺正文' : p.count + ' 字']]) {
      const s = document.createElement('span'); s.className = cls; s.textContent = text; b.append(s);
    }
    b.addEventListener('click', () => pick(p.id, true)); li.append(b); return li;
  }));
  empty.hidden = list.length > 0; more.hidden = full ? !next : list.length <= state.shown; more.disabled = false;
}
function disableCreate(disabled) {
  $('toCreate').setAttribute('aria-disabled', String(disabled)); $('toCreate').tabIndex = disabled ? -1 : 0;
  if (disabled) $('toCreate').removeAttribute('href');
}
function clearReader(title = '请选择诗文', hint = '选中后在这里阅读全文') {
  readerController?.abort(); readerPoem = null; disableCreate(true);
  $('poemTitle').textContent = title; $('poemMeta').textContent = ''; $('poemText').textContent = '';
  $('readerHint').textContent = hint; $('selection').hidden = true; $('poemSources').hidden = true;
}
function renderReader(p) {
  readerPoem = p;
  $('poemTitle').textContent = p.t_simp;
  $('poemMeta').textContent = `${p.a_simp || '未署名'} · ${p.dynasty || p.cat} · ${p.count} 字`;
  const parts = p.paragraphs_simp || [p.c_simp], long = p.count > 2000;
  $('poemText').textContent = long && parts.length > 1 ? parts.map((s, i) => `〔${i + 1}〕${s}`).join('\n') : displayText(p);
  $('poemText').scrollLeft = 0;
  $('readerHint').textContent = p.missing ? '原数据缺少正文，这一条暂不能书写' : long ? '篇幅较长，请明确选择段落后书写' : '下一步选择繁简与格式';
  $('toCreate').href = 'create.html?id=' + encodeURIComponent(p.id); disableCreate(p.missing || long);
  $('selection').hidden = p.missing || (parts.length <= 1 && !long);
  for (const [id, value] of [['fromParagraph', 1], ['toParagraph', parts.length]]) {
    $(id).value = value; $(id).max = parts.length;
  }
  $('selectionHint').textContent = `原文共 ${parts.length} 段。` + (long && parts.length > 1 ? '正文中的〔数字〕为选段用段号。' : '') + '保留全文阅读，也可选择段落书写。';
  $('selectionSummary').textContent = long ? '选择起止段后点「使用选段」；也可明确选择全部段落。' : '';
  $('selectionPreview').hidden = true;
  const sources = p.sources || [];
  $('poemSources').hidden = !sources.length; $('sourceList').replaceChildren();
  for (const source of sources) {
    const line = document.createElement('p'), a = document.createElement('a');
    a.href = source.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = source.collection + ' · ' + source.path;
    line.append(a, document.createTextNode(' · ' + (source.pointer || '/') + (source.metadata.quality ? ' · 原数据待校' : '')));
    $('sourceList').append(line);
  }
}
async function pick(id, scroll = false) {
  state.id = id; renderList(); syncUrl(); readerController?.abort();
  const controller = new AbortController(); readerController = controller;
  disableCreate(true); $('selection').hidden = true; $('poemSources').hidden = true;
  $('poemTitle').textContent = '正在取全文……'; $('poemMeta').textContent = ''; $('poemText').textContent = ''; readerPoem = null;
  try {
    const p = await loadPoem(id, { signal: controller.signal });
    if (controller.signal.aborted) return;
    if (!p) throw new Error('没有找到这篇诗文');
    renderReader(p);
    const reader = $('reader');
    if (scroll && reader.getBoundingClientRect().top > window.innerHeight * .6) reader.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  } catch (error) {
    if (error.name !== 'AbortError') { $('poemTitle').textContent = '全文暂未取到'; $('readerHint').textContent = error.message; }
  }
}
function updateFeatured() {
  renderCats();
  if (!all.some((p) => p.id === state.id)) state.id = !state.q && state.cat === '古文名篇' ? 'p0010' : results()[0]?.id;
  renderList(); syncUrl(); if (state.id) pick(state.id); else clearReader('没有找到诗文', '换个关键词试试');
}
async function ensureCollections() {
  if (!collectionsPromise) collectionsPromise = corpusRequest('collections').then((data) => {
    for (const [id, entries] of [['collectionFilter', data.collections.map((c) => [c.id, `${c.name} · ${c.count}`])], ['dynastyFilter', data.dynasties.map((d) => [d, d])]]) {
      $(id).replaceChildren($(id).options[0], ...entries.map(([value, name]) => new Option(name, value)));
    }
    return data;
  }).catch((error) => { collectionsPromise = null; throw error; });
  await collectionsPromise;
  $('collectionFilter').value = state.collection; $('dynastyFilter').value = state.dynasty;
}
async function updateRemote(append = false) {
  queryController?.abort(); const controller = new AbortController(); queryController = controller;
  if (!append) { remote = []; next = null; renderList(); clearReader('正在查询全集……'); }
  more.disabled = true; label.textContent = '正在查询全集……'; syncUrl();
  try {
    await ensureCollections();
    if (controller.signal.aborted || state.scope !== 'all') return;
    const p = new URLSearchParams();
    for (const [key, value] of [['q', state.q], ['collection', state.collection], ['dynasty', state.dynasty]]) if (value) p.set(key, value);
    if (append && next) p.set('cursor', next);
    const data = await corpusRequest('poems?' + p, { signal: controller.signal });
    if (controller.signal.aborted || state.scope !== 'all') return;
    remote = append ? [...remote, ...data.items] : data.items; next = data.next; renderList();
    if (!append) {
      if (!state.id) state.id = remote[0]?.id;
      if (state.id) pick(state.id);
      else clearReader('没有找到诗文', '换个关键词或文集试试');
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    label.textContent = error.message; more.disabled = false;
    if (!append) clearReader('全集暂未取到', '可重试查询，或先浏览精选');
  }
}
async function switchScope(scope) {
  state.scope = scope; state.id = null; queryController?.abort(); readerController?.abort(); renderScope();
  if (scope === 'all') updateRemote(); else { all = await loadPoems(); updateFeatured(); }
}
$('scopeFeatured').addEventListener('click', () => switchScope('featured'));
$('scopeCorpus').addEventListener('click', () => switchScope('all'));
input.addEventListener('compositionstart', () => { composing = true; });
input.addEventListener('compositionend', () => { composing = false; if (state.scope === 'featured') onInput(); });
function onInput(e) {
  if (composing || e?.isComposing || state.scope === 'all') return;
  state.q = input.value.trim(); state.id = null; state.shown = PAGE; updateFeatured();
}
input.addEventListener('input', onInput);
$('searchForm').addEventListener('submit', (e) => {
  e.preventDefault(); if (composing) return;
  state.q = input.value.trim(); state.id = null; state.shown = PAGE;
  if (state.scope === 'all') updateRemote(); else updateFeatured();
});
for (const [id, key] of [['collectionFilter', 'collection'], ['dynastyFilter', 'dynasty']]) $(id).addEventListener('change', () => { state[key] = $(id).value; state.id = null; updateRemote(); });
more.addEventListener('click', () => { if (state.scope === 'all') updateRemote(true); else { state.shown += PAGE; renderList(); } });
$('toCreate').addEventListener('click', (e) => { if ($('toCreate').getAttribute('aria-disabled') === 'true') e.preventDefault(); });
for (const id of ['fromParagraph', 'toParagraph']) $(id).addEventListener('input', () => { disableCreate(true); $('selectionSummary').textContent = '范围已变更，请点「使用选段」'; $('selectionPreview').hidden = true; });
$('applySelection').addEventListener('click', () => {
  if (!readerPoem) return;
  try {
    const selected = selectParagraphs(readerPoem, $('fromParagraph').value, $('toParagraph').value);
    $('toCreate').href = 'create.html?' + new URLSearchParams({ id: selected.id, from: selected.selection.from, to: selected.selection.to });
    disableCreate(false);
    $('selectionSummary').textContent = `已选择第 ${selected.selection.from}—${selected.selection.to} 段，共 ${selected.count} 字。` + (selected.count > 2000 ? '全文排版文字会较小。' : '');
    $('selectionPreview').textContent = selected.c_simp; $('selectionPreview').hidden = false;
  } catch (error) { disableCreate(true); $('selectionSummary').textContent = error.message; }
});

renderScope(); disableCreate(true);
loadPoems().then((list) => {
  all = list;
  const chosen = all.find((p) => p.id === state.id);
  if (chosen && !params.has('cat')) state.cat = chosen.cat;
  if (state.scope === 'all') updateRemote(); else updateFeatured();
}).catch((error) => { label.textContent = error.message; });
