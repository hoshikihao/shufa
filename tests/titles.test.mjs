import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findTitleAnnotation, applyTitleAnnotation } from '../site/js/titles.js';
const data = JSON.parse(readFileSync(new URL('../site/data/title-annotations.json', import.meta.url)));
test('统一题名校补验证具体版本的题目、作者和正文哈希', () => {
  const entry=data.entries.find(e=>e.title?.simp==='京口北固亭怀古');
  for(const target of entry.targets.filter(t=>t.id.startsWith('cp:'))) {
    assert.equal(findTitleAnnotation(data,target.id,target.original_title,target.original_author,target.body_sha256),entry);
    assert.throws(()=>findTitleAnnotation(data,target.id,target.original_title,target.original_author,'0'.repeat(64)),/原文不一致/);
  }
  const original={id:'cp:test',t_simp:'永遇乐',t_trad:'永遇樂',c_simp:'正文'};
  const p=applyTitleAnnotation(original,entry);
  assert.equal(p.t_simp,'永遇乐·京口北固亭怀古');assert.equal(p.c_simp,original.c_simp);assert.equal(original.t_simp,'永遇乐');
});
