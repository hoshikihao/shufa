// 同步快照规范；前后端共用，时间与本机主键不参与内容去重。
export const IMAGE_LIMIT = 20 * 1024 * 1024;
export const META_LIMIT = 128 * 1024;
export function workMetadata(work) {
  const metadata = { kind: work.kind || 'poem', title: String(work.title ?? '无题'), author: String(work.author || ''),
    edition: work.edition || 'trad', style: work.style || 'clean', format: 'png' };
  if (metadata.kind === 'writer') Object.assign(metadata, { text: String(work.text || ''), rows: Number(work.rows || 0), strip: !!work.strip });
  else Object.assign(metadata, { poemId: String(work.poemId || ''), selection: work.selection ? { from: Number(work.selection.from), to: Number(work.selection.to) } : null });
  // 素雅沿用旧快照，避免改变已有作品的指纹。
  const decoration = decorationId(work.decoration);
  if (decoration) metadata.decoration = decoration;
  const typeface = typefaceId(work.typeface);
  if (typeface) metadata.typeface = typeface;
  return metadata;
}
export async function imageDigest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
}
export const fingerprintWork = (metadata, imageHash) => imageDigest(new TextEncoder().encode(JSON.stringify([1, workMetadata(metadata), imageHash])));

export const papers = { clean: '素笺', zhalan: '乌丝栏', vermilion: '朱丝栏',
  bamboo: '竹青笺', peach: '桃花笺', antique: '仿古笺' };

export const decorations = { '': '素雅', meander: '回纹', ruyi: '如意', ice: '冰裂',
  plum: '疏梅', bamboo: '竹影', orchid: '兰韵', mountains: '远山' };
export const decorationId = value => typeof value === 'string' && Object.hasOwn(decorations, value) ? value : '';

export const typefaces = {
  '': '默认小楷', 'AI-XiaoKai': '原典精修', 'AI-XiaoKai-Standard': '标准小楷',
  'AI-XiaoKai-Light': '淡墨小楷', 'AI-XiaoKai-Bold': '浓墨高清', 'AI-XiaoKai-Antique': '古朴小楷',
  'AI-XiaoKai-Pen': '圣教序硬笔', ChuBanJingXiu: '初版精修', SanTieJingXiu: '三帖精修', ZhuangYuanZhengKai: '状元正楷'
};
export const typefaceId = value => typeof value === 'string' && Object.hasOwn(typefaces, value) ? value : '';
