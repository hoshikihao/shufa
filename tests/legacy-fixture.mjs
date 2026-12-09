// 历史输入只用于复现旧库和验证清理；不参与导入或浏览器路径。
export function legacyRecords(list) {
  return list.map((p, i) => ({ collection: { id: 'featured', name: '本站精选' }, title: p.t_trad, author: p.a_trad, originalAuthor: p.a_trad,
    dynasty: p.cat === '唐诗' ? '唐' : p.cat === '宋词' ? '宋' : '', paragraphs: [p.c_trad], hierarchy: ['本站精选',p.cat],
    source: { path: 'site/data/anthology.json', pointer: '/' + i, id: p.id }, metadata: { cat: p.cat },
    editions: { simp: { title:p.t_simp,author:p.a_simp,paragraphs:[p.c_simp] },trad:{title:p.t_trad,author:p.a_trad,paragraphs:[p.c_trad]} } }));
}

// 旧精选 p0439 原记录，仅用于题名校补及旧库升级回归测试。
export const legacyTitlePoem = {
  "id": "p0439",
  "cat": "宋词",
  "t_trad": "永遇樂",
  "t_simp": "永遇乐",
  "a_trad": "辛棄疾",
  "a_simp": "辛弃疾",
  "c_trad": "千古江山，英雄無覓，孫仲謀處。舞榭歌台，風流總被，雨打風吹去。斜陽草樹，尋常巷陌，人道寄奴曾住。想當年，金戈鐵馬，氣吞萬里如虎。元嘉草草，封狼居胥，贏得倉皇北顧。四十三年，望中猶記，烽火揚州路。可堪回首，佛狸祠下，一片神鴉社鼓。憑誰問，廉頗老矣，尚能飯否。",
  "c_simp": "千古江山，英雄无觅，孙仲谋处。舞榭歌台，风流总被，雨打风吹去。斜阳草树，寻常巷陌，人道寄奴曾住。想当年，金戈铁马，气吞万里如虎。元嘉草草，封狼居胥，赢得仓皇北顾。四十三年，望中犹记，烽火扬州路。可堪回首，佛狸祠下，一片神鸦社鼓。凭谁问，廉颇老矣，尚能饭否。"
};
