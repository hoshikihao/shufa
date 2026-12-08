import test from 'node:test';
import assert from 'node:assert/strict';
import { selectParagraphs } from '../site/js/poems.js';

const poem = { id: 'cp:test', t_simp: '孟子', paragraphs_simp: ['第一段。', '第二段。', '第三段。'], paragraphs_trad: ['第一段。', '第二段。', '第三段。'], c_simp: '第一段。\n第二段。\n第三段。', c_trad: '第一段。\n第二段。\n第三段。' };
test('只有明确的合法起止段才选取正文，原对象和全文保持完整', () => {
  assert.equal(selectParagraphs(poem, null, null), poem);
  const selected = selectParagraphs(poem, '2', '3');
  assert.equal(selected.c_simp, '第二段。\n第三段。');
  assert.equal(selected.count, 6);
  assert.equal(poem.paragraphs_simp.length, 3);
  assert.deepEqual(selected.selection, { from: 2, to: 3, total: 3 });
  for (const range of [['0', '2'], ['2', '1'], ['1', '4'], ['x', '2'], ['1', null]]) assert.throws(() => selectParagraphs(poem, ...range), /选段/);
});
