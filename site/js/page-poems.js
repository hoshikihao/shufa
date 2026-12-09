// 全集仅在查询和选中时请求列表与全文。
import { loadPoem, displayText, corpusRequest, selectParagraphs } from './poems.js';
import { reducedMotion } from './water.js';

const $ = (id) => document.getElementById(id);
const input = $('poemSearch'), listEl = $('list'), label = $('resultLabel'), empty = $('empty'), more = $('more');
const params = new URLSearchParams(location.search);
const state = { q: params.get('q') || '', id: params.get('id'), collection: params.get('collection') === 'featured' ? '' : params.get('collection') || '', dynasty: params.get('dynasty') || '', scope: params.get('scope') || 'all' };
let remote = [], total = 0, next = null, readerPoem = null, queryController, readerController, collectionsPromise, composing = false;

function syncUrl() {
  const p = new URLSearchParams();
  for (const [key, value] of Object.entries(state)) if (value) p.set(key, value);
  history.replaceState(null, '', '?' + p.toString());
}
function renderList() {
  const list = remote;
  label.textContent = `${state.q ? '「' + state.q + '」' : ''}共 ${total} 篇 · 已加载 ${list.length} 篇`;
  listEl.replaceChildren(...list.map((p) => {
    const li = document.createElement('li'), b = document.createElement('button'); b.type = 'button';
    b.setAttribute('aria-current', String(p.id === state.id));
    for (const [cls, text] of [['t', p.t_simp], ['a', [p.a_simp || '未署名', p.dynasty].filter(Boolean).join(' · ')], ['n', p.missing ? '缺正文' : p.count + ' 字'],
      ['s', p.title_parts?.prologue?.simp ? '题序：' + p.title_parts.prologue.simp : p.subtitle || p.preview], ['source', p.source_names.join(' · ') + (p.source_count > 1 ? ` · ${p.source_count} 个来源` : '')]]) {
      if (!text) continue;
      const s = document.createElement('span'); s.className = cls; s.textContent = text; b.append(s);
    }
    b.addEventListener('click', () => pick(p.id, true)); li.append(b); return li;
  }));
  empty.hidden = list.length > 0; more.hidden = !next; more.disabled = false;
}
function disableCreate(disabled) {
  $('toCreate').setAttribute('aria-disabled', String(disabled)); $('toCreate').tabIndex = disabled ? -1 : 0;
  if (disabled) $('toCreate').removeAttribute('href');
}
function clearReader(title = '请选择诗文', hint = '选中后在这里阅读全文') {
  readerController?.abort(); readerPoem = null; disableCreate(true);
  $('poemTitle').textContent = title; $('poemMeta').textContent = ''; $('poemText').textContent = '';
  $('readerSources').hidden = true; $('sourceList').replaceChildren();
  $('poemPrologue').hidden = true; $('poemPrologue').textContent = '';
  $('readerHint').textContent = hint; $('selection').hidden = true;
}
function renderReader(p) {
  readerPoem = p;
  const sources = (p.sources || []).filter((source) => source.collection !== '本站精选');
  for (const evidence of p.title_parts?.evidence || []) sources.push({ ...evidence, collection: '题名校补 · ' + evidence.label, path: evidence.url });
  $('readerSources').hidden = !sources.length; $('readerSources').open = false;
  $('sourceSummary').textContent = `来源 · ${sources.length} 处`;
  $('sourceList').replaceChildren(...sources.map((source) => {
    const li = document.createElement('li'), a = document.createElement('a');
    a.href = source.url; a.target = '_blank'; a.rel = 'noopener';
    const sameFile = sources.filter((s) => s.collection === source.collection && s.path === source.path).length > 1;
    a.textContent = source.collection + (sameFile ? ` · ${source.path.split('/').at(-1)} · 条目 ${source.pointer || '/'}` : '');
    li.append(a); return li;
  }));
  $('poemTitle').textContent = p.t_simp;
  const prologue = p.title_parts?.prologue?.simp || '';
  $('poemPrologue').hidden = !prologue; $('poemPrologue').textContent = prologue ? '题序：' + prologue : '';
  $('poemMeta').textContent = [p.a_simp || '未署名', p.dynasty || (p.cat === '本站精选' ? '' : p.cat), `${p.count} 字`].filter(Boolean).join(' · ');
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
}
async function pick(id, scroll = false) {
  state.id = id; renderList(); syncUrl(); readerController?.abort();
  const controller = new AbortController(); readerController = controller;
  disableCreate(true); $('selection').hidden = true; $('readerSources').hidden = true;
  $('poemPrologue').hidden = true;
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
async function ensureCollections() {
  if (!collectionsPromise) collectionsPromise = corpusRequest('collections').then((data) => {
    for (const [id, entries] of [['collectionFilter', data.collections.filter((c) => c.id !== 'featured').map((c) => [c.id, c.name])], ['dynastyFilter', data.dynasties.map((d) => [d, d])]]) {
      $(id).replaceChildren($(id).options[0], ...entries.map(([value, name]) => new Option(name, value)));
    }
    return data;
  }).catch((error) => { collectionsPromise = null; throw error; });
  await collectionsPromise;
  $('collectionFilter').value = state.collection; $('dynastyFilter').value = state.dynasty;
}
async function updateRemote(append = false) {
  queryController?.abort(); const controller = new AbortController(); queryController = controller;
  if (!append) { remote = []; total = 0; next = null; renderList(); clearReader('正在查找……'); }
  empty.hidden = true;
  more.disabled = true; label.textContent = '正在查找……'; syncUrl();
  try {
    await ensureCollections();
    if (controller.signal.aborted) return;
    const p = new URLSearchParams();
    for (const [key, value] of [['q', state.q], ['collection', state.collection], ['dynasty', state.dynasty], ['scope', state.scope]]) if (value) p.set(key, value);
    if (append && next) p.set('cursor', next);
    const data = await corpusRequest('poems?' + p, { signal: controller.signal });
    if (controller.signal.aborted) return;
    remote = append ? [...remote, ...data.items] : data.items; total = data.total; next = data.next; renderList();
    if (!append) {
      if (!state.id) state.id = remote[0]?.id;
      if (state.id) pick(state.id);
      else clearReader('没有找到诗文', '换个关键词或文集试试');
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    label.textContent = error.message; more.disabled = false;
    if (!append) clearReader('诗库暂未取到', '请重试查询');
  }
}
input.addEventListener('compositionstart', () => { composing = true; });
input.addEventListener('compositionend', () => { composing = false; });
$('searchForm').addEventListener('submit', (e) => {
  e.preventDefault(); if (composing) return;
  state.q = input.value.trim(); state.id = null;
  updateRemote();
});
for (const [id, key] of [['collectionFilter', 'collection'], ['dynastyFilter', 'dynasty'], ['scopeFilter', 'scope']]) $(id).addEventListener('change', () => { state[key] = $(id).value; state.id = null; updateRemote(); });
more.addEventListener('click', () => updateRemote(true));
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

input.value = state.q;
$('scopeFilter').value = state.scope;
function updateSearchHint() {
  $('searchHint').textContent = state.scope === 'author' ? '输入完整作者姓名，统计其作品。' : state.scope === 'body' ? '正文至少输入两个字。' : '单字搜索匹配题目' + (state.scope === 'all' ? '或作者' : '') + '的开头。';
}
$('scopeFilter').addEventListener('change', updateSearchHint);
updateSearchHint();
disableCreate(true);
updateRemote();
