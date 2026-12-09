// 校补只匹配已核对的具体版本，正文、作者或原题变化时拒绝沿用。
export function findTitleAnnotation(data, id, title, author, bodyHash) {
  const entry = data.entries.find(e => e.targets.some(t => t.id === id));
  if (!entry) return null;
  const target = entry.targets.find(t => t.id === id);
  if (target.original_title !== title || target.original_author !== author || target.body_sha256 !== bodyHash) throw new Error('题名校补与原文不一致：' + id);
  return entry;
}

export function applyTitleAnnotation(poem, entry) {
  if (!entry) return poem;
  const full = edition => entry.rhythmic[edition] + (entry.title ? '·' + entry.title[edition] : '');
  return { ...poem, original_t_simp: poem.t_simp, original_t_trad: poem.t_trad,
    t_simp: full('simp'), t_trad: full('trad'),
    title_parts: { rhythmic: entry.rhythmic, title: entry.title, prologue: entry.prologue || null, status: entry.status, evidence: entry.evidence } };
}
