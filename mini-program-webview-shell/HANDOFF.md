# 小程序 WebView 容器交接说明

路径：`/Users/season/AI编程/法律咨询/全链产品/mini-program-webview-shell`

## 项目定位

微信小程序容器，用 `web-view` 承载法智汇 C 端 H5，让客户在小程序内完成登录、案件查看、投诉等操作。

## 关键配置

- `app.js`：
  - `h5BaseUrl: 'https://fazhihui.example.com/client'`
  - `apiBaseUrl: 'https://fazhihui.example.com'`
- `pages/webview/webview.js`：拼接 H5 地址并加载，支持从全局配置覆盖 base
- `pages/phone/phone.js`：手机号相关页面，读取 `apiBaseUrl`
- `app.json`：页面注册

## 运行

微信开发者工具导入本目录。正式环境域名需在微信公众平台配置业务域名（web-view 允许访问的域名）。

## 注意事项

- web-view 只能加载已配置的业务域名，换域名要同步改后台配置
- H5 端登录态与小程序登录态独立，涉及免登时要确认现有接口
- 与 `mini-program`（直播小程序）是两个不同小程序，不要混用 appid
