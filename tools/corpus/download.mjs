import { mkdir, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { SOURCE_COMMIT } from './normalize.mjs';

// 只下载固定公开数据，不执行上游代码；目标目录必须尚不存在。
const destination = process.argv[2];
if (!destination) throw new Error('需要一个尚不存在的目标目录');
const root = resolve(destination);
await mkdir(root);
async function get(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
      if (!response.ok) throw new Error('下载失败：' + response.status);
      return response;
    } catch (error) { if (attempt === 1) throw error; }
  }
}
const tree = await (await get('https://api.github.com/repos/chinese-poetry/chinese-poetry/git/trees/' + SOURCE_COMMIT + '?recursive=1')).json();
if (tree.sha !== SOURCE_COMMIT || tree.truncated) throw new Error('上游文件清单不完整');
await writeFile(join(root, 'tree.json'), JSON.stringify(tree));
const archive = join(root, 'source.tar.gz');
await pipeline(Readable.fromWeb((await get('https://codeload.github.com/chinese-poetry/chinese-poetry/legacy.tar.gz/' + SOURCE_COMMIT)).body), createWriteStream(archive, { flags: 'wx' }));
const names = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n');
if (names.some((p) => p.startsWith('/') || p.split('/').includes('..'))) throw new Error('压缩包包含不安全路径');
const source = join(root, 'source');
await mkdir(source);
execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', source]);
console.log(JSON.stringify({ source, tree: join(root, 'tree.json'), commit: SOURCE_COMMIT }));
