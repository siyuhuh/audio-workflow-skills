# Design System — VocalFlow

> Always read this file before making any visual or UI change in `apps/desktop`, `apps/tv` (the TV app and its phone page) or `apps/site`. It is the source of truth for color, typography, spacing, motion, and the Studio/Stage surface model. When changing a design rule, add a Decisions Log entry.

VocalFlow Studio uses a **sage industrial flat** token system for Studio capture/home, and a dedicated **Room instrument** language (ink canvas + accent-tinted panels, barcode tuner, digital mono readouts) inspired by precision clock/alarm UIs. Studio keeps terracotta-led sage by default; Room panel hue follows the Settings accent. **Corners use a radius hierarchy** — soft panels and circular actions where the instrument reference asks for them; sharp only on technical meters/hairlines.

## Product Context

- **What this is:** A desktop + CLI toolkit that turns YouTube/Bilibili links or local media into karaoke and subtitle packages: synced lyrics, optional stems, mic monitoring, and SRT/VTT/LRC/JSON/ASS exports.
- **Who it's for:** Singers, creators, video editors, and language learners.
- **Core flow:** Capture → Process → Review → Enter Room → Export.
- **UI promise:** Keep the current package, progress state, and next action obvious without visual clutter.

## One System, Six Surfaces

VocalFlow is seen in six places. They share one set of roles; each surface holds the values in the form its platform needs. When a role's value changes, change it everywhere it is held.

| Surface | Where the values live | Mood |
| --- | --- | --- |
| Studio (home, Add, review, Settings) | `apps/desktop/src/renderer/styles.css` `:root` and `[data-accent]` palettes | Sage paper, or its dark olive; four palettes |
| Room lobby and Stage | same file, `--room-*` / `--ktv-*` | Always the dark ink instrument |
| Studio's phone page (QR code) | `apps/desktop/src/main/lib/remotePage.ts` | Ink instrument |
| TV app | `apps/tv/android/app/src/main/res/values/colors.xml`, stage shaders | Ink instrument |
| TV's phone page | `apps/tv/server/remote.html` | Ink instrument |
| Website | `apps/site/index.html` | Sage paper in light, Room ink in dark, logo green as the only accent |

### Colour roles

The ink instrument set is one palette in three notations. Studio's Room tokens are OKLCH and retint with the Settings accent; the TV and the two phone pages hold the fixed hex values of the same roles.

| Role | Studio Room token | TV / phone pages | Use |
| --- | --- | --- | --- |
| Canvas | `--room-ink` | `#0C100D` | The stage, the page |
| Raised | `--room-ink-elevated` | `#181D19` | Now-playing block, sheets, menus |
| Rule | `--rule` | `#E4E7DE` at 20% | 1px dividers; never a button outline in Studio |
| Text | `--room-panel` on ink | `#E4E7DE` | Primary text |
| Dim text | `--room-panel-dim` | `#8D968A` | Secondary lines, hints |
| Sage | `--room-panel` | `#A9B5A0` | Section labels, quiet marks |
| Action | `--primary` (terracotta in the sage palette) | `#E0895A` | The one main action on a view; the sung lyric by default |
| Needle | `--room-needle` | `#E5484D` | Position needles, failures, destructive actions; nothing else |

Rules that hold on every surface:

- One filled action per view. Everything else is text or a hairline key.
- Red is the needle and failure. It is never a focus mark and never decoration.
- No colour outside these roles. Lyric colours (lake blue, amber) are content, chosen by the singer, and appear only in the sung fill.

### Type

- Sans is the system stack everywhere (San Francisco / PingFang, Segoe UI / YaHei, Roboto / Noto on the TV). Mono only for clocks, counts and technical readouts.
- Small UI text in Studio uses six steps and nothing between them: `--type-micro` 10px, `--type-caption` 11px, `--type-label` 12px, `--type-body-sm` 13px, `--type-body` 14px, `--type-title` 15px. Larger text uses Tailwind's scale or a `clamp()` for display numerals and lyrics.
- Weights: 400 body, 500 and 600 controls and headings, 700 rare emphasis. No other weight. (The Stage's "poster" lyric style is content and may be heavier.)
- The phone pages: 16px body, 12–13px secondary, 22px title. The TV: sizes are fractions of the screen height, so they hold at any resolution.
- No letter-spacing on Chinese. Tracked uppercase only for short Latin labels.

### Shape, space and targets

- Radius says level: panel 28px, card 16–24px, well or row 12px, pill for circular icon keys and the nav capsule, 0 for text keys, meters and needles. The ink instrument surfaces outside Studio (TV, phone pages) are all square: rows divided by hairlines, no cards.
- Spacing is a 4px base. Rows are divided by rules, not by gaps between boxes.
- **No boxes around content (2026-12-09).** A song, a section or an empty state has no border, no filled card behind it and no shadow box. A section starts with one hairline and its label; items inside are separated by space. A border is kept only where it is the control itself: a segment strip, a swatch ring, an input's rule, a hairline key on the phone pages. Do not put a framed card inside a framed card. Done on Home; the Add page's deck and the Room lobby still have frames from before.
- Targets: 40px in Studio, 32px for compact Stage controls, 40–50px on phones. On the TV every action is reachable with the D-pad and the focused row is filled (`row_focused`), never outlined in red.

### Motion

- 140ms for presses and hovers, 220ms for panels, 360ms for scene changes; ease-out `cubic-bezier(0.23, 1, 0.32, 1)`. Press feedback is `scale(0.97)`.
- Motion follows a cause (a press, a song starting, a scroll). Nothing loops for decoration except the stage picture, which follows the music.

### Components shared by the surfaces

- **Primary key:** filled with the action colour, square, one per view. In Studio: `Button variant="primary"` (`.uiKeyPrimary`).
- **Secondary key:** text only in Studio (south-fill hover); a hairline box on the phone pages, where there is no hover.
- **Input:** no box. A quiet rule under the text that strengthens on focus. No accent ring on a field that is focused on arrival.
- **List row:** index or cover, title on one line with an ellipsis, one dim secondary line, at most one trailing control. State is said in the secondary line, in the action colour when ready and in needle red when failed.
- **Per-item actions:** behind "⋯", in a bottom sheet on phones, the tool popover in the Room, the menu on the TV. Destructive actions last, in needle red.
- **Slider:** `components/ui/Slider.tsx` (`.uiSlider`), never the browser's `input type=range` (2026-12-12, Siyu on the Room's volume panel: "slider 要自己做 加到组件库"). A 2px hairline track at 20% of the text colour, the set part in the text colour, and a short upright bar (3×14px, 20px tall while pointed at or dragged) as the handle; no pill, no round knob, no shadow. It takes its colour from the text around it (`currentColor`; `--slider-fill` changes only the set part), so the one slider serves the Room's ink and Studio's paper. A slider around a centre (the recording alignment, ±500 ms) fills from that point and shows a small tick there (`origin`). Press anywhere to jump and drag; arrows one step, Page Up/Down ten, Home/End the ends; a double press returns to its neutral value where it has one (`resetValue`). The number sits beside it in mono, outside the control. Names in a row of sliders are shown whole; the panel lines names and sliders up in columns.
- **Empty state:** one dim sentence that says what to do next.
- **Cover without a picture:** the song's first letters (`coverInitials`), never punctuation.

### Fewer controls (2026-12-09)

Siyu's rule: "尽量减少用户负担". A screen shows what most people use on most visits; the rest stays one step away, in the place it belongs.

- **A setting is one row, not a grid of buttons.** The row is the setting's name, then its choices as plain words (`.roomChoices`): the chosen word is full strength and semibold, the others dim; no box, outline, fill or segment strip around a choice (2026-12-12, Siyu on the Text Style panel: "这里ui很离谱 简单一点 不要有太多按钮outline 尽量都用文字按钮"). A colour is its own name written in that colour, dim until chosen. Names and choices line up in two columns. A switch (`.roomSwitch`) is still used where one thing goes on and off beside a slider (the microphone panel); the solid sage fill stays kept for the one primary action of a screen. Labels are one word ("Effect", "Font", "Color", "Picture"). The content of a panel keeps the panel's inner margin; nothing touches its edge.
- **A hint is a tooltip** (`title`) on its row unless the user cannot go on without reading it.
- **A song is a record in a pile** (`RecordStack`, 2026-12-09 night, replacing the round picture disc of the same evening, which Siyu found flat and cheap-looking: "质感看着比较丑"; the reference was a phone app that shows albums as a pile of sleeves). Home is the whole library as one pile seen in real perspective. A record lies flat and is three planes: the cover (`/api/cover?id=`, kept in `userData/covers`) on its top and again on its underside, and a front edge printed with the title in the cover's own colour (`lib/coverTint.ts` reads it off the picture once and remembers it; black or white text, whichever reads). The eye stays at one height of the window (38% down), so a record above it shows its underside, one below it its top, and scrolling carries every record through eye level. The far part of a cover is shaded, as under the record above it. Pointed at or focused, a record slides out of the pile towards the viewer; a press on its cover or title opens the song. The edge carries, at its right end, one dim note of what is unusual (sample, no backing, no lyrics, cannot play), which gives way to two text keys, edit and remove, while the record is pointed at. A song without a picture is a charcoal record with its first letters. It is plain CSS and no script runs per frame: the page's scroller holds `perspective`, and every element between it and a plane keeps `transform-style: preserve-3d` and must not clip, fade or filter, or the pile goes flat. No WebGL, no canvas drawing, no blur. A steep view also hides how soft video thumbnails are. The TV app's library is the same pile (`PileView`, TV 0.8.0), drawn natively: the chosen record rests a little below the eye and slides out, records not chosen stand back a shade darker, and the edge also carries the song's length; its menu can switch back to the plain list. With songs in the library, Home has no introduction band; Add and Room are in the nav capsule.
- **Or a row of picture discs** (`RecordRow`, 2026-12-10; the second look of Home, chosen under Settings → Appearance → "Library on Home"; the pile stays the default). Siyu on the first discs: "是不是应该带一点光泽统一 然后排列好看点 比如横着". One row seen in perspective, like the pile turned on its side: the disc in the middle faces you and carries the title, the one dim note and the two text keys; the others stand turned away to both sides and overlap. Scrolling sideways (a trackpad, or one wheel step for one disc) carries each disc through the middle; a press on a side disc brings it to the middle, a press on the middle one opens the song. Every disc is the same object whatever its picture: the cover printed over the whole face, fine grooves pressed into it, a dark label with one bright ring round a small spindle hole, a lit rim, and one light (two wedges and a soft gloss) that moves over the disc as it crosses the window. Pointed at, a disc comes a little forward and its picture turns; the light stays. No per-disc random tilt, no hero disc, no card. Plain CSS: each disc's turn, depth, light and words are driven by its own view timeline (`animation-timeline`), so no script runs per frame; the row and its track must not take the pointer, only the discs and the middle disc's words do. No WebGL, no canvas, no blur.
- **Drawn out of the pile** (2026-12-11; replaces the unrolled sheet of 12-10). Pointed at (or focused), a record is drawn out of the pile the way a hand pulls an LP from a crate: towards you, a little up, and tipped about 12° so its cover faces you more. The shade it had from the record above leaves its cover, a band of light crosses the cover once, and a soft shadow falls on the record below. Edit and remove are two icons on its edge, shown only then. Keep the tip small: the far half rises, and the gap to the record above is the pitch less the edge. No second, enlarged copy of the cover: the covers are video thumbnails and do not stand being blown up. A press still enters the Room.
- **Opening a record** (2026-12-11). A press on a record opens its cover to fill the window and the Room appears under it: the record becomes the stage instead of the page cutting away. The cover grows from where it lies in the pile (wide and low, as the tipped cover is seen) to the whole window in about half a second, dims towards the Room's dark, and fades once the Room is there. No motion when motion is reduced.
- **Home is the only page before the Room** (2026-12-10). There is no Add page. Home opens on one box (search, paste a link, choose a file) and under it the library. With songs the box is one row: text, file key, an options key (the sliders icon, which opens what "Adjust" opened) and the search key; the headline and the "Recommended plan" line show only while the library is empty. A search puts its results where the library is; "Back to my songs" in the results' head, Escape, or emptying the box brings the library back. Progress of a job shows between the box and the library. The nav capsule has two items, Album and Room; every "add a song" key elsewhere goes to Home and puts the cursor in the box.
- **One request list, 已点** (2026-12-12; Siyu: "这个k歌流程不舒服 … 比如点歌单什么的 要比较清楚"). Studio, its phone page and the TV all work the KTV way: you ask for a song, it waits its turn, it plays when it comes up. Every song asked for goes on 已点: a new song from Home (search result or link: the key is 点歌), a library song from the Room's list (点歌), a phone's request. A new song is prepared in turn and keeps its place; each line says where it stands in one word (可以唱 / 正在准备 42% / 等着准备 / 没做成), after the name of the phone that asked. When a song ends, the first ready request plays from its start. If the requests left are still being prepared, the stage says so (下一首还在准备, the title, the progress) and offers one key to play the library's next song meanwhile. With nothing asked for, the library plays on. Nothing that finishes in the background ever stops or moves the song being sung. In the last 20 seconds the stage names the next song. The Room's list panel is that list: 正在唱 on top, then the requests with word keys (唱, 重试, 顶, 删), then the library with a find field and 点歌 / 唱 per song. Home shows the same list under the progress line. While a song is being prepared, the box still searches; its key is Stop only while it shows that song (or nothing), otherwise Stop sits at the end of the progress line: one stop key at a time.
- **Before the first song** (2026-12-13; Siyu: "作为一个商用级的东西，前面的配置一定要做好 … 先让他登录 YouTube（保证这个东西能用），然后再是 B 站，然后再是选择哪些模型处理"). The first start, after the brand splash, opens a setup that covers the whole window (`SetupGuide.tsx`), in Studio's own palette: a head with the brand, the language and "跳过设置"; then one column with the four steps as words (YouTube, B 站, 歌词识别, 好了; each a key, the current one bright), a hairline, and one screen a step: a title, two lines at most of why, one dim note, what the step found in one line with a small square (filled in the action colour when fine, in the failure colour when not, hollow while it waits), one filled key and the rest words. The YouTube step looks at the network first and tries one video the way a song is made, before and after signing in, so it says what is true on this Mac today ("不登录，YouTube 现在不让这台 Mac 下载"), not what might be; a Mac that cannot reach YouTube is told so and searches Bilibili only. Both sign-in steps first offer the person's own browser profiles (2026-12-13; Siyu: "这个也符合用户的预期"): the profiles of their Chrome (or Edge, Brave) as a list of choices, the name they gave each, the Google account under it, "上次用的" on the one the browser used last (chosen for them), and one filled key "用这个资料". With a profile in use the step says which ("用 Google Chrome 的「Siyu」资料") and what it holds: signed in (YouTube then tries one video with it), or "「Siyu」还没登录 YouTube" with the filled key "在 Google Chrome 里登录 YouTube", which opens the site's sign-in in that profile, in the person's running browser, and the step waits ("再打开登录页", "不等了") until the browser has kept the sign-in. Where macOS will not let Studio read the browser's profiles (macOS 27, until Studio is under Full Disk Access) the step says so in one line, its filled key is "打开系统设置", and "再看一次" looks again. "换一个资料" shows the list again. The separate sign-in stays as a word key, "用单独的窗口登录", for anyone without such a browser or who would rather not: YouTube's opens Google's page in a separate window of the person's browser on a profile of Studio's, because Google refuses windows inside an app (it names the browser, has "再打开登录页" and "取消登录" while it waits, and the window closes by itself once the account is kept); Bilibili's is a window of Studio's own with the QR code. Without such a browser and without profiles, the YouTube step says so and goes on. The Bilibili step is optional and says so. Settings → YouTube 账号 and B 站账号 offer the same, as words: the state in one line, then the keys in a row of their own. The lyrics step is the Settings list of models with one marked 推荐; a download starts on a press, shows its bar and a cancel word, and goes on in the background. The last step sums up the three in rows and has 开始点歌, which puts the cursor in the search box. Nothing is forced: every step has a way past it, and the whole setup can be skipped from the head. It does not come back by itself; Settings ends with "首次设置 · 再走一遍". No cards, no illustrations, no progress bar for the steps.
- **A song's details are behind its card.** Home and Add show the library and the composer only. Lyrics editing, "Create backing", "Open original" and "Open folder" are in the review scene opened by the card's edit button; the last three are ghost keys beside the one primary key. Only a transcript (not a karaoke song) is still reviewed in place.

### Consistency check, 2026-12-08

Found and fixed:

- Primary and danger buttons had no fill: `button.uiKey` outranked `.uiKeyPrimary`, so the main action looked like every other key. They are filled again.
- 24 small font sizes between 9px and 15px, and 12 font weights. Now six sizes and four weights.
- Studio's phone page had its own palette, radii and green buttons. It now uses the ink instrument set, like the TV's page.
- The Add field showed the accent ring on arrival, which read as an error. It now strengthens its rule.
- Home and the Room lobby opened on an introduction instead of the songs; the lobby showed the song count twice; every card repeated one sentence. Songs now come first, the count appears once, and the sentence shows only when a package cannot be played.
- Covers showed the title's first two characters, often a bracket.
- Settings (2026-12-12, Siyu: "设置页面很多padding有问题的 都要修一下"): its keys had no padding (text touching the border), its key text was 16px against 14px body text, the close key read "Cancel" at heading size, the lyrics-model rows had no inner margin, the clear-cache key pushed its note into a narrow column, and its fields were light blocks on the dark panel. Cause: global element rules in `styles.css` (`button { font: inherit }`, `h2`, `input`, the dark input sweep) sit outside Tailwind's layers and beat the panel's utilities. Settings now has its own classes (`.settings*`, at the end of `styles.css`) and `SettingsSection`: blocks split by one hairline (no cards), choices with 12px side padding and 14px text, the chosen one filled with the soft accent, every other key a word lined up with the text above it, one label width for the TV and Space rows, a × to close. The same cause made notice keys too large (fixed in `NotificationToaster`). Elsewhere a Tailwind `text-*` or `p-*` on a `<button>`, `<h2>` or `<input>` may still lose to those rules. Its words (2026-12-14, Siyu: "设置里小字也很多 可以精简一些"): a block gets one short line under its heading only when the heading and the choices do not say enough (an account, the lyrics catalogue, the harmony choice); no line restates the choices, and none explains how the code works. Blocks that few people need (HuggingFace token and mirror, the separation model folder) are folded under one "高级" heading at the end, closed by default; a notice that sends someone to one of their fields opens the fold.

Known and still open:

- `styles.css` still defines unused `--skeuo-*`, `--groove-*`, `--sidebar-*` and `--chart-*` tokens from earlier directions.
- Eight `backdrop-filter` uses remain, against the no-glass rule (the hover fill and some panels).
- `playbackSummary` texts in `App.tsx` are English only.
- The TV and phone pages hold hex copies of the roles; nothing checks them against Studio's tokens.

## Tailwind Entry

The renderer stylesheet must start with Tailwind v4:

```css
@import "tailwindcss";

@custom-variant dark (&:is(.dark *));
```

The app still uses existing CSS class names, but Tailwind theme variables are available through `@theme inline`. Dark mode must support both `.dark` and the existing Electron attributes: `.appShell[data-theme="dark"]` and `.appSceneFrame[data-theme="dark"]`.

## Aesthetic Direction

- **Direction:** industrial neo-minimal. Flat color blocks, thin hairline rules, barcode/vertical-line texture for meters and empty instrument fields.
- **Mood:** cool, precise, organized — not glassy, not skeuomorphic plastic.
- **Shape hierarchy (use radius to show level):**
  - `--radius-panel` / `--radius-2xl` (~28px): hero instrument blocks (selected track panel, Room chrome frame).
  - `--radius-lg` / `--radius-xl` (~16–24px): cards, capture deck, docks.
  - `--radius-md` (~12px): wells, list rows, quiet chips — **not** text action buttons.
  - `--radius-pill`: circular icon/play actions, nav capsule, footer dial rail.
  - `0`: text action buttons (`.uiKey` / primary CTAs), barcode/tuner lines, progress needles.
- **Depth:** Color-block hierarchy (ink void vs accent panel) + 1px `--rule` dividers. Tiled **noise.png** film grain overlay — not glass blur stacks.
- **Color behavior:** Four Studio palettes via Settings (`sage` / `slate` / `ink` / `clay`). Terracotta-led sage is default for Studio. **Room lobby + Stage** keep instrument layout; `--room-panel` follows accent (never force green onto blue).
- **Interaction:** Line hover uses south-growing fill (`--hover-fill`) and optional glyph scramble on Room setlist titles.
- **Default theme:** Light mode + **Sage** palette (Studio). Room surfaces are always dark instrument.

## Core Tokens


| Token | Light (sage) | Dark (olive) | Role |
| --- | --- | --- | --- |
| `--background` | `oklch(0.72 0.028 128)` | `oklch(0.28 0.02 135)` | App canvas |
| `--foreground` | `oklch(0.28 0.018 135)` | `oklch(0.92 0.012 128)` | Primary text |
| `--card` | `oklch(0.78 0.024 128)` | `oklch(0.34 0.02 135)` | Panels |
| `--primary` | `oklch(0.70 0.125 42)` | `oklch(0.72 0.125 42)` | Terracotta action |
| `--secondary` | `oklch(0.42 0.022 135)` | same family | Dark olive blocks |
| `--muted` | softer sage | darker olive | Secondary fills |
| `--rule` | charcoal @ ~35% | light @ ~20% | 1px dividers / card edges (not button outlines) |
| `--panel-dark` | olive charcoal | deeper olive | LCD / instrument wells |
| `--barcode` | repeating 1px vertical lines | same idea | Texture / meter field |
| `--room-panel` | accent-tinted | same | Room instrument fill / readout |

Renderer aliases (`--color-surface`, `--color-accent`, `--ktv-*`) must map back to these tokens.

## Typography

- **Sans / UI:** System-first stack. Prefer San Francisco / PingFang on Apple, Segoe UI / Microsoft YaHei UI on Windows, and Roboto / the native CJK fallback elsewhere.
- **Mono:** SF Mono / Cascadia Code / JetBrains Mono only for timecodes, progress values, logs, commands, and true technical readouts.
- **Weight:** Use 400 for body, 500–600 for controls and headings, and reserve 700 for rare emphasis.
- **Hierarchy:** Natural-case UI copy by default. Small tracked uppercase is reserved for short Latin metadata labels; never add tracking to Chinese labels or body copy.

## Layout And Surfaces

- Quiet sage canvas; cards use `--radius-lg` and 1px rules.
- Capture desk: soft-rounded card; scope uses barcode texture; LCD is a flat `--panel-dark` block; circular GO/STOP keys.
- Header: opaque surface, 1px bottom rule — no frosted blur.
- **Room lobby / Stage:** ink canvas + soft `--radius-panel` accent blocks; barcode tuner + red needle; circular play/icon actions; pill-shaped dock rail with dial ticks.

## Components

- **Primary button (Studio):** solid terracotta `--primary`, **square** (`border-radius: 0`), borderless; hover south-fill.
- **Primary button (Room):** solid `--room-panel`; **square** for text keys; circular only for icon play/confirm.
- **Secondary button:** borderless transparent text; hover south-fill (`--hover-fill`).
- **Cards:** `--card` + optional `--rule`, `--radius-lg`, no elevation shadow.
- **Inputs:** quiet rule + `--radius-md`; action keys stay borderless.

## Stage Lyrics

- Active lyric fill uses `--ktv-accent` / `--room-panel` for contrast on ink video; avoid neon cyan/pink.

- Lyric colour is a separate choice from the effect: white (each effect's own fill), the Settings accent, sage, lake blue or amber. It only changes the sung fill.
- Stage picture: MV, the barcode tuner, or one of three shaders (contours, dial, flow) drawn in ink, sage and terracotta only. The barcode tuner is the TV's (`StageTuner.tsx`, drawn as `StageView.kt`: 48 bands mirrored, bass in the middle, sung part bright, red needle at the place in the song) over the song's own video picture, blurred 3px and dimmed to about a third; no letter or initial stands in for a picture, and without a picture the tuner sits on the ink. An MV fades in once it has its first picture; until then, and when it fails, the chosen stage picture stands in for it, never a black screen. Chosen in the Text Style popover; choosing a picture keeps MVs off for the following songs until MV is chosen again.

## Accessibility

- Preserve `:focus-visible`.
- Keep 40px Studio targets / 32px Stage compact controls.
- Body text must stay readable on sage and olive panels.

## Refactor Budget

1. Keep Tailwind v4 entry + `@theme inline`.
2. Prefer flat industrial recipes over glass/skeuo leftovers.
3. Keep the system-first sans stack as the UI default; mono is a technical accent, not the product voice.
4. Do not reintroduce backdrop-blur glass or plastic gradients on Studio controls.
5. Do not force every corner to 0 — use the radius hierarchy.

Converted in the current experience pass:

- Add flow: replaced the multi-instrument capture console with a single composer, a visible recommended plan, and progressive disclosure for three common choices plus expert parameters.
- Recovery: desktop Auto mode tries platform captions first, then continues with local transcription without asking the user to restart the job.
- Karaoke Stage: replaced the stacked control wall with a lyrics-first canvas, centered transport, persistent Original / Backing switch, and origin-aware popovers for mixer, text style, queue, and room settings.
- Room tools: the four dock actions share one controlled popover surface; only one tool can be open, and settings use hairline sections instead of nested cards.
- History: completed packages live in Library / Room setlist surfaces, never in a persistent processing side rail. The capture workspace only shows its inline job progress.
- Native Studio: outer cards use translucent material again; the final unpaired package option spans the full two-column row rather than leaving an empty cell.
- Room mic monitor: the existing compact status line reports low-latency mode, estimated milliseconds, and sample rate; post-recording vocal alignment stays inside the expanded take preview instead of adding another persistent Stage control.
- Recording review: an expanded take keeps playback, naming, vocal/music balance, alignment, backing choice, and export format in one compact instrument panel; destructive delete remains a separate confirmed icon action.

## Decisions Log

| Date | Decision | Rationale |
| --- | --- | --- |
| 2026-04-28 | Adopted Studio Paper + Warm Stage | Initial direction reduced neon karaoke tropes and clarified Studio vs Stage. |
| 2026-04-29 | Tried Linear Editorial Minimalism | Helped simplify the UI but felt too restrained for the desired product mood. |
| 2026-04-29 | Adopted supplied Tailwind v4 OKLCH style tokens | User preferred the provided pastel token set with Poppins, subtle shadows, soft surfaces, and more expressive color. |
| 2026-04-29 | Switched to dark-first green accent | User clarified the current accent felt pink and wanted the green from the dark dashboard reference, with a darker default background and Dark Mode by default. |
| 2026-04-30 | Added green-family accent variants | Settings now allows controlled green/teal accent switching while preserving the product's green-led brand direction. |
| 2026-05-03 | Standardized transparent thin scrollbars | Scrollbars should feel native and unobtrusive, with transparent tracks and theme-aware thumb contrast in both light and dark modes. |
| 2026-05-03 | Hid native macOS title bar for Studio chrome | The native white title bar clashed with the dark brand surface; the app should visually own the top chrome while preserving macOS traffic lights. |
| 2026-07-12 | Meevis-inspired Studio shell cleanup | Topology contour background felt noisy; Studio now uses a quiet split shell, centered pill nav, and denser card grid. |
| 2026-07-12 | Scroll region lives below fixed header | Page scroll and custom scrollbar belong to `.studioScrollRegion` under `--studio-chrome-height`. |
| 2026-07-13 | Room dock exposes backing + vocal volumes | Karaoke Room needs always-visible vertical faders next to transport. |
| 2026-07-13 | Header Room is setlist lobby, not Stage | Header must never skip the lobby and jump onto Stage. |
| 2026-07-13 | Accent cascade is primary-driven | Settings accent retints primary-driven roles together. |
| 2026-07-13 | First-launch intro splash | Cold start shows a short brand splash (localStorage-gated). |
| 2026-07-14 | Unified capture + media search input | Add desk: URL/path processes; plain text dual-searches YT+Bili, short clips first. |
| 2026-07-15 | Sage industrial flat (reference UI) | Dropped glass/skeuo clutter for sage canvas, olive panels, terracotta actions, 1px rules, barcode texture; default theme light sage. |
| 2026-07-15 | Four palettes + Codrops texture/hover | Settings exposes sage/slate/ink/clay full palettes; canvas uses Codrops `noise.png` film grain; Room setlist uses demo-4 south-fill hover + scramble. |
| 2026-07-15 | Braun hard-square corners              | All Studio/Stage radii forced to 0 (tokens + global override); no pills/soft rounds — Dieter Rams / Braun geometry. |
| 2026-07-15 | Codrops fonts + visible film texture   | UI uses JetBrains Mono / Nanum Gothic Coding; `noise.png` as fixed overlay (demo-4 style, no CRT scanlines); most keys are borderless with south-fill hover. |
| 2026-07-15 | Room = ink/sage instrument             | Room lobby + Stage follow alarm-instrument reference: ink canvas, barcode tuner + red needle; panel hue follows Settings accent (sage/slate/ink/clay). |
| 2026-07-15 | Radius hierarchy (not all-square)      | Soft panel / pill / circle radii restore instrument-reference hierarchy; sharp corners only on meters and tick marks. |
| 2026-07-15 | Default-first import + lyrics-first Stage | The main path now advances with one recommended plan; expert choices are progressively disclosed. Stage chrome keeps only track, transport, and four compact tool entry points visible so lyrics remain dominant. |
| 2026-07-15 | System-first typography | Replaced the all-mono UI voice with native system sans fallbacks for cleaner Latin/CJK rendering; mono remains limited to technical values and logs. |
| 2026-07-15 | Automatic caption fallback in desktop Auto mode | Missing platform captions are recoverable, so the normal path continues with local Whisper; strict Platform mode remains an explicit expert choice. |
| 2026-07-15 | One Room tool surface + no History rail | Mutually exclusive dock tools prevent stacked popovers; completed work belongs to the Library instead of competing with the active capture task. |
| 2026-07-15 | Texture belongs below content | A single tiled noise layer now lives on the scroll canvas; transparent Studio bands reveal it while controls and text remain clean, replacing duplicated high-z overlays. |
| 2026-07-16 | Brand mark from Foundations SVG | App icon uses rounded `Frame 3.svg` (olive tile `rx=100` + gradient monogram); in-app mark layers `Union.svg` as soft silhouette backdrop behind the main logo. |
| 2026-07-23 | Restore translucent Native Studio cards | The solid outer-card fill was masking the material treatment; the remaining unpaired toggle now spans both grid columns for a balanced layout. |
| 2026-07-31 | Compact post-recording review desk | Keep recording production inside the existing take expansion so Stage stays lyrics-first while users can remix, rename, export, and remove takes without leaving the room. |
| 2026-12-08 | Per-song Stage lyrics switch in Text Style | MVs with burned-in subtitles clashed with Stage lyrics. The Show/Hide switch lives in the existing Text Style popover, so the dock keeps its four tools; it is remembered per song, the `Aa` trigger is struck through while lyrics are off, and the bottom scrim shortens so the MV's own subtitles stay readable. |
| 2026-12-08 | Stage picture and lyric colour in Text Style | Siyu wanted to swap the MV for a music visualizer and to pick lyric colours. Both live in the existing Text Style popover so the dock keeps four tools; the shaders are shared with VocalFlow TV and stay inside the Room palette. |
| 2026-12-08 | Skip intro/break and count-in on the Stage | A long intro or break leaves singers waiting. A small pill in the Stage's bottom-right corner appears only while 12 s or more without singing lie ahead and jumps to 4 s before the next line; three dots in the lyric colour count the last 3 s in. No permanent control is added. |
| 2026-12-12 | A lyric line ends where the singing stops | An LRC line has only a start, so the line before an interlude swept on until the next line and the break offered no skip. Both clients now end a line where the song's voice (original less backing) pauses, at most 12 s after it starts; the line is shown fully sung, the TV clears it, and the skip and count-in then see every break, not only the intro. One rule in `shared/voicePauses.ts` and the song server. |
| 2026-12-12 | Stage without MV: the TV's tuner over the cover | Siyu on the Room: "这个L显示也很丑 … 不如显示mv图呢 而且可视化也可以换成跟电视那个一样". The circle with the title's first letter and the 24 bars that only followed the clock are gone; the stage shows the song's cover picture, softened, with the TV's barcode tuner played by the real sound. Before the first line the main lyric line is empty instead of "Play to start lyrics.". |
| 2026-12-08 | Key change in the Room's volume panel | Changing key is a sound setting, so it sits with the volumes as one row (♮ reset, −, value, +) and adds nothing to the dock. Text glyphs are used because the icon set has no musical signs. |
| 2026-12-08 | The phone page behind the Room's QR code shares VocalFlow TV's request-page language | Siyu asked whether the two phone pages were one style; they were not. Ink canvas, hairline rows, square keys, terracotta only on the main action, a bottom sheet for per-request actions. |
| 2026-12-08 | One system for six surfaces; type scale of six sizes and four weights; primary keys filled again | Siyu asked for a design system and a consistency check. The roles were already shared in practice but written down only for Studio; small text sizes and weights had drifted, and a specificity slip had removed the fill from every primary button. |
| 2026-12-09 | Text Style is a short list: switch, swatches, three segment strips | Siyu: the panel had too many buttons. Ten filled two-column buttons and two paragraphs of hints became one preview line, a lyrics switch, five colour swatches and one strip each for effect, font and picture; the panel no longer scrolls at normal window heights. |
| 2026-12-09 | Library covers are the video's own picture, flat | Siyu: the 3D card had no real cover to show, only letters. The picture is fetched once per song from the video page (YouTube image host, Bilibili view API) and cached; three.js is no longer used for covers. |
| 2026-12-09 | The package block left Home and Add | Siyu: nobody used it there. Its actions moved to the review scene behind each card's edit button. |
| 2026-12-09 | One search box. An artist's songs show as outlined text keys above the results; "More results" is one plain key under the list; search sources are two toggles in Settings | Siyu: ten results were too few, and she asked for a search by artist and for a choice of sources. No second search mode and no tabs: the list appears only when the text is an artist's name, and the sources are set once, away from the search. Same pattern on the three surfaces that search (Add page, Studio's phone page, TV's phone page). |
| 2026-12-09 | Home shows songs as picture discs; no boxes around content; no introduction band once there are songs | Siyu, on a screenshot of the card grid: "UI 不好看", "显得这么窄", "框框和边框太多了", "首页可以做这种创意封面专辑的感觉 类似唱片 黑胶播放那种 3D" (reference: a film studio's page of printed discs on a plain ground). The narrow picture was a fault: `.albumCover { position: relative }` outranked the utility that stretched it over the card, so it collapsed to a band. The card, its border, the badges, the hover tray and the round trash key were five frames for one song. |
| 2026-12-09 | Home is a pile of records in perspective, replacing the picture discs | Siyu, on the discs: "效果有点一般", "质感看着比较丑", the covers looked soft; she sent a phone app's pile of album sleeves ("或者这样呢"). The pile shows the whole library, not the latest six. The disc components are still in the source, unused, until she confirms. |
| 2026-12-10 | The picture discs come back as a second look of Home: one row in perspective with the same gloss on every disc; Settings switches between pile and row | Siyu previewed the old disc grid and asked for a unified gloss, a horizontal arrangement after the pile, and a switch between the two ("两个效果可以设置切换吗"). The disc grid and the large "go on with" disc are gone; `ProcessedResourceCard` and `FeaturedPackageCard` were deleted. A look is one setting with two named choices, in line with "Fewer controls". |
| 2026-12-10 | Add is part of Home: one search box above the library, results in place of the library, nav capsule down to Album and Room | Siyu, on the Add page: "add可以直接放到主页吗？感觉更简单？" One page less, and adding starts where the songs are. |
| 2026-12-10 | A record in the pile unrolls its whole cover when pointed at | Siyu, on the pile: "hover点击之后能不能看到它展开更详细的角度？" The pile shows a strip of each cover; the sheet shows the rest without leaving the pile. |
| 2026-12-11 | The unrolled sheet is replaced by drawing the record out of the pile, tipped towards you, with icons for edit and remove | Siyu on the installed build: "这个hover效果有点差 我们现在这个是3d吗". The sheet faced the eye almost flat and showed a blurry thumbnail at full width, so it read as a 2D pop-up; the motion of the record itself is what makes the pile feel 3D. |
| 2026-12-11 | A chosen record opens to fill the window on the way into the Room | Siyu: "能不能有个选择之后的动效 就是直接展开 放大那种？" |
| 2026-12-10 | A search result on the phone pages starts with the video's picture (96×54, a small play mark in its corner), and pressing the picture opens the sheet with the platform's own player, a main key to request the song and a link to the video's page. The title takes two lines. The second line starts with a hairline tag when the title names another version (现场, 翻唱, 改编, 伴奏), then the length, the channel, the site. | Siyu kept picking live versions from a list of one-line titles; a picture and a look at the video are the two things that tell them apart. The length comes first because the end of the line is cut off. |
| 2026-12-10 | The playing song's sheet on the TV's phone page has three pages on one segment strip (这首歌, 音量, 显示); a volume or setting is one line: name, a square − key, the value in sage as the TV words it, a square + key. The stage says every change in its HUD, says when the Mac begins a requested song and about how many minutes it takes, and counts that down in the corner line | Siyu: "手机遥控功能可以加多一点 比如弹窗出现一个控制音量什么的按钮 各种设置也可以控制最好", "准备大概好了也得再tv端提醒一下". One sheet and no new key on the card (Fewer controls); the TV owns the list and the wording, so the two never disagree. The time is a typical one, said as "大约", never a progress bar the Mac cannot back |
| 2026-12-11 | Settings has a block 歌词库 with two choices (找 / 不找), on by default, between the search sources and the TV block | The lookup sends the song's name to a third party, which is the one reason it gets a control at all; the text says what leaves the computer and that the lyrics are used only when they fit the recording |
| 2026-12-11 | On the TV and in the Room, the lyrics give way by themselves to an MV on screen that shows its own; the stage brings them back; a song switched by hand keeps that choice. The TV says so once in the HUD, the lyrics row says 隐藏（MV 自带） | Two sets of words at once are hard to sing from, and turning ours off by hand for each such song was the only way before; an automatic choice that the singer can still overrule song by song is less work and loses nothing |
| 2026-12-12 | The Room's Text Style panel is rows of words: a name, then the choices as text; the chosen one bright, the others dim; colours are their names in their colour; no segment strips, swatch rings or switch there | Siyu, with a screenshot of the panel: "这里ui很离谱 简单一点 不要有太多按钮outline 尽量都用文字按钮". The strips drew a hairline box around every word, and the rows had no inner margin, so labels sat on the panel's edge and the last swatch was cut off |
| 2026-12-12 | One request list (已点) runs Studio's karaoke: everything asked for (Home, the Room's library, phones) goes on it, is prepared in turn and sung in order; a finished song never interrupts the one being sung; the stage waits, with progress, for a request still being prepared, and names the next song near the end | Siyu: "process就必须等着这一首 不能排队吗 比如继续搜索下一首", then "而且电脑端process完就会直接打断唱的歌 很奇怪 而且会跳到一个时间 … 好像唱完一首就不行了 这个要重新考虑一下 … 比如点歌单什么的 要比较清楚". Before, a job ended by jumping to the new song (at the old song's position), the next song started where the last ended, and the Room's list mixed phone requests with the whole library |
| 2026-12-13 | A first-run setup in four steps (YouTube, Bilibili, lyrics model, summary), one screen each, skippable, again from Settings | Siyu: "作为一个商用级的东西，前面的配置一定要做好". Until then a new user met YouTube's bot check on their first song, had no way to know Bilibili could be signed in to, and found the lyrics model only by opening Settings. The setup checks what it can (the network, one real YouTube try, where models come from) and says it plainly instead of explaining what might go wrong |
| 2026-12-14 | Settings: one line at most under a heading, only where needed; HuggingFace and the model folder folded under 高级; the harmony choice (去掉全部人声 / 保留和声) is a Settings block and a row in the setup's lyrics step instead of a checkbox under the Add page's Advanced | Siyu could not find the harmony model ("设置里好像没有") and found Settings too wordy. The choice applies to every new song, phone requests included, so it belongs where the other song-making choices are |
| 2026-12-12 | Our own slider in the component library replaces every browser range input (the Room's volumes, the microphone panel, the recording mix and alignment, Studio's playback volume); the Room's focus ring is drawn in its own colour | Siyu, with a screenshot of the volume panel: "slider 要自己做 加到组件库". The browser's slider was a thick pill with a round knob in `accent-color`, unlike every other control, and the names beside it were cut off ("Backing v…"). The orange ring round the open dock key in the same screenshot was most likely Studio's terracotta focus ring |
