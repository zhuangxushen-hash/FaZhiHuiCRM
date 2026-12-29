# iOS C 端壳工程交接说明

路径：`/Users/season/AI编程/法律咨询/全链产品/ios-client-shell`

## 项目定位

法智汇 C 端的 iOS WKWebView 壳，加载 H5 客户端。

## 关键配置

- `Sources/LegalClient/AppConfig.swift`：`clientURL = "https://test.example.com/client/login"`，上线前改成正式域名
- `Info.plist`：应用信息与权限声明，摄像头/相册权限用于法大大 H5 人脸识别与材料上传
- `Package.swift`：Swift Package 结构
- `Assets.xcassets`：图标与资源

## 构建

用 Xcode 打开工程或通过 Swift Package 构建。真机调试需要开发者证书与描述文件，当前仓库未包含签名材料。

## 注意事项

- WKWebView 需允许 H5 调用摄像头，否则法大大互动视频签无法完成
- 与安卓壳保持同一加载地址与 UA 约定（`app_embed`）
- 修改域名时同步检查 H5 端 `/client` 路由与 HTTPS 证书
