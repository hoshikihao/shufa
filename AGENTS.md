# AGENTS.md

## Layout
- `site/`：前端静态资源，由 Cloudflare Workers 静态资源托管
  - 页面：`index.html`（首页）、`poems.html`（选诗）、`create.html`（生成，`?id=` 指定诗）、`writer.html`（自写诗文）、`works.html`（我的：本机与账户作品）、`privacy.html`（隐私与使用说明）、`404.html`（不存在的路径）
  - `css/` 共用样式；`js/water.js` 水面与墨虾，`js/calligraphy.js` 共用字体排版，`js/poems.js` 诗库接口，`js/works.js` 本机作品与账户归属存储，`js/auth.js` 账户交互，`js/sync.js` 私有作品同步，`js/page-*.js` 各页逻辑；`assets/` 图片；`fonts/` 思源宋体切片（`css/fonts.css` 引用）
  - 页面专属样式写在该页 `<style>` 里
- `design/`：设计稿与素材，只读参考；不往画布发布
- `tools/`：本机工具，不部署，`site/` 不引用
  - `local-worker.mjs`：仅供 `wrangler.local.jsonc` 使用的本地入口与内存假邮箱；生产入口不得引用
  - `writer.html`：自写诗文，字体由使用者从本机选取 TTF，只存在本机浏览器
  - `corpus/`：全集下载、规范化、导入与校验工具；下载数据、SQL 和数据库输出到仓库外的明确目录
- `worker/`：`index.js` 路由与诗库查询，`auth.js` 认证，`mail.js` 验证/重置邮件，`works.js` 私有作品接口；`account-schema.sql` 仅用于独立账户 D1，其他诗库结构不得写入账户库
- `tests/`：使用 Node.js 原生测试运行器验证导入、检索与接口
- 临时脚本、截图放会话 scratchpad，不进仓库

## Backlog
- 每次开发会话开始时读取根目录 `TODO.md`，结束前核对并更新本次涉及的条目和更新日期。
- 暂不开发的想法随时记入 Ideas，已确认要做的任务放入 Next，待观察的问题放入 Watch。
- 任务完成后勾选并移至 Done，附验证结果或提交号；未完成的写明当前进展和下一步。

## Implementation
- `site/` 只用 HTML、CSS、原生 JavaScript，不加前端依赖或构建步骤，不搬画布运行时
- Worker 与导入工具仅使用固定版本 `opencc-js` 和服务端 `better-auth` 及必要锁定依赖；不增加 ORM、邮件 SDK 或前端依赖，使用现有 Wrangler 和 Node.js 24
- 视觉以 `site/` 现状为准；`design/project/*.dc.html` 只作风格参考，不据此回改已有页面
- 水面与墨虾代码只在 `site/js/water.js` 保留一份
- 所有动效响应 `prefers-reduced-motion`
- `site/404.html` 里的资源和链接写根路径（以 `/` 开头）
- `site/` 的界面字体只用本站 `site/fonts/` 的思源宋体，不引用外部字体服务；字体样式表不阻塞渲染
- 选诗生成与自写诗文共用 `site/js/calligraphy.js`，默认小楷从 `site/fonts/`、九款扩展字体从 `site/fonts/extended/` 按所选字款和繁简按需载入，在访问者浏览器排版并导出 PNG
- 不部署或加载旧精选静态诗库；历史输入样本仅保留在测试夹具中
- 字体文件、打包文件不进仓库；`site/fonts/` 下的思源宋体切片、刘春霖小楷 v5.0 两份 `PersonalFree.ttf`、`site/fonts/extended/` 下九款繁简共 18 份原版 `PersonalFree.ttf` 和全字库正楷补字切片 `tw-kai-*.woff2` 除外
- 刘春霖小楷缺字时优先使用本机楷体粗体，再按需载入本站全字库正楷切片；在 `site/privacy.html` 保留补字字体来源和授权声明
- 刘春霖小楷字体保留原文件名、内容和内嵌版权信息

## Local Generation
- 不调用原作者或其他远端生成、额度接口；登录后仅将作品及再写资料同步到本站账户私有存储
- 字体加载、竖排绘制与 PNG 导出只在 `site/js/calligraphy.js` 保留一份
- 选诗生成按繁简选择诗库对应的题目、作者和正文，不截断正文
- 游客作品存在本机 IndexedDB；登录后同步到独立账户 D1 与私有 R2，不跨账户汇总
- IndexedDB 仅作向后兼容升级，保留旧 works 仓库、数字主键、Blob 与原记录字段，兼容已有作品的查看、下载和再写

## Corpus
- 全集列表分页加载，选中后才取全文；不导入或展示本站精选来源
- 旧精选标识仅映射到已核实的完整版本，无法可靠对应时明确不可用
- 默认十二篇使用统一诗库的完整版本与明确顺序，不依赖旧精选标识
- 上游数据固定到完整提交号，导入所有正文文集；保留原文、异文、选本关系、源标识及文件和 JSON 路径
- 作者资料、排名、声律和加载配置不作为诗文；空正文保留记录并标记，不补写正文
- 导入与查询使用同一繁简规范；正文检索使用预处理两字 FTS5 词项，不以通配 LIKE 全库扫描
- 全文与原段落完整保留；长文仅在访问者明确选择起止段后按选段排版
- 诗库仅公开同源 GET `/api/poems`、`/api/poems/:id`、`/api/collections`；`/api/auth/*` 处理认证，`/api/works*` 仅处理经会话验证且按账户隔离的私有作品读写
- 正文可压缩存储；导入后校验解压一致性、来源覆盖、稳定 ID、索引结果和查询计划

## Verification
- 仅静态页面检查：`python3 -m http.server 8731 --bind 127.0.0.1 --directory site`；不得据此宣称诗库、认证或同步接口验证通过
- 完整本地验证按 `README.md` 使用 `wrangler.local.jsonc`、独立临时状态目录、本地 D1/R2 与内存假邮箱；不得使用生产资源、真实邮件凭证或 `--remote`
- 认证及同步浏览器测试必须使用独立临时浏览器资料；不得在用户真实浏览器会话登录测试账户；不得读取、迁移或清理用户原有作品
- 本地入口只监听回环地址；假邮箱链接不得写入日志、截图或提交；重启后重新验证邮箱或重置流程
- 运行 `npm test`；涉及认证运行时边界时，另按 `README.md` 生成 bundle 并执行 workerd/D1 认证测试；不得把 provider 替身测试当作真实 Google OAuth 验证
- `tools/` 本地服务：仓库根目录运行 `python3 -m http.server 8732 --bind 127.0.0.1`，打开 `/tools/writer.html`
- 动效在内置浏览器里检查，不凭 headless 截图判断
- 手机排版在 iOS 模拟器（iPhone 17 Pro）检查
- 检查各页在减少动态效果时的降级

## Deploy
- `wrangler.jsonc` 托管 `./site`，`worker/index.js` 只处理 `/api/*`，其他请求由静态资源处理
- 全集本地验证使用独立本地配置，不创建线上资源、不修改生产配置
- 部署、改 Cloudflare 配置、绑定域名前先经用户确认
