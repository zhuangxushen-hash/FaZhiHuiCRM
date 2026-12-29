# 安卓 C 端壳工程交接说明

路径：`/Users/season/AI编程/法律咨询/全链产品/android-client-shell`

## 项目定位

法智汇 C 端的 Android WebView 壳，加载 H5 客户端，不承载业务逻辑。

## 关键配置

- 入口：`app/src/main/java/com/legalservice/client/MainActivity.java`
- 加载地址：`CLIENT_URL = "https://test.example.com/client/login"`，上线前改成正式域名
- 包名：`com.legalservice.client`
- 依赖仓库：`settings.gradle` 使用阿里云镜像（国内构建）

## 已处理的能力

- WebView 基础配置、`WebViewClient` 域名放行（C 端内部跳转域名不被踢出）
- 摄像头、麦克风权限请求回调，供法大大 H5 人脸识别使用
- 文件选择与上传相关处理
- 法大大签署页在 WebView 中的返回 APP 逻辑，依赖 H5 检测 UA 中的 `app_embed` 字段

## 构建

用 Android Studio 打开本目录，或命令行 `./gradlew assembleDebug`。需要本地 Android SDK 与 JDK。

## 注意事项

- 修改加载地址后要同步确认 H5 端 `/client` 路由可用
- 摄像头权限、域名放行是法大大签约与人脸识别的前提，改动 WebView 配置时不要移除
- 正式包需要签名配置，当前交接未包含签名文件
