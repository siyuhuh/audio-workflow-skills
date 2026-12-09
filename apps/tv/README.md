# VocalFlow TV（实验）

把客厅的 Android TV 变成 KTV 屏幕：电视放 MV、伴奏和逐字歌词，手机扫码点歌、切歌，接上 USB 声卡还能给话筒加混响。歌曲来自同一个 Wi-Fi 下那台电脑上的 VocalFlow 曲库。产品总览见[根目录 README](../../README.md)。

_An experimental Android TV client for VocalFlow: the TV plays the MV, the backing track and the sweeping lyrics; phones scan a QR code to ask for songs and to pause, swap the track or skip; a USB sound card on the TV gets reverb on its microphone. Songs are served from a computer on the same Wi-Fi._

| 电视歌单 | 手机点歌页 |
|---|---|
| ![电视歌单，右侧是点歌二维码和已点列表](screenshots/list.png) | ![手机点歌页：正在唱、已点、曲库](screenshots/remote.jpg) |

| 舞台（MV 还没到，或这首歌没有 MV） | 话筒面板 |
|---|---|
| ![歌名、随音乐跳动的条码和红色指针，下方写着 MV 载入中](screenshots/stage.png) | ![话筒面板：混响开关、混响量、电视输出、声音从哪里出、测延迟](screenshots/mic.png) |

## 状态

0.8.0，原型。0.2.0 在一台雷鸟电视（Android 9，32 位，2 GB 内存）上唱过；之后的手机点歌和遥控（0.3.0）、在线 MV、舞台和话筒面板（0.4.0）、演唱菜单和手机上的顺序控制（0.5.0）、shader 舞台和歌词样式（0.6.0）、升降调和跳过前奏／间奏（0.7.0）、唱片堆曲库（0.8.0）目前只在 Android TV 模拟器上验证过。话筒混响的算法有单元测试，但还没有接真实的声卡和音箱试过，延迟和防啸叫的效果都没有实测数据。没有发布安装包，需要自己构建。

曲库（0.8.0）：歌单是一摞平放的唱片，和 Studio 首页是同一个画面。封面印在唱片的上面和底面，前沿的色带印歌名，颜色取自封面；视线固定在屏幕偏上的位置，高于视线的唱片露出底面，低于视线的露出顶面。▲ ▼ 在唱片堆里移动，选中的那张朝你滑出来，确认开唱。封面由歌曲服务从 Studio 取来并留一份，Studio 没开时已取过的封面照常显示，没取到的是一张深色唱片。菜单键里可以换回原来的列表。整摞唱片画在一个视图的画布上，只在移动时重画。

升降调：演唱菜单的「升降调」或手机上正在唱的歌的「⋯」，一格半个音，上下各 6 格，每首歌分别记住；只变音高，速度、歌词和 MV 不动（Media3 自带的 Sonic）。跳过前奏／间奏：没人唱的一段超过 12 秒时可以跳到下一句歌词前 4 秒，正好赶上倒数的三个点。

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

   电脑重启后服务不会自己回来，电视会显示找不到电脑。想让它随登录启动，在 macOS 上放一个 LaunchAgent：`~/Library/LaunchAgents/<名字>.plist`，`ProgramArguments` 为 `/usr/bin/python3` 加这个脚本的绝对路径，`RunAtLoad` 和 `KeepAlive` 设为 true，`PATH` 里带上 `ffmpeg` 所在的目录，然后 `launchctl bootstrap gui/$(id -u) <plist>`。曲库在「下载」文件夹里时，系统第一次可能会问是否允许 python3 访问该文件夹。

2. **电视**：装上 App 并打开。它会自己找到电脑；找不到时按菜单键手动输入电脑的地址。

3. **手机**：扫电视上的二维码。曲库里的歌点了马上能唱；「找新歌」里搜到的歌或贴的视频链接，要等电脑做好（一首大约一两分钟），做好后自动排进已点列表。

找新歌需要电脑上开着 VocalFlow Studio，歌曲服务通过它的本机接口搜索和处理。不开 Studio 时，曲库里的歌照常能点。

## MV 和舞台

- 歌曲包里存了视频的歌，直接放这份视频。
- 没存视频的歌（新版 Studio 不再保存 MV），电脑用 `yt-dlp` 从歌曲来源的平台找到一路 H.264 画面，边取边转给电视，不存到硬盘。电视不需要能直接访问那个平台。地址几小时后过期，到时会重新找。
- 歌不等画面：声音马上开始，MV 找到后（YouTube 的歌大约 7 到 12 秒，哔哩哔哩 1 到 2 秒）淡入并自动对齐。手机点的歌在排队时就先找好。
- 画面到来之前，以及没有 MV 的歌，屏幕是舞台：歌名、随音乐跳动的条码和标出进度的红色指针。还在等的时候，有一道光沿着条码扫过。
- 电脑上没有 `yt-dlp`（也没装 VocalFlow Studio）时，这些歌全程显示舞台。`--no-online-mv` 可以关掉在线 MV。

画面里的等高线、表盘、流光是三个片段着色器（`android/app/src/main/assets/stage/*.glsl`），由歌曲的频谱驱动，按半分辨率、每秒 30 帧画。选了其中一种之后，后面的歌也不放 MV，直到在菜单里选回 MV。Studio 的 Room 用的是同一套着色器。

## 话筒混响

给接在电视 USB 口上的声卡用，演唱时按遥控器的菜单键，在菜单里选「话筒混响」打开话筒面板。

推荐的接法：话筒接声卡，声卡的线路输出接音箱，声卡用 USB 接电视，并打开声卡上的直接监听（Direct Monitor）。人声由声卡硬件直接送到音箱，没有延迟；电视 App 从声卡读话筒，只把混响和伴奏送回声卡，混响晚到的几十毫秒听起来像房间的预延迟。

| 面板里的项 | 说明 |
|---|---|
| 话筒混响 | 开 / 关。第一次打开时系统会问是否允许使用话筒。 |
| 混响量 | 0 到 10。越大越响，尾巴也越长（约 1.2 到 2.6 秒）。 |
| 电视输出 | 「只出混响」配合声卡的直接监听；「人声和混响」用于话筒只接电视、没有别处出人声的情况，人声会带上电视的延迟。 |
| 声音从哪里出 | 伴奏和混响从哪个设备出：跟随电视、USB 声卡、电视扬声器、耳机孔。 |
| 测延迟 | 暂停歌曲，放几声「嗒」，量出声音从电视出去、经音箱和话筒再回来要多久，也就是混响比人声晚多少。 |

混响之前有低切和噪声门（没人唱时房间里的声音不进混响），之后有限幅；听到啸叫（一个不带泛音、音高不动的纯音）时会先把混响压低几秒。开着直接监听时，人声到音箱的那一路在声卡里，App 管不到：真的啸叫要靠调低音箱或话筒增益。

用的是 Android 自带的录音和播放接口的低延迟模式，没有用 Oboe：在不支持 MMAP 的设备上两者走的是同一条路，这样构建不需要 NDK。不要用蓝牙话筒或蓝牙音箱，延迟太大。

## 电视遥控器

| 按键 | 歌单 | 演唱中 |
|---|---|---|
| 确认 | 开唱 | 暂停 / 继续 |
| ◀ ▶ | | 快退 / 快进 10 秒 |
| ▲ | 上一张 | 原唱 / 伴奏 |
| ▼ | 下一张 | 调歌词偏移（◀ ▶ 每次 50 毫秒） |
| 菜单 | 刷新歌单 / 输入地址 / 换成列表或唱片堆 | 演唱菜单 |
| 返回 | 退出 | 回歌单 |

一首唱完，自动接着唱已点列表里的下一首。点歌二维码在每首歌开头和暂停时显示在屏幕右上角；演唱中每隔约 20 秒出现 8 秒，不用为了点歌暂停。

演唱菜单（菜单键）：声轨（伴奏 / 原唱）、歌词显示或隐藏（MV 自带字幕时用，每首歌分别记住）、歌词大小、歌词偏移、画面（MV / 条码 / 等高线 / 表盘 / 流光）、歌词颜色（赤陶 / 鼠尾草绿 / 湖蓝 / 琥珀 / 白）、歌词样式（描边 / 发光 / 色块）、点歌二维码（隔一会儿出现 / 一直显示 / 只在暂停时）、重唱、切歌、话筒混响。

## 手机能做什么

- 点曲库里的歌，或搜新歌、贴链接。
- 「找新歌」同时搜 YouTube 和哔哩哔哩，歌曲优先，不显示超过 10 分钟的视频（和 Studio 的搜索同一条规则）。
- 看正在唱的歌和已点列表。每首已点的歌后面有「⋯」：现在就唱、置顶、往前或往后一位、重试、删除；三首以上可以打乱顺序。
- 正在唱的歌的「⋯」里有快退、快进 10 秒和显示 / 隐藏歌词。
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
python3 -m unittest test_room.py test_online_mv.py
```

```bash
cd apps/tv/android
./gradlew testReleaseUnitTest
```

前者测点歌队列和在线 MV 的转发，后者测混响、噪声门、啸叫检测、延迟测量和频谱显示的算法。

## 歌曲服务的接口

都是局域网内的 HTTP，JSON。

| 接口 | 用途 |
|---|---|
| `GET /` | 手机点歌页 |
| `GET /api/health` | 电视找服务时用 |
| `GET /api/songs`、`GET /api/songs/<id>/lyrics` | 曲库和歌词 |
| `GET /media/<id>/original｜backing｜video` | 音视频，支持 Range；`video?codec=h264` 给解不了原视频的电视 |
| `GET /media/<id>/cover` | 这首歌视频页的封面图（向 Studio 的 `/api/cover` 取，在缓存目录留一份）；没有时 404 |
| `GET /api/songs/<id>/mv?wait=<秒>` | 这首歌的在线 MV 找到没有：`ready`（带地址）、`pending`、`none` |
| `GET /media/<id>/mv` | 在线 MV 的画面，从平台边取边转，支持 Range |
| `GET /api/room?since=<版本>&wait=<秒>` | 点歌状态；带 `since` 时等到有变化才返回 |
| `POST /api/room/request｜remove｜top｜move｜shuffle｜retry` | 手机：点歌、删除、置顶、前后移一位、打乱、重试 |
| `POST /api/control` | 手机：`toggle`、`role`、`restart`、`next`、`lyrics`、`rewind`、`forward`、`keyup`、`keydown`、`keyreset`、`intro` |
| `GET /api/search?q=&platform=` | 通过 Studio 搜新歌 |
| `GET /api/tv/poll`、`POST /api/tv/state`、`POST /api/room/played` | 电视：等队列变化和手机按键、上报正在唱什么 |

## 安全和限制

- 歌曲服务只接受局域网和本机地址，没有密码：同一个 Wi-Fi 下的人都能点歌、切歌。不要把这个端口映射到公网。
- 点新歌只接受 `http(s)` 链接，不接受电脑上的文件路径。
- 已点列表只在内存里，歌曲服务重启后会清空。
- 电视解不了的视频编码（比如没有 AV1 硬解的电视）会由电脑转一份 H.264，第一次播放要等十几秒；需要电脑上有 `ffmpeg`。
- 在线 MV 需要电脑能访问歌曲来源的平台，并且有 `yt-dlp`（在 PATH 里，或者装了 VocalFlow Studio）。画面只有 H.264、最高 1080p，声音始终来自歌曲包。
- 话筒权限只在打开话筒混响时才申请；话筒的声音只在电视上处理，不录、不存、不上传。舞台上的音乐可视化用的是播放器自己的输出，不用话筒。
- 没有逐字时间的歌词，行内的扫过进度是按字数估算的。
- 只处理你有权使用的媒体内容。
