# 法智汇后端交接说明

路径：`/Users/season/AI编程/法律咨询/全链产品/backend`

## 项目定位

法智汇全链路 SaaS 后端，NestJS + TypeORM + SQLite。业务覆盖线索、客户、案件、合同、财务、审批、印章、法大大签约、短信、会话存档、舆情监测等。本次交接重点是舆情模块（`src/sentiment/`）。

## 启动

- Node 必须用 22.x（better-sqlite3 原生模块），本机路径 `/Users/season/.workbuddy/binaries/node/versions/22.22.2/bin/node`
- 开发：`npm run start:dev`（端口 3000，watch 模式）
- 生产：`npm run start:prod`（端口 3001）
- 数据库：`fazhihui.sqlite`，开发环境 `synchronize` 自动建表
- 改代码后 watch 重编译有 10 到 15 秒延迟，测试前先等编译完成

## 目录要点

- `src/sentiment/` 舆情模块
  - `crawler-provider/`：`douyin.provider.ts`、`xhs.provider.ts`、`browser-manager.ts`（Playwright 启动、stealth、CDP）
  - `account-proxy/`：采集账号、扫码登录、Cookie 导入、代理资源池
  - `content/`：内容库、单链接导入 `POST sentiment/contents/import-link`
  - `complaint/`：举报书模板、Word 生成、证据抓取
  - `report/`：舆情报告与邮件外发
  - `crawler-scheduler/`：任务调度、运行中心
  - `ai-screening/`：AI 初筛与线索生成
  - `entities/`：任务、账号、内容、线索、运行、报告、文书
- `src/` 其他业务模块：线索、客户、案件、合同、财务、审批、印章、法大大、短信、会话存档等
- `storage/`：运行时文件
  - `evidence/<contentId>/`：work.png、profile.png、comment.png、cover.jpg、keyN.jpg
  - `complaints/<orgId>/`：举报书 docx
  - `evidence-assets/law-firm-license.jpg`：执业许可证素材

## 舆情模块已实现

- 抖音、小红书关键词采集；账号池；定时任务；运行日志
- 小红书单链接导入、作者主页、评论区数据
- AI 初筛、线索管理、内容库、总览统计
- 举报书：五平台模板（抖音、快手、小红书、微博、公众号），三种类型（诽谤诋毁、不实榜单、咨询质疑）
- 具体侵权定位：内容 `extras.infringement` 写入 `{ location, excerpt, analysis }`，文书渲染「具体侵权内容定位」段落
- 证据截图编排与本地复用：已有截图时不再启动浏览器
- 移除文书中的 `AILabel`（“含 AI 生成”）文本框：`complaint-document.service.ts` 的 `stripAiLabel` 用 jszip 重写 document.xml

## 配置键（值见 .env，勿写入代码或文档）

`SENTIMENT_SECRET_KEY`、`SENTIMENT_HEADLESS`、`SENTIMENT_BROWSER_CHANNEL`、`SENTIMENT_CDP_URL`、`COMPLAINT_*`、`DEEPSEEK_*`、`FADADA_*`、`CHUANGLAN_*`

## 当前问题

1. 小红书自动采集缺稳定登录态：Playwright 独立 profile 扫码易失效；已支持 CDP 连接本机 Chrome（`SENTIMENT_CDP_URL=http://127.0.0.1:9222`）。
2. 抖音 headless 下部分图文/视频主舞台黑屏，已有 cover.jpg 兜底。
3. 评论正文、笔记原图尚未落库。
4. AI 补写可能因历史 AI 配置密文与当前密钥不匹配而降级为模板表述。
5. 代码尚未提交 git，`storage/` 未跟踪。

## 验证

- 生成举报书：`POST /api/sentiment/complaints/generate`，入参 `{ content_id, confirm_related }`
- 下载：`GET /api/sentiment/complaints/:id/download`
- 检查文书干净：`unzip -p 文件.docx word/document.xml | grep AILabel` 应无输出；`textutil -convert txt -stdout 文件.docx | grep "含 AI"` 应为 0
