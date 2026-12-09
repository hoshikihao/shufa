import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { annotateLegacyPoem } from '../site/js/titles.js';
const data = JSON.parse(readFileSync(new URL('../site/data/title-annotations.json', import.meta.url)));
const poems = JSON.parse(readFileSync(new URL('../site/data/anthology.json', import.meta.url)));

test('旧链接应用同一题名校补，繁简生成标题完整，正文和原对象不变', async () => {
  const poem = poems.find(p => p.id === 'p0439');
  const p = await annotateLegacyPoem(poem, data);
  assert.equal(p.t_simp, '永遇乐·京口北固亭怀古');
  assert.equal(p.t_trad, '永遇樂·京口北固亭懷古');
  assert.equal(p.id, 'p0439');
  assert.equal(p.c_simp, poem.c_simp);
  assert.equal(p.original_t_trad, '永遇樂');
  assert.equal(poem.t_simp, '永遇乐');
  await assert.rejects(annotateLegacyPoem({ ...poem, c_trad: poem.c_trad + '異' }, data), /原文不一致/);
  await assert.rejects(annotateLegacyPoem({ ...poem, a_trad: '蘇軾' }, data), /原文不一致/);
  const other = { ...poem, id: 'p9999' };
  assert.equal(await annotateLegacyPoem(other, data), other);
});
test('校补表中的每个旧诗库目标均能校验且无重复ID，未核实的作品不编词题', async () => {
  const targets = data.entries.flatMap(e => e.targets.map(t => t.id));
  assert.equal(targets.length, new Set(targets).size);
  for (const id of targets.filter(id => id.startsWith('p'))) {
    const p = await annotateLegacyPoem(poems.find(p => p.id === id), data);
    assert.ok(p.title_parts.evidence.length);
  }
  const untitled = poems.find(p => p.c_simp.startsWith('莫听穿林打叶声'));
  assert.equal((await annotateLegacyPoem(untitled, data)).t_simp, '定风波');
});
