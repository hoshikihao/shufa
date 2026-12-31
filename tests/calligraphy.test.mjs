import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { needsKai } from '../site/js/kai-coverage.js';

test('补字索引区分繁简，所有引用的切片均为 WOFF2', () => {
  const pages = new Set();
  for (let c = 0; c <= 0xffff; c++) {
    if (needsKai(c, 'trad') || needsKai(c, 'simp')) pages.add((c >> 8).toString(16));
  }
  for (const page of pages) {
    const file = new URL('../site/fonts/tw-kai-' + page + '.woff2', import.meta.url);
    assert.equal(readFileSync(file).toString('ascii', 0, 4), 'wOF2');
  }
  assert.equal(needsKai('亸'.codePointAt(0), 'trad'), false);
  assert.equal(needsKai('亸'.codePointAt(0), 'simp'), true);
  assert.equal(needsKai(0x20000, 'simp'), false);
});

for (const local of [true, false]) {
  test(local ? '本机楷体可用时不下载相应切片' : '正楷切片按需加载，失败可重试，同一码段复用', async t => {
    const requests = [];
    globalThis.document = { fonts: new Set() };
    globalThis.FontFace = class {
      constructor(family, src) { this.family = family; this.src = src; }
      async load() {
        requests.push(this.family);
        if (!local && this.family === 'writer-kai') throw new Error('无本机楷体');
        if (this.family === 'writer-tw' && requests.length === 3) throw new Error('首次请求失败');
        return this;
      }
    };
    t.after(() => { delete globalThis.document; delete globalThis.FontFace; });
    const { loadFont } = await import('../site/js/calligraphy.js?local=' + local);
    const edition = 'trad';
    await loadFont({ edition, text: '小石潭記' });
    assert.deepEqual(requests, ['writer-trad']);
    if (!local) await assert.rejects(loadFont({ edition, title: '嵁' }), /正楷补字载入失败/);
    await loadFont({ edition, title: '嵁', author: '佁' });
    await loadFont({ edition, text: '佁然不動嵁' });
    const slices = [...document.fonts].filter(f => f.family === 'writer-tw');
    assert.equal(requests.length, local ? 2 : 5);
    assert.deepEqual(slices.map(f => f.src), local ? [] : ['url("fonts/tw-kai-5d.woff2")', 'url("fonts/tw-kai-4f.woff2")']);
  });
}

test('精修简体缺「脩」且无本机楷体时仅该字使用默认简体', async () => {
  const { drawSheet } = await import('../site/js/calligraphy.js?jingxiu');
  for (const typeface of ['ChuBanJingXiu', 'SanTieJingXiu', 'AI-XiaoKai-Pen']) {
    const drawn = [];
    const ctx = { save() {}, restore() {}, scale() {}, fillRect() {}, fillText(ch) { drawn.push([ch, this.font]); } };
    drawSheet({ getContext: () => ctx }, { edition: 'simp', typeface, text: '脩竹' });
    const primary = '82px "writer-' + typeface + '-simp"';
    assert.deepEqual(drawn, [['脩', typeface === 'AI-XiaoKai-Pen' ? primary : '82px writer-simp'], ['竹', primary]]);
  }
});

test('默认与九款内置字体按繁简独立加载，重复选择复用，同名文件分目录', async t => {
  const { typefaces } = await import('../site/js/work-data.js');
  const { loadFont } = await import('../site/js/calligraphy.js?embedded');
  const requests = [];
  globalThis.document = { fonts: new Set() };
  globalThis.FontFace = class {
    constructor(family, src) { this.family = family; this.src = src; }
    async load() { requests.push(this.src); return this; }
  };
  t.after(() => { delete globalThis.document; delete globalThis.FontFace; });
  for (const typeface of Object.keys(typefaces)) {
    for (const edition of ['trad', 'simp']) {
      const options = { typeface, edition, text: '明月' };
      const before = requests.length;
      await Promise.all([loadFont(options), loadFont(options)]);
      const folder = typeface ? 'fonts/extended/' : 'fonts/';
      const path = folder + 'LiuChunlin-' + (typeface || 'AI-XiaoKai') + '-' + (edition === 'trad' ? 'Trad' : 'Simp') + '-PersonalFree.ttf';
      assert.deepEqual(requests.slice(before), ['url("' + path + '")']);
      assert.equal(readFileSync(new URL('../site/' + path, import.meta.url)).readUInt32BE(), 0x10000);
    }
  }
  assert.equal(new Set(requests).size, 20);
  assert.equal(new Set([...document.fonts].map(font => font.family)).size, 20);
});
