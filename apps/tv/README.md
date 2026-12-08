# VocalFlow TV（实验）

把客厅的 Android TV 变成 KTV 屏幕：电视放 MV、伴奏和逐字歌词，手机扫码点歌、切歌。歌曲来自同一个 Wi-Fi 下那台电脑上的 VocalFlow 曲库。产品总览见[根目录 README](../../README.md)。

_An experimental Android TV client for VocalFlow: the TV plays the MV, the backing track and the sweeping lyrics; phones scan a QR code to ask for songs and to pause, swap the track or skip. Songs are served from a computer on the same Wi-Fi._

| 电视歌单 | 手机点歌页 |
|---|---|
| ![电视歌单，右侧是点歌二维码和已点列表](screenshots/list.png) | ![手机点歌页：正在唱、已点、曲库](screenshots/remote.jpg) |

## 状态

0.3.0，原型。0.2.0 在一台雷鸟电视（Android 9，32 位，2 GB 内存）上唱过；0.3.0 的手机点歌和遥控目前只在 Android TV 模拟器上验证过。没有发布安装包，需要自己构建。

## 组成

| 目录 | 是什么 |
|---|---|
| `android/` | 电视 App。Kotlin + Media3，原生界面，只用遥控器操作。Android 7（API 24）以上。 |
| `server/vocalflow_tv_server.py` | 电脑上的歌曲服务。只用 Python 标准库，有 `ffprobe` / `ffmpeg` 时会用。 |
| `server/remote.html` | 手机点歌页，由歌曲服务在 `/` 提供。 |

电视 App 不处理歌曲。下载、人声分离和歌词都由 VocalFlow Studio 在电脑上完成，电视只播放做好的歌曲包。

## 用法

1. **电脑**：在放着 VocalFlow Studio 输出的那台电脑上启动歌曲服务。

   ```bash
   python3 apps/tv/server/vocalflow_tv_server.py
   ```

   默认读 `~/Downloads/VocalFlow Studio`，监听 8770 端口，并用 Bonjour 广播自己。换目录用 `--library`，其他参数见 `--help`。

2. **电视**：装上 App 并打开。它会自己找到电脑；找不到时按菜单键手动输入电脑的地址。

3. **手机**：扫电视上的二维码。曲库里的歌点了马上能唱；「找新歌」里搜到的歌或贴的视频链接，要等电脑做好（一首大约一两分钟），做好后自动排进已点列表。

找新歌需要电脑上开着 VocalFlow Studio，歌曲服务通过它的本机接口搜索和处理。不开 Studio 时，曲库里的歌照常能点。

## 电视遥控器

| 按键 | 歌单 | 演唱中 |
|---|---|---|
| 确认 | 开唱 | 暂停 / 继续 |
| ◀ ▶ | | 快退 / 快进 10 秒 |
| ▲ | | 原唱 / 伴奏 |
| ▼ | | 调歌词偏移（◀ ▶ 每次 50 毫秒） |
| 菜单 | 刷新歌单 / 输入地址 | |
| 返回 | 退出 | 回歌单 |

一首唱完，自动接着唱已点列表里的下一首。每首歌开头和暂停时，屏幕右上角会显示点歌二维码。

## 手机能做什么

- 点曲库里的歌，或搜新歌、贴链接。
- 看正在唱的歌和已点列表，置顶、删除、重试。
- 暂停 / 继续、原唱 / 伴奏、重唱、切歌。

## 构建电视 App

需要 JDK 17 和 Android SDK（设好 `ANDROID_HOME`，或在 `android/local.properties` 里写 `sdk.dir`）。

```bash
cd apps/tv/android
./gradlew assembleRelease
```

安装包在 `app/build/outputs/apk/release/app-release.apk`，用本机的调试密钥签名，适合自己装着用。

```bash
adb install -r app/build/outputs/apk/release/app-release.apk
```

有些电视的固件拒绝 `adb install`（TCL / 雷鸟会报 `INSTALL_FAILED_VERIFICATION_FAILURE`），要走电视自己的安装通道。

## 测试

```bash
cd apps/tv/server
python3 -m unittest test_room.py
```

## 歌曲服务的接口

都是局域网内的 HTTP，JSON。

| 接口 | 用途 |
|---|---|
| `GET /` | 手机点歌页 |
| `GET /api/health` | 电视找服务时用 |
| `GET /api/songs`、`GET /api/songs/<id>/lyrics` | 曲库和歌词 |
| `GET /media/<id>/original｜backing｜video` | 音视频，支持 Range；`video?codec=h264` 给解不了原视频的电视 |
| `GET /api/room?since=<版本>&wait=<秒>` | 点歌状态；带 `since` 时等到有变化才返回 |
| `POST /api/room/request｜remove｜top｜retry` | 手机：点歌、删除、置顶、重试 |
| `POST /api/control` | 手机：`toggle`、`role`、`restart`、`next` |
| `GET /api/search?q=&platform=` | 通过 Studio 搜新歌 |
| `GET /api/tv/poll`、`POST /api/tv/state`、`POST /api/room/played` | 电视：等队列变化和手机按键、上报正在唱什么 |

## 安全和限制

- 歌曲服务只接受局域网和本机地址，没有密码：同一个 Wi-Fi 下的人都能点歌、切歌。不要把这个端口映射到公网。
- 点新歌只接受 `http(s)` 链接，不接受电脑上的文件路径。
- 已点列表只在内存里，歌曲服务重启后会清空。
- 电视解不了的视频编码（比如没有 AV1 硬解的电视）会由电脑转一份 H.264，第一次播放要等十几秒；需要电脑上有 `ffmpeg`。
- 没有逐字时间的歌词，行内的扫过进度是按字数估算的。
- 只处理你有权使用的媒体内容。
