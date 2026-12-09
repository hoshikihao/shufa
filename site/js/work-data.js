// 同步快照规范；前后端共用，时间与本机主键不参与内容去重。
export const IMAGE_LIMIT = 20 * 1024 * 1024;
export const META_LIMIT = 128 * 1024;
export function workMetadata(work) {
  const metadata = { kind: work.kind || 'poem', title: String(work.title || '无题'), author: String(work.author || ''),
    edition: work.edition || 'trad', style: work.style || 'clean', format: 'png' };
  if (metadata.kind === 'writer') Object.assign(metadata, { text: String(work.text || ''), rows: Number(work.rows || 0), strip: !!work.strip });
  else Object.assign(metadata, { poemId: String(work.poemId || ''), selection: work.selection ? { from: Number(work.selection.from), to: Number(work.selection.to) } : null });
  return metadata;
}
export async function imageDigest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
}
export const fingerprintWork = (metadata, imageHash) => imageDigest(new TextEncoder().encode(JSON.stringify([1, workMetadata(metadata), imageHash])));
