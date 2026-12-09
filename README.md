# Xingshu Study

星树书房提供诗库检索、浏览器内小楷排版和可选的私有账户同步。

在线使用：[星树书房](https://shufa.hoshikihao.com/) · [隐私与使用说明](https://shufa.hoshikihao.com/privacy.html)

## Features

- 按题目、作者、正文、文集和朝代检索诗文，查看繁简正文及来源；长文保留全文，由使用者选择起止段落后排版。
- 选诗和自写诗文共用本站刘春霖小楷字体，在浏览器内排版、导出 PNG，不调用远端生成或额度接口。
- 游客作品保存在本机 IndexedDB；清理浏览器数据前请下载备份。
- 支持邮箱密码注册、邮箱验证、密码重置和独立的 Google 登录入口。
- 登录后自动将当前浏览器的游客作品归入当前账户，私有同步 PNG 和再写资料。删除会传播到云端及其他设备；退出账户后本机可能仍保留该账户缓存。

## Structure

- `site/`：HTML、CSS、原生 JavaScript 与本站字体，无前端构建步骤。
- `worker/`：同源诗库 API、Better Auth 认证、账户私有作品 API；诗库 D1 与账户 D1 分离，图片放私有 R2。
- `tools/`：本机排版工具、诗库下载/导入工具和本地验证入口，不部署。
- `tests/`：Node.js 原生测试；`docs/`、`design/` 是只读历史资料。
- `AGENTS.md`：仓库工作规则。

## Prerequisites

使用 Node.js 24 和已有的 Wrangler 4；本次验证版本为 Node.js 24.18.0、Wrangler 4.147.0。服务端依赖由 `package-lock.json` 锁定：Better Auth 1.7.30、opencc-js 1.4.2。

```sh
node --version
wrangler --version
npm ci --ignore-scripts --no-audit --no-fund
```

最后一条仅恢复锁定依赖，不添加依赖或运行安装脚本；新增依赖、安装全局工具须先确认。下文复用全局 Wrangler 自带的 Miniflare，不另装测试框架。

## Static Preview

```sh
python3 -m http.server 8731 --bind 127.0.0.1 --directory site
```

打开 `http://127.0.0.1:8731/`。此方式只用于页面样式、动效及本机自写排版检查，不提供诗库、认证或同步 API，不能据此判定完整功能通过。

本机选字体工具另用 `python3 -m http.server 8732 --bind 127.0.0.1`，访问 `/tools/writer.html`。手机布局用 iOS 模拟器中的 Safari 检查，并检查系统“减少动态效果”。

## Isolated Local Validation

所有命令在仓库根目录执行。只使用 `wrangler.local.jsonc`、`--local` 和新建临时状态目录，不需要 Cloudflare 登录，不连接生产资源，不实际发信。不要使用 `--remote`，不要把本地配置用于部署。

认证/同步浏览器测试必须使用独立临时浏览器资料；不要在真实用户浏览器会话登录测试账户，以免自动归入已有游客作品。测试使用 `example.test` 邮箱即可。本地 Google 入口关闭；这里不验证真实 Google OAuth。

### Prepare Local Data

在同一终端保留以下变量；新一轮验证使用新的临时目录。日志也放临时目录，避免写入全局 Wrangler 目录。

```sh
export SHUFA_LOCAL_DIR="$(mktemp -d "${TMPDIR:-/tmp}/shufa-local.XXXXXX")"
export WRANGLER_LOG_PATH="$SHUFA_LOCAL_DIR/wrangler.log"
export WRANGLER_SEND_METRICS=false
export CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false

wrangler d1 execute ACCOUNT_DB --config wrangler.local.jsonc --local \
  --persist-to "$SHUFA_LOCAL_DIR/state" --file worker/account-schema.sql
```

此操作仅在新建的本地账户库执行现有 schema，不修改 schema 或生产数据库。诗库绑定 `DB`、账户绑定 `ACCOUNT_DB` 和图片绑定 `WORK_IMAGES` 均为独立本地模拟资源。

无需下载全集即可创建一首测试诗，覆盖列表、搜索、详情和选诗生成：

```sh
node --input-type=module <<'JS'
import { join } from 'node:path';
import { normalizeFile } from './tools/corpus/normalize.mjs';
import { buildCorpus } from './tools/corpus/database.mjs';
const records = normalizeFile('全唐诗/poet.tang.0.json', [{
  id: 'local-jingyesi', title: '静夜思', author: '李白',
  paragraphs: ['床前明月光，疑是地上霜。', '举头望明月，低头思故乡。']
}]);
const { db } = buildCorpus(join(process.env.SHUFA_LOCAL_DIR, 'sample.sqlite'), records);
db.close();
JS
node tools/corpus/load-local.mjs "$SHUFA_LOCAL_DIR/sample.sqlite" "$SHUFA_LOCAL_DIR/state"
```

样本库只验证流程，不代表全集覆盖。需要全集时，在新的临时目录中改用以下步骤，然后将生成库交给同一个 `load-local.mjs`；目标状态目录的诗库必须为空。下载只读取固定公开上游数据，不使用生产数据库。

```sh
node tools/corpus/download.mjs "$SHUFA_LOCAL_DIR/upstream"
node tools/corpus/import.mjs \
  --source "$SHUFA_LOCAL_DIR/upstream/source" \
  --tree "$SHUFA_LOCAL_DIR/upstream/tree.json" \
  --output "$SHUFA_LOCAL_DIR/corpus.sqlite"
node tools/corpus/load-local.mjs "$SHUFA_LOCAL_DIR/corpus.sqlite" "$SHUFA_LOCAL_DIR/state"
```

上游提交号固定在 `tools/corpus/normalize.mjs` 的 `SOURCE_COMMIT`；导入器核对文件哈希，生成独立数据库及 `.report.json`，保留来源、异文和原段落。完整导入可能耗时且占用较多磁盘空间。

### Run Local Worker

```sh
wrangler dev --config wrangler.local.jsonc --local \
  --persist-to "$SHUFA_LOCAL_DIR/state" --ip 127.0.0.1 --port 8787 --log-level warn
```

在独立浏览器资料中打开 `http://127.0.0.1:8787/`。本地入口 `tools/local-worker.mjs` 复用生产路由，自动生成内存认证 secret，覆盖真实邮件与 Google 凭证，仅接受回环地址及同源请求。无需创建 `.env` 或 `.dev.vars`。已有这类文件也不要放生产凭证；忽略规则不能替代凭证隔离。

注册或请求重置密码后，在同一独立浏览器打开 `http://127.0.0.1:8787/__local/mail`，读取内存假邮件的 `url` 并访问它。邮件不实际发出、不持久化；链接包含一次性令牌，不要写入日志、截图或提交。`--log-level warn` 避免正常请求日志记录验证 URL。重启或热重载会丢失内存邮件并更换 secret，需重新登录和重新发起验证/重置。

手动核对：诗库搜索及详情、选诗/自写 PNG、未验证邮箱登录被拒、验证后登录、密码重置、账户作品保存/刷新/下载。跨浏览器资料的同步检查使用另一个独立临时资料；仅使用新建测试作品。所有测试状态保留在临时目录，停止服务用 Ctrl-C。

## Tests

```sh
npm test
```

默认测试使用 Node SQLite、内存邮件发送器及图片存储替身，覆盖诗库、认证、作品接口及同步状态。provider 测试替代第三方身份验证边界，不等于真实 Google 登录测试。

### Workerd Authentication

`tests/auth.test.mjs` 支持真实本地 workerd/D1。先生成生产入口的 bundle，再调用已有 Wrangler 自带 Miniflare；不需要保留临时脚本或另装依赖。下面的 `deploy --dry-run` 只生成本地产物，不上传或发布。

```sh
wrangler deploy worker/index.js --config wrangler.local.jsonc --dry-run \
  --outdir "$SHUFA_LOCAL_DIR/auth"
export SHUFA_AUTH_BUNDLE="$SHUFA_LOCAL_DIR/auth/index.js"
export SHUFA_MINIFLARE_MODULE="$(npm root -g)/wrangler/node_modules/miniflare/dist/src/index.js"
node --test tests/auth.test.mjs
unset SHUFA_AUTH_BUNDLE SHUFA_MINIFLARE_MODULE
```

每个测试新建内存 D1，邮件由 service binding 截获；无需浏览器、生产凭证或远端资源。此模式检查邮箱验证、密码重置并发消费/会话撤销、数据库限流及 origin 边界；provider 替身测试按现有设计跳过，应同时运行默认测试。测试等待后台邮件发送完成后再断言。

## Deployment

生产入口为 `worker/index.js`，配置为 `wrangler.jsonc`：静态资源 `site/`、诗库 `DB`、独立账户 `ACCOUNT_DB` 和私有 R2 `WORK_IMAGES`。`AUTH_URL`、`MAIL_FROM` 使用配置值；`AUTH_SECRET`、`RESEND_API_KEY` 及 Google 的 `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` 通过受控配置提供，不写入仓库或日志。

发布前运行上述测试及本地完整验证；已有生产配置可先执行 `wrangler deploy --config wrangler.jsonc --dry-run` 检查打包。部署、修改 Cloudflare 配置/域名、设置凭证或执行数据库 schema/迁移均须先说明影响并取得确认；获得部署授权后才执行 `wrangler deploy --config wrangler.jsonc`。本地配置不用于预览部署或生产部署。

## Sources and Rights

- 本项目源自 [dvbs2000/liuchunlin-shufa](https://github.com/dvbs2000/liuchunlin-shufa)，原网站为 [刘春霖 AI 小楷书房](https://dvbs2000.github.io/liuchunlin-shufa/)。`docs/` 保留历史实现，仅作参考；当前站点功能以上述说明与 `site/`、`worker/` 为准。
- 刘春霖 AI 小楷繁简 `PersonalFree.ttf` 的内嵌版权归“刘春霖AI小楷书房版权人（冷静）”；个人非商用免费，商业使用需向权利人取得授权。商业授权联系 `sdicfund@hotmail.com`。字体禁止修改、反编译、移除版权信息、改名或重打包；完整条件以原字体内嵌声明为准。此邮箱用于字体授权，不是本站自写文字的使用门槛。
- 界面思源宋体切片遵循 [SIL Open Font License 1.1](site/fonts/OFL.txt)。
- 主要诗库数据来自 [chinese-poetry/chinese-poetry](https://github.com/chinese-poetry/chinese-poetry)，固定来源版本，详情 API 提供原始文件与路径链接；使用时保留并核对相应来源条件。
- 仓库未提供适用于全部代码、图片、诗库和字体的统一许可证；不要将字体的个人免费条件或思源宋体许可证扩展到其他材料。

本地模拟资源和持久化目录的行为参见 [Cloudflare local data 文档](https://developers.cloudflare.com/workers/local-development/local-data/)；`getPlatformProxy` 的状态路径约定参见 [Wrangler API 文档](https://developers.cloudflare.com/workers/wrangler/api/)。
