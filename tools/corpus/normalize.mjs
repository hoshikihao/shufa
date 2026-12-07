export const SOURCE_COMMIT = 'b8594f81a89752241442f2ce267d6f66f96704ee';
export const SOURCE_REPO = 'https://github.com/chinese-poetry/chinese-poetry';

const definitions = {
  tang: ['唐诗', '唐'], song: ['宋诗', '宋'], ci: ['宋词', '宋'], yuding: ['御定全唐诗', '唐'],
  yuanqu: ['元曲', '元'], shijing: ['诗经', '先秦'], chuci: ['楚辞', '先秦'],
  huajian: ['花间集', ''], nantang: ['南唐二主词', '五代'], caocao: ['曹操诗集', '汉'],
  nalan: ['纳兰性德诗集', '清'], youmengying: ['幽梦影', '清'], shuimo: ['水墨唐诗', '唐'],
  daxue: ['大学', '先秦'], zhongyong: ['中庸', '先秦'], mengzi: ['孟子', '先秦'], lunyu: ['论语', '先秦'],
  'tang-selected': ['唐诗三百首（全唐诗选本）', '唐'], 'ci-selected': ['宋词三百首', '宋'],
  'tang-supplement': ['唐诗补录', '唐'], featured: ['本站精选', ''],
  baijiaxing: ['百家姓', '宋'], dizigui: ['弟子规', '清'], guwenguanzhi: ['古文观止', ''],
  qianjiashi: ['千家诗', ''], qianziwen: ['千字文', '南北朝'],
  'sanzijing-new': ['三字经（新版）', ''], 'sanzijing-traditional': ['三字经（传统版）', ''],
  shenglvqimeng: ['声律启蒙', '清'], tangshisanbaishou: ['唐诗三百首', '唐'],
  wenzimengqiu: ['文字蒙求', '清'], youxueqionglin: ['幼学琼林', '明'],
  zengguangxianwen: ['增广贤文', ''], zhuzijiaxun: ['朱子家训', '清']
};
const collection = (id) => ({ id, name: definitions[id][0], dynasty: definitions[id][1] });
const dynasties = { yuan: '元', ming: '明', qing: '清', tang: '唐', song: '宋', '北宋': '宋', '南宋': '宋', '唐代': '唐', '宋代': '宋', '明代': '明', '清代': '清', '春秋': '先秦', '战国': '先秦', '戰國': '先秦' };

export function classifySource(path) {
  const parts = path.split('/'), name = parts.at(-1), root = parts[0];
  if (['loader', 'rank', 'strains'].includes(root) || /^authors?\./.test(name) || ['authors.json', 'intro.json', '表面结构字.json'].includes(name)) return { kind: 'metadata' };
  let id;
  if (root === '全唐诗') {
    if (/^poet\.tang\.\d+\.json$/.test(name)) id = 'tang';
    else if (/^poet\.song\.\d+\.json$/.test(name)) id = 'song';
    else id = { '唐诗三百首.json': 'tang-selected', '唐诗补录.json': 'tang-supplement' }[name];
  } else if (root === '宋词') id = name === '宋词三百首.json' ? 'ci-selected' : /^ci\.song\.(\d+|2019y)\.json$/.test(name) ? 'ci' : null;
  else if (root === '御定全唐詩' && /^\d{3}\.json$/.test(name)) id = 'yuding';
  else if (root === '五代诗词') id = parts[1] === 'huajianji' ? 'huajian' : name === 'poetrys.json' ? 'nantang' : null;
  else if (root === '四书五经' || root === '蒙学') id = name.slice(0, -5);
  else id = { '元曲': 'yuanqu', '诗经': 'shijing', '楚辞': 'chuci', '曹操诗集': 'caocao', '纳兰性德': 'nalan', '幽梦影': 'youmengying', '水墨唐诗': 'shuimo', '论语': 'lunyu' }[root];
  if (!definitions[id]) throw new Error('未识别的上游数据文件：' + path);
  return { kind: path.includes('/error/') ? 'quality' : 'body', collection: collection(id) };
}

export function normalizeFile(path, data) {
  const source = classifySource(path);
  if (source.kind === 'metadata') return [];
  const col = source.collection, result = [];
  const emit = (node, pointer, title, author, paragraphs, hierarchy) => {
    if (!Array.isArray(paragraphs) || !paragraphs.every((s) => typeof s === 'string')) throw new Error('正文结构无法识别：' + path + pointer);
    const originalAuthor = author || '';
    let dynasty = node.dynasty || col.dynasty;
    const marked = originalAuthor.match(/^（([^）]+)）(.+)$/) || originalAuthor.match(/^([^：]+)：(.+)$/);
    if (marked) { dynasty = marked[1]; author = marked[2]; }
    if (col.id === 'wenzimengqiu') author = author.split('（')[0];
    dynasty = dynasties[dynasty] || dynasty;
    const metadata = Object.fromEntries(Object.entries(node).filter(([key]) => !['paragraphs', 'para', 'content'].includes(key)));
    if (source.kind === 'quality') metadata.quality = node.error_type || ['原数据待校'];
    result.push({ collection: col, title: title || '无题', author: (author || '').trim(), originalAuthor, dynasty,
      paragraphs, hierarchy, metadata, source: { path, pointer, id: node.id || null } });
  };
  const walk = (node, pointer, trail, inheritedAuthor = '', fallback = col.name) => {
    if (Array.isArray(node)) { node.forEach((child, i) => walk(child, pointer + '/' + i, trail, inheritedAuthor, fallback)); return; }
    if (!node || typeof node !== 'object') throw new Error('篇章结构无法识别：' + path + pointer);
    const title = node.title === '' ? '无题' : node.title || node.chapter || node.subchapter || node.rhythmic || node.type || fallback;
    const author = node.author ?? inheritedAuthor;
    const hierarchy = [...trail];
    for (const name of [node.chapter, node.section, title].filter(Boolean)) if (!hierarchy.includes(name)) hierarchy.push(name);
    for (const key of ['paragraphs', 'para', 'content']) {
      const value = node[key];
      if (typeof value === 'string' || (Array.isArray(value) && value.every((s) => typeof s === 'string'))) {
        emit(node, pointer, title, author, typeof value === 'string' ? [value] : value, hierarchy); return;
      }
      if (Array.isArray(value)) {
        value.forEach((child, i) => {
          if (child?.subchapter && !child.chapter && !child.title) child = { ...child, title: title + '·' + child.subchapter };
          walk(child, pointer + '/' + key + '/' + i, hierarchy, author, title);
        });
        if (node.preface) emit({}, pointer + '/preface', title + '·序', author, node.preface, [...hierarchy, '序']);
        return;
      }
    }
    throw new Error('缺少正文结构：' + path + pointer);
  };
  if (col.id === 'youmengying') data.forEach((node, i) => emit({ ...node, author_source: '幽梦影/README.md' }, '/' + i, '幽梦影·第' + (i + 1) + '则', '张潮', [node.content], [col.name, String(i + 1)]));
  else walk(data, '', [], col.id === 'caocao' ? '曹操' : '');
  return result;
}

export function normalizeFeatured(list) {
  return list.map((p, i) => ({ collection: collection('featured'), title: p.t_trad, author: p.a_trad, originalAuthor: p.a_trad,
    dynasty: p.cat === '唐诗' ? '唐' : p.cat === '宋词' ? '宋' : '', paragraphs: [p.c_trad], hierarchy: ['本站精选', p.cat],
    source: { path: 'site/data/anthology.json', pointer: '/' + i, id: p.id }, metadata: { cat: p.cat },
    editions: { simp: { title: p.t_simp, author: p.a_simp, paragraphs: [p.c_simp] }, trad: { title: p.t_trad, author: p.a_trad, paragraphs: [p.c_trad] } } }));
}
