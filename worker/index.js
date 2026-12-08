import { normalizeQuery, searchTokens, dynastyLabel, dynastyValues } from './text.js';

const columns = 'p.n,p.id,coalesce(p.ts,p.title) t_simp,coalesce(p.ats,p.author) a_simp,coalesce(p.tt,p.title) t_trad,coalesce(p.att,p.author) a_trad,p.dynasty,p.count,p.missing';
const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': status === 200 ? 'public, max-age=60' : 'no-store', 'X-Content-Type-Options': 'nosniff' } });
class InputError extends Error {}

function parseQuery(url, version) {
  const raw = url.searchParams.get('q') || '';
  if ([...raw].length > 128) throw new InputError('搜索词请控制在 64 字以内');
  const q = normalizeQuery(raw);
  if ([...q].length > 64) throw new InputError('搜索词请控制在 64 字以内');
  const collection = url.searchParams.get('collection') || '', rawDynasty = url.searchParams.get('dynasty') || '';
  if (collection && !/^[a-z-]{1,40}$/.test(collection)) throw new InputError('文集参数不正确');
  if ([...rawDynasty].length > 12) throw new InputError('朝代参数不正确');
  const dynasty = dynastyLabel(rawDynasty);
  const limit = Number(url.searchParams.get('limit') || 12);
  if (!Number.isInteger(limit) || limit < 1 || limit > 24) throw new InputError('每页可取 1 至 24 条');
  const key = JSON.stringify([q, collection, dynasty, limit]);
  let after = 0;
  const encoded = url.searchParams.get('cursor');
  if (encoded) {
    try {
      if (encoded.length > 1000) throw new Error();
      const cursor = JSON.parse(decodeURIComponent(atob(encoded)));
      if (cursor.v !== version || cursor.key !== key || !Number.isSafeInteger(cursor.after) || cursor.after < 1) throw new Error();
      after = cursor.after;
    } catch { throw new InputError('分页已失效，请重新查询'); }
  }
  return { q, collection, dynasty, limit, key, after };
}

async function listPoems(url, db, manifest) {
  const { q, collection, dynasty, limit, key, after } = parseQuery(url, manifest.version);
  const params = [], where = [];
  let from = 'poems p', order = 'p.n';
  if ([...q].length >= 2) {
    from = 'poem_search JOIN poems p ON p.n=poem_search.rowid';
    where.push('poem_search MATCH ?', 'poem_search.rowid>?');
    params.push('"' + searchTokens(q) + '"', after); order = 'poem_search.rowid';
  } else if (q) {
    const upper = String.fromCodePoint(q.codePointAt(0) + 1);
    from = '(SELECT n FROM poems INDEXED BY poems_title WHERE coalesce(ts,title)>=? AND coalesce(ts,title)<? AND n>? UNION SELECT n FROM poems INDEXED BY poems_author WHERE coalesce(ats,author)>=? AND coalesce(ats,author)<? AND n>?) prefix JOIN poems p ON p.n=prefix.n';
    params.push(q, upper, after, q, upper, after);
  } else if (collection) {
    from = 'members m JOIN poems p ON p.n=m.poem';
    where.push('m.collection=?', 'm.poem>?'); params.push(collection, after); order = 'm.poem';
  } else { where.push('p.n>?'); params.push(after); }
  if (collection && (q || !from.startsWith('members'))) {
    where.push('EXISTS(SELECT 1 FROM members m WHERE m.collection=? AND m.poem=p.n)'); params.push(collection);
  }
  if (dynasty) { const values = dynastyValues(dynasty); where.push('p.dynasty IN (' + values.map(() => '?').join(',') + ')'); params.push(...values); }
  const { results } = await db.prepare('SELECT ' + columns + ' FROM ' + from + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY ' + order + ' LIMIT ?').bind(...params, limit + 1).all();
  const next = results.length > limit ? btoa(encodeURIComponent(JSON.stringify({ v: manifest.version, key, after: results[limit - 1].n }))) : null;
  return json({ items: results.slice(0, limit).map(({ n, missing, ...p }) => ({ ...p, dynasty: dynastyLabel(p.dynasty), missing: !!missing })), next, version: manifest.version });
}

async function detailPoem(id, db, manifest) {
  if (!/^[\w:-]{1,80}$/.test(id)) throw new InputError('诗文标识不正确');
  let poem = await db.prepare('SELECT ' + columns + ',p.body_blob FROM poems p WHERE p.id=?').bind(id).first();
  if (!poem) poem = await db.prepare('SELECT ' + columns + ',p.body_blob FROM poems p WHERE p.n=(SELECT poem FROM aliases WHERE id=?)').bind(id).first();
  if (!poem) return json({ error: '没有找到这篇诗文' }, 404);
  const body = await new Response(new Blob([new Uint8Array(poem.body_blob)]).stream().pipeThrough(new DecompressionStream('deflate'))).json();
  if (body.v !== 1 || !Array.isArray(body.original)) throw new Error('正文格式不正确');
  const { results } = await db.prepare('SELECT f.path,f.commit_sha,f.blob_sha,o.pointer,o.source_id,o.hierarchy,o.metadata,c.name collection FROM occurrences o JOIN files f ON f.n=o.file JOIN collections c ON c.id=o.collection WHERE o.poem=? ORDER BY o.n').bind(poem.n).all();
  const sources = results.map((source) => {
    const { editions, ...metadata } = JSON.parse(source.metadata);
    const repo = source.path.startsWith('site/') ? 'https://github.com/hoshikihao/shufa' : 'https://github.com/chinese-poetry/chinese-poetry';
    return { ...source, hierarchy: JSON.parse(source.hierarchy), metadata, url: repo + '/blob/' + source.commit_sha + '/' + source.path.split('/').map(encodeURIComponent).join('/') };
  });
  const { n, body_blob, missing, ...metadata } = poem;
  const paragraphs_simp = body.simp || body.original, paragraphs_trad = body.trad || body.original;
  return json({ ...metadata, dynasty: dynastyLabel(metadata.dynasty), cat: sources[0]?.collection || '全集', missing: !!missing, paragraphs_simp, paragraphs_trad,
    c_simp: paragraphs_simp.join('\n'), c_trad: paragraphs_trad.join('\n'), sources, version: manifest.version });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), path = url.pathname;
    if (!path.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    if (request.method !== 'GET') return json({ error: '诗库只接受查询请求' }, 405);
    if (!['/api/poems', '/api/collections'].includes(path) && !/^\/api\/poems\/[^/]+$/.test(path)) return json({ error: '接口不存在' }, 404);
    if (!env.DB) return json({ error: '全集诗库尚未连接，请先浏览精选' }, 503);
    try {
      const row = await env.DB.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").first();
      if (!row) return json({ error: '全集诗库尚未导入，请先浏览精选' }, 503);
      const manifest = JSON.parse(row.value);
      if (path === '/api/poems') return await listPoems(url, env.DB, manifest);
      if (path === '/api/collections') {
        const { results: collections } = await env.DB.prepare('SELECT id,name,count FROM collections ORDER BY id').all();
        return json({ collections, dynasties: [...new Set((manifest.dynasties || []).map(dynastyLabel))], records: manifest.records, missing: manifest.missing,
          version: manifest.version, source_commit: manifest.source_commit, converter: manifest.converter });
      }
      let id;
      try { id = decodeURIComponent(path.slice('/api/poems/'.length)); }
      catch { throw new InputError('诗文标识不正确'); }
      return await detailPoem(id, env.DB, manifest);
    } catch (error) {
      return json({ error: error instanceof InputError ? error.message : '诗库暂时无法读取，请稍后重试' }, error instanceof InputError ? 400 : 503);
    }
  }
};
