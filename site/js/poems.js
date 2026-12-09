// 诗库：统一使用只读接口，旧标识由服务端核实映射。

const HAN = /[㐀-鿿豈-﫿\u{20000}-\u{3134f}]/gu;

// 竖排展示用的正文：诗词每句一行，古文、经文连排
export function displayText(p) {
  if (p.paragraphs_simp) return p.paragraphs_simp.join('\n');
  if (p.cat === '古文名篇' || p.cat === '经文国学') return p.c_simp;
  return p.c_simp.replace(/([。！？])(?=.)/g, '$1\n');
}

// 列表和单篇均按需读取。
export async function corpusRequest(path, { signal } = {}) {
  const response = await fetch('/api/' + path, { signal });
  if (!(response.headers.get('content-type') || '').includes('application/json')) throw new Error('诗库暂时无法连接，请稍后重试');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '诗库读取失败，请重试');
  return data;
}

export async function loadPoem(id, options = {}) {
  if (!id) return null;
  return corpusRequest('poems/' + encodeURIComponent(id), options);
}

export function selectParagraphs(poem, from, to) {
  if (from === null && to === null) return poem;
  const simple = poem.paragraphs_simp || [poem.c_simp], trad = poem.paragraphs_trad || [poem.c_trad];
  if (!/^\d+$/.test(from || '') || !/^\d+$/.test(to || '')) throw new Error('选段范围不正确，请返回诗文页重新选择');
  const start = Number(from), end = Number(to);
  if (simple.length !== trad.length || start < 1 || end < start || end > simple.length) throw new Error('选段范围不正确，请返回诗文页重新选择');
  const paragraphs_simp = simple.slice(start - 1, end), paragraphs_trad = trad.slice(start - 1, end);
  const c_simp = paragraphs_simp.join('\n');
  return { ...poem, paragraphs_simp, paragraphs_trad, c_simp, c_trad: paragraphs_trad.join('\n'), count: (c_simp.match(HAN) || []).length, selection: { from: start, to: end, total: simple.length } };
}
