import { normalizeQuery, searchTokens, dynastyLabel, dynastyValues } from './text.js';

const columns = 'p.n,p.id,coalesce(p.ts,p.title) t_simp,coalesce(p.ats,p.author) a_simp,coalesce(p.tt,p.title) t_trad,coalesce(p.att,p.author) a_trad,p.dynasty,p.count,p.missing';
const titleJoin = ' LEFT JOIN title_annotations a ON a.poem=p.n';
const titleColumns = columns.replace('coalesce(p.ts,p.title) t_simp', 'coalesce(a.t_simp,p.ts,p.title) t_simp').replace('coalesce(p.tt,p.title) t_trad', 'coalesce(a.t_trad,p.tt,p.title) t_trad') + ',coalesce(p.ts,p.title) original_t_simp,coalesce(p.tt,p.title) original_t_trad,a.parts title_parts';
const parseTitleParts = p => ({ ...p, ...(typeof p.title_parts === 'string' ? { title_parts: JSON.parse(p.title_parts) } : {}) });
const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': status === 200 ? 'public, max-age=60' : 'no-store', 'X-Content-Type-Options': 'nosniff' } });
class InputError extends Error {}

function parseQuery(url, version) {
  const raw = url.searchParams.get('q') || '';
  if ([...raw].length > 128) throw new InputError('搜索词请控制在 64 字以内');
  const q = normalizeQuery(raw);
  if (raw.trim() && !q) throw new InputError('请输入可搜索的文字或数字');
  if ([...q].length > 64) throw new InputError('搜索词请控制在 64 字以内');
  const scope = url.searchParams.get('scope') || 'all';
  if (!['all', 'title', 'author', 'body'].includes(scope)) throw new InputError('搜索范围不正确');
  if (scope === 'body' && [...q].length === 1) throw new InputError('正文搜索请至少输入两个字');
  const collection = url.searchParams.get('collection') || '', rawDynasty = url.searchParams.get('dynasty') || '';
  if (collection && !/^[a-z-]{1,40}$/.test(collection)) throw new InputError('文集参数不正确');
  if ([...rawDynasty].length > 12) throw new InputError('朝代参数不正确');
  const dynasty = dynastyLabel(rawDynasty);
  const limit = Number(url.searchParams.get('limit') || 12);
  if (!Number.isInteger(limit) || limit < 1 || limit > 24) throw new InputError('每页可取 1 至 24 条');
  const key = JSON.stringify([3, q, scope, collection, dynasty, limit]);
  let after = 0, rank = -1;
  const encoded = url.searchParams.get('cursor');
  if (encoded) {
    try {
      if (encoded.length > 2000) throw new Error();
      const cursor = JSON.parse(decodeURIComponent(atob(encoded)));
      if (cursor.v !== version || cursor.key !== key || !Number.isSafeInteger(cursor.after) || cursor.after < 1 ||
        !Number.isInteger(cursor.rank) || cursor.rank < 0 || cursor.rank > 5) throw new Error();
      after = cursor.after; rank = cursor.rank;
    } catch { throw new InputError('分页已失效，请重新查询'); }
  }
  return { q, scope, collection, dynasty, limit, key, after, rank };
}

// 来源和摘要只读辅助表及索引，不为列表读取或解压全文。
const sourceColumns = `,
  (SELECT count(*) FROM search_display v JOIN occurrences o ON o.poem=v.poem WHERE v.group_id=g.group_id) source_count,
  (SELECT json_group_array(DISTINCT c.name) FROM search_display v JOIN occurrences o ON o.poem=v.poem
    JOIN collections c ON c.id=o.collection WHERE v.group_id=g.group_id) source_names`;

async function listPoems(url, db, manifest) {
  const { q, scope, collection, dynasty, limit, key, after, rank } = parseQuery(url, manifest.version);
  if (manifest.search_schema !== 1) return json({ error: '搜索索引尚未更新，请稍后重试' }, 503);
  const titles = manifest.title_schema === 1, displayColumns = titles ? titleColumns : columns;
  const annotationJoin = titles ? titleJoin : '';
  const exactTitle = titles ? 'coalesce(a.title_key,d.title_key)' : 'd.title_key';
  let results, total;
  if (!q && !collection && !dynasty) {
    // 默认完整篇目排在前面，其后沿分组索引连续读取；游标覆盖同一排序空间。
    total = manifest.search_groups;
    const defaults = manifest.default_ids || [];
    const values = defaults.length ? defaults.map((_, i) => '(' + (i + 1) + ',?)').join(',') : '(0,NULL)';
    ({ results } = await db.prepare(`WITH chosen(position,id) AS (VALUES ${values}),
      promoted AS (SELECT min(c.position) position,d.group_id FROM chosen c JOIN poems p ON p.id=c.id
        JOIN search_display d ON d.poem=p.n GROUP BY d.group_id),
      tail AS (SELECT group_id,group_id+12 position FROM search_display INDEXED BY search_display_group
        WHERE group_id>? AND poem=group_id AND group_id NOT IN (SELECT group_id FROM promoted) ORDER BY group_id LIMIT ?),
      page AS (SELECT * FROM tail UNION ALL SELECT group_id,position FROM promoted WHERE position>?),
      ordered AS (SELECT * FROM page ORDER BY position LIMIT ?)
      SELECT ` + displayColumns + ',g.group_id,g.position sort_id,5 rank,d.subtitle,d.preview' + sourceColumns +
      ' FROM ordered g JOIN poems p ON p.n=g.group_id JOIN search_display d ON d.poem=p.n' + annotationJoin +
      ' ORDER BY g.position').bind(...defaults, Math.max(0,after-12),limit+1,after,limit+1).all());
  } else {
    const params = [], where = [];
    let hits, relevance = 'h.hit';
    if (q && scope === 'author') {
      hits = 'SELECT poem n,1 hit FROM search_display INDEXED BY search_display_author WHERE author_key=?'; params.push(q);
    } else if ([...q].length >= 2) {
      const fields = scope === 'all' ? ['title', 'author', 'body'] : [scope];
      hits = fields.map((field) => {
        params.push(field + ':"' + searchTokens(q) + '"');
        return 'SELECT rowid n,' + ({ title: 2, author: 3, body: 4 }[field]) + ' hit FROM poem_search WHERE poem_search MATCH ?';
      }).join(' UNION ALL ');
      if (titles && ['all', 'title'].includes(scope)) {
        hits += ' UNION ALL SELECT rowid n,2 hit FROM title_search WHERE title_search MATCH ?';
        params.push('\"' + searchTokens(q) + '\"');
      }
    } else if (q) {
      const upper = String.fromCodePoint(q.codePointAt(0) + 1);
      hits = 'SELECT n,2 hit FROM poems INDEXED BY poems_title WHERE coalesce(ts,title)>=? AND coalesce(ts,title)<?';
      params.push(q, upper);
      if (scope === 'all') {
        hits += ' UNION ALL SELECT n,3 hit FROM poems INDEXED BY poems_author WHERE coalesce(ats,author)>=? AND coalesce(ats,author)<?';
        params.push(q, upper);
      }
      if (titles) {
        hits += ' UNION ALL SELECT poem n,2 hit FROM title_annotations INDEXED BY title_annotations_title WHERE title_key>=? AND title_key<?';
        params.push(q, upper);
      }
    } else hits = 'SELECT n,5 hit FROM poems';
    if (q && scope === 'all') { relevance = 'CASE WHEN ' + exactTitle + '=? THEN 0 WHEN d.author_key=? THEN 1 ELSE h.hit END'; params.push(q, q); }
    else if (q && scope === 'title') { relevance = 'CASE WHEN ' + exactTitle + '=? THEN 0 ELSE h.hit END'; params.push(q); }
    if (collection) { where.push(q ? 'EXISTS(SELECT 1 FROM members m WHERE m.collection=? AND m.poem=p.n)' : 'm.collection=?'); params.push(collection); }
    if (dynasty) { const values = dynastyValues(dynasty); where.push('p.dynasty IN (' + values.map(() => '?').join(',') + ')'); params.push(...values); }
    const from = q ? 'hits h JOIN poems p ON p.n=h.n' : collection ? 'members m JOIN poems p ON p.n=m.poem' : 'poems p';
    const cte = 'WITH ' + (q ? 'hits AS (' + hits + '), ' : '') + 'grouped AS (SELECT d.group_id,min(p.n) n,min(' + (q ? relevance : '5') + ') rank' +
      ' FROM ' + from + ' JOIN search_display d ON d.poem=p.n' + annotationJoin +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' GROUP BY d.group_id) ';
    const [count, page] = await Promise.all([
      db.prepare(cte + 'SELECT count(*) total FROM grouped').bind(...params).first(),
      db.prepare(cte.replace(/ $/, ', page AS (SELECT * FROM grouped WHERE (rank>? OR (rank=? AND group_id>?)) ORDER BY rank,group_id LIMIT ?) ') +
        'SELECT ' + displayColumns + ',g.group_id,g.rank,d.subtitle,d.preview' + sourceColumns +
        ' FROM page g JOIN poems p ON p.n=g.n JOIN search_display d ON d.poem=p.n' + annotationJoin + ' ORDER BY g.rank,g.group_id')
        .bind(...params, rank, rank, after, limit + 1).all()
    ]);
    total = count.total; results = page.results;
  }
  const last = results[limit - 1];
  const next = results.length > limit ? btoa(encodeURIComponent(JSON.stringify({ v: manifest.version, key, after: last.sort_id ?? last.group_id, rank: last.rank }))) : null;
  return json({ total, items: results.slice(0, limit).map(({ n, group_id, sort_id, rank, missing, source_names, ...p }) =>
    ({ ...parseTitleParts(p), source_names: JSON.parse(source_names), dynasty: dynastyLabel(p.dynasty), missing: !!missing })), next, version: manifest.version });
}

async function detailPoem(id, db, manifest) {
  if (!/^[\w:-]{1,80}$/.test(id)) throw new InputError('诗文标识不正确');
  const displayColumns = manifest.title_schema === 1 ? titleColumns : columns;
  const from = ' FROM poems p' + (manifest.title_schema === 1 ? titleJoin : '');
  let poem = await db.prepare('SELECT ' + displayColumns + ',p.body_blob' + from + ' WHERE p.id=?').bind(id).first();
  if (!poem) poem = await db.prepare('SELECT ' + displayColumns + ',p.body_blob' + from + ' WHERE p.n=(SELECT poem FROM aliases WHERE id=?)').bind(id).first();
  if (!poem) return (/^p\d{4}$/.test(id) || manifest.retired_ids?.includes(id)) ? json({ error: '这个旧链接尚无可靠的完整版本，请重新搜索诗文' }, 410) : json({ error: '没有找到这篇诗文' }, 404);
  const body = await new Response(new Blob([new Uint8Array(poem.body_blob)]).stream().pipeThrough(new DecompressionStream('deflate'))).json();
  if (body.v !== 1 || !Array.isArray(body.original)) throw new Error('正文格式不正确');
  const { results } = await db.prepare('SELECT f.path,f.commit_sha,f.blob_sha,o.pointer,o.source_id,o.hierarchy,o.metadata,c.name collection,original.id poem_id FROM occurrences o JOIN poems original ON original.n=o.poem JOIN files f ON f.n=o.file JOIN collections c ON c.id=o.collection WHERE o.poem IN (SELECT poem FROM search_display WHERE group_id=(SELECT group_id FROM search_display WHERE poem=?)) ORDER BY (o.poem=?) DESC,o.n').bind(poem.n, poem.n).all();
  const sources = results.map((source) => {
    const { editions, ...metadata } = JSON.parse(source.metadata);
    const repo = source.path.startsWith('site/') ? 'https://github.com/hoshikihao/shufa' : 'https://github.com/chinese-poetry/chinese-poetry';
    return { ...source, hierarchy: JSON.parse(source.hierarchy), metadata, url: metadata.source_url || repo + '/blob/' + source.commit_sha + '/' + source.path.split('/').map(encodeURIComponent).join('/') };
  });
  const { n, body_blob, missing, ...metadata } = poem;
  const paragraphs_simp = body.simp || body.original, paragraphs_trad = body.trad || body.original;
  return json({ ...parseTitleParts(metadata), dynasty: dynastyLabel(metadata.dynasty), cat: sources[0]?.collection || '全集', missing: !!missing, paragraphs_simp, paragraphs_trad,
    c_simp: paragraphs_simp.join('\n'), c_trad: paragraphs_trad.join('\n'), sources, version: manifest.version });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), path = url.pathname;
    if (path.startsWith('/api/auth/') || path === '/api/works' || path.startsWith('/api/works/')) {
      try {
        const { createAuth, requireAccount, AccountError, handleProfile } = await import('./auth.js');
        if (path === '/api/auth/profile' || path.startsWith('/api/auth/avatar/')) return await handleProfile(request, env, ctx);
        if (path === '/api/auth/config') return Response.json({ google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), enabled: !!(env.ACCOUNT_DB && env.AUTH_URL && env.AUTH_SECRET) }, { headers: { 'Cache-Control': 'no-store' } });
        if (path.startsWith('/api/auth/')) {
          const response = await createAuth(env, ctx).handler(request);
          const headers = new Headers(response.headers); headers.set('Cache-Control', 'no-store');
          return new Response(response.body, { status: response.status, headers });
        }
        const account = await requireAccount(request, env, ctx);
        if (request.headers.get('X-Shufa-Account') !== account.userId) return Response.json({ error: '账户已切换，请刷新后重试' }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
        const { handleWorks } = await import('./works.js');
        return handleWorks(request, env, account);
      } catch (error) {
        return Response.json({ error: error.status ? error.message : '账户服务暂时不可用' }, { status: error.status || 503, headers: { 'Cache-Control': 'no-store' } });
      }
    }
    if (!path.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    if (request.method !== 'GET') return json({ error: '诗库只接受查询请求' }, 405);
    if (!['/api/poems', '/api/collections'].includes(path) && !/^\/api\/poems\/[^/]+$/.test(path)) return json({ error: '接口不存在' }, 404);
    if (!env.DB) return json({ error: '诗库尚未连接，请稍后重试' }, 503);
    try {
      const row = await env.DB.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").first();
      if (!row) return json({ error: '诗库尚未导入，请稍后重试' }, 503);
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
