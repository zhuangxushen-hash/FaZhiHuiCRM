# 法智汇前端交接说明

路径：`/Users/season/AI编程/法律咨询/全链产品/frontend`

## 项目定位

法智汇管理端与 C 端统一前端，React 18 + TypeScript + Vite + Ant Design 5。管理端覆盖线索、客户、案件、合同、财务、审批、印章、人事、舆情等；C 端为 `/client` 系列页面。

## 启动

- 开发：`npm run dev`（端口 5173）
- 构建：`npm run build`（先 tsc -b 再 vite build）
- 测试环境模式：`npm run dev:test`
- 生产模式：`npm run dev:prod`

## 目录要点

- `src/pages/`：业务页面，数量较多，按模块命名
- `src/pages/sentiment/`：舆情中心
  - `SentimentCenter.tsx`：页签容器（总览、任务、账号、内容、线索、运行、报告、规则等）
  - `ContentTab.tsx`：内容库、小红书链接导入、生成举报书、投诉文书弹窗
  - `AccountTab.tsx`：采集账号、小红书扫码登录、二维码刷新
  - `TaskTab.tsx`：任务配置，平台含抖音、小红书
- `src/api/sentiment.ts`：舆情接口封装（任务、账号、内容、举报书、报告、邮件）
- `src/App.tsx`：路由集中定义
- `src/config/`、`src/constants/`、`src/types/`、`src/utils/`

## 关键路由

- `/compliance/public-opinion`：舆情中心
- `/client/login`、`/client`、`/client/cases`、`/client/cases/:id`、`/client/complaints`：C 端
- `/login`：管理端登录
- 登录后按角色跳转：client 角色进 `/client`，其他角色进 `/`

## 约定

- C 端客户接口使用 POST
- 案件列表按时间倒序
- 管理端用户列表与详情返回真实手机号，编辑时用真实手机号回填，避免被脱敏串覆盖
- 表单弹窗必须绑定同一 form 实例（`form={form}`），否则回填不生效
- 案件“合同发起”按钮在详情页对所有案件可见，模板加载受机构权限限制

## 当前状态

- 小红书导入、举报书生成、投诉文书列表已接入，验证通过
- 舆情相关接口与后端 `src/sentiment` 对应
- 未提交 git

## 注意

- 后端 watch 重载期间前端请求可能短暂失败，重试即可
- 生成举报书后如页面仍显示旧文书，刷新列表即可
