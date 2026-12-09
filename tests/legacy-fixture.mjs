// 历史输入只用于复现旧库和验证清理；不参与导入或浏览器路径。
export function legacyRecords(list) {
  return list.map((p, i) => ({ collection: { id: 'featured', name: '本站精选' }, title: p.t_trad, author: p.a_trad, originalAuthor: p.a_trad,
    dynasty: p.cat === '唐诗' ? '唐' : p.cat === '宋词' ? '宋' : '', paragraphs: [p.c_trad], hierarchy: ['本站精选',p.cat],
    source: { path: 'site/data/anthology.json', pointer: '/' + i, id: p.id }, metadata: { cat: p.cat },
    editions: { simp: { title:p.t_simp,author:p.a_simp,paragraphs:[p.c_simp] },trad:{title:p.t_trad,author:p.a_trad,paragraphs:[p.c_trad]} } }));
}
