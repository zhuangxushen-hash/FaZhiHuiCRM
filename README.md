# 法智汇（fazhihui）· 脱敏代码快照

> 本仓库为**一次性脱敏快照**，仅用于代码结构与功能参考。
> 不是主开发仓库，不再持续同步；主仓库仍按原有流程维护。

## 脱敏说明

本快照基于 `production` 分支的单个提交导出，**不包含原仓库提交历史**，并已完成以下清洗：

- 所有真实密钥、AppSecret、AppID、超级管理员口令等硬编码凭据 → 已替换为 `REPLACE_WITH_ENV_SECRET` / `*_demo_*` 占位符
- 真实手机号、身份证示例、客户与管理员账号 → 已替换为 `13800138000` 等测试值
- 生产服务器 IP、业务域名、真实邮箱 → 已替换为 `127.0.0.1`、`*.example.com`、`contact@example.com`
- 已剔除部署脚本、调试探针、侵权证据图片、运行时数据、环境变量实文件及内部文档

## 目录结构

| 目录 | 说明 |
| --- | --- |
| `backend/` | NestJS + TypeORM 后端服务（API、案件、合同、客户、线索、企微监控、舆情等模块） |
| `frontend/` | React + Vite + TypeScript 前端（管理端 B 端与客户端 C 端） |
| `shared/` | 前后端共享类型与工具 |
| `android-client-shell/` | Android 客户端壳工程 |
| `ios-client-shell/` | iOS 客户端壳工程 |
| `mini-program-webview-shell/` | 微信小程序 WebView 壳工程 |

## 本地运行提示

配置密钥请统一使用环境变量或 `.env`（已被 `.gitignore` 忽略），不要提交真实凭据：

```bash
cd backend && cp .env.production.example .env   # 按需填写环境变量
cd backend && npm install && npm run start:dev
cd frontend && npm install && npm run dev
```

凡出现 `REPLACE_WITH_ENV_SECRET`、`13800138000`、`*.example.com`、`wx_demo_app_id` 的位置均为脱敏占位符，运行前须自行替换为合法配置。
