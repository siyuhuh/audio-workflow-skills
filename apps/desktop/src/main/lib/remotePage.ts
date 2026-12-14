/**
 * The page a phone opens from the Room's QR code: ask for songs and watch the queue.
 * It shares its look with VocalFlow TV's request page (apps/tv/server/remote.html): ink canvas,
 * hairlines, square keys, terracotta for the one main action. Change the two together.
 * The markup holds no backticks, template placeholders or backslashes, so it can sit in this literal as it is.
 */
export const remoteRoomPage = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#0C100D">
<title>VocalFlow 点歌</title>
<style>
  /* The same ink, hairlines and square keys as VocalFlow TV's request page (apps/tv/server/remote.html). */
  :root {
    --ink: #0C100D; --ink-raised: #181D19; --rule: rgba(228, 231, 222, .2);
    --text: #E4E7DE; --dim: #8D968A; --sage: #A9B5A0; --accent: #E0895A; --needle: #E5484D;
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html { background: var(--ink); }
  body {
    margin: 0 auto; max-width: 560px; min-height: 100vh; color: var(--text); background: var(--ink);
    font: 16px/1.45 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif;
    padding: calc(14px + env(safe-area-inset-top)) 16px calc(28px + env(safe-area-inset-bottom));
  }
  header { display: flex; align-items: flex-end; gap: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--rule); }
  header b { font-size: 22px; line-height: 1.1; }
  header i { font-style: normal; font-size: 11px; font-weight: 700; letter-spacing: .12em; color: var(--accent); padding-bottom: 3px; }
  header input { margin-left: auto; width: 7.5em; text-align: right; }
  h2 { display: flex; align-items: center; min-height: 32px; margin: 18px 0 4px; font-size: 12px; font-weight: 700; color: var(--sage); }
  h2:lang(en) { letter-spacing: .12em; text-transform: uppercase; }
  input {
    font: inherit; color: var(--text); background: transparent; border: 0; border-bottom: 1px solid var(--rule);
    border-radius: 0; padding: 8px 2px; min-width: 0; outline: none;
  }
  input:focus { border-bottom-color: var(--sage); }
  input::placeholder { color: var(--dim); }
  button {
    font: inherit; font-size: 14px; color: var(--text); background: transparent; border: 1px solid var(--rule);
    border-radius: 0; min-height: 40px; padding: 0 14px; white-space: nowrap; cursor: pointer; touch-action: manipulation;
  }
  button:active { background: var(--ink-raised); }
  button.main { background: var(--accent); border-color: var(--accent); color: var(--ink); font-weight: 700; }
  button.main:active { opacity: .8; }
  button.quiet { border-color: transparent; color: var(--dim); padding: 0 6px; min-height: 32px; font-size: 13px; }
  button:disabled { opacity: .35; }
  button.more { flex: none; width: 40px; padding: 0; font-size: 20px; line-height: 1; color: var(--sage); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; align-items: center; gap: 8px; padding: 9px 0; border-bottom: 1px solid var(--rule); }
  li > div { flex: 1; min-width: 0; }
  .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sub { font-size: 12px; color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sub.ready { color: var(--accent); }
  .sub.bad { color: var(--needle); white-space: normal; }
  .index { flex: none; width: 1.6em; font-size: 12px; color: var(--dim); font-variant-numeric: tabular-nums; }
  .note { font-size: 13px; color: var(--dim); padding: 10px 0; }
  #now { background: var(--ink-raised); margin-top: 14px; padding: 14px; }
  #now .title {
    font-size: 18px; font-weight: 700; white-space: normal;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2;
  }
  form { display: flex; gap: 8px; align-items: center; margin-top: 12px; }
  form input { flex: 1; }
  #shade { position: fixed; inset: 0; background: rgba(0, 0, 0, .55); }
  #sheet {
    position: fixed; left: 0; right: 0; bottom: 0; max-width: 560px; margin: 0 auto; background: var(--ink-raised);
    border-top: 1px solid var(--rule); padding: 16px 16px calc(12px + env(safe-area-inset-bottom));
  }
  #sheet .sub { margin-bottom: 8px; }
  #sheet button { display: block; width: 100%; min-height: 50px; font-size: 16px; text-align: left; border: 0; border-top: 1px solid var(--rule); padding: 0 2px; }
  #sheet button.bad { color: var(--needle); }
  #sheet button.close { text-align: center; color: var(--dim); }
  #sheet button.main { text-align: center; border: 0; margin-top: 12px; }
  #sheet .title.full { white-space: normal; }
  #sheet .frame { position: relative; width: 100%; aspect-ratio: 16 / 9; background: #000; margin: 4px 0 0; }
  #sheet .frame iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
  #sheet a { display: flex; align-items: center; min-height: 50px; font-size: 16px; color: var(--text); text-decoration: none; border-top: 1px solid var(--rule); padding: 0 2px; }
  /* A search result: the video's picture (press it to watch the video), two lines of title, the request key. */
  #results .title { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
  button.shot {
    position: relative; flex: none; width: 96px; height: 54px; min-height: 0; padding: 0; border: 0; background: var(--ink-raised); overflow: hidden;
  }
  button.shot img { display: block; width: 100%; height: 100%; object-fit: cover; }
  button.shot::after {
    content: ""; position: absolute; right: 5px; bottom: 5px; border-style: solid; border-width: 5px 0 5px 8px;
    border-color: transparent transparent transparent var(--text); filter: drop-shadow(0 0 2px rgba(0, 0, 0, .8));
  }
  .tag { display: inline-block; border: 1px solid var(--rule); color: var(--text); padding: 0 4px; margin-right: 6px; line-height: 1.35; }
  #toast {
    position: fixed; left: 50%; bottom: calc(24px + env(safe-area-inset-bottom)); transform: translateX(-50%);
    max-width: 86vw; padding: 10px 16px; background: var(--text); color: var(--ink); font-size: 14px;
    opacity: 0; pointer-events: none; transition: opacity .2s;
  }
  #toast.on { opacity: 1; }
  #offline { margin-top: 12px; padding: 8px 12px; font-size: 13px; color: var(--ink); background: var(--sage); }
  #artist { padding: 6px 0 10px; border-bottom: 1px solid var(--rule); }
  #artistSongs { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 6px; }
  #artistSongs button { min-height: 34px; padding: 0 10px; font-size: 13px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  #artistSongs button.on { border-color: var(--sage); color: var(--sage); }
  #moreButton { display: block; width: 100%; margin-top: 10px; border-color: transparent; color: var(--sage); }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<header>
  <b>VocalFlow</b><i>STUDIO</i>
  <input id="name" maxlength="12" autocomplete="off" enterkeyhint="done">
  <button id="language" class="quiet" type="button"></button>
</header>
<div id="offline" hidden></div>

<section id="now">
  <div class="sub" id="nowLabel"></div>
  <div class="title" id="nowTitle"></div>
</section>

<h2 id="queueTitle"></h2>
<ul id="queue"></ul>
<div class="note" id="queueEmpty"></div>

<h2 id="findTitle"></h2>
<form id="searchForm">
  <input id="query" type="search" maxlength="80" autocomplete="off" enterkeyhint="search">
  <button class="main" id="searchButton"></button>
</form>
<div class="note" id="searchRule"></div>
<div id="artist" hidden>
  <div class="sub" id="artistLabel"></div>
  <div id="artistSongs"></div>
</div>
<div class="note" id="searchNote" hidden></div>
<ul id="results"></ul>
<button id="moreButton" type="button" hidden></button>

<h2 id="linkTitle"></h2>
<form id="linkForm">
  <input id="link" type="url" placeholder="https://" maxlength="500" autocomplete="off" enterkeyhint="send">
  <button id="linkButton"></button>
</form>
<div class="note" id="linkNote"></div>

<div id="shade" hidden></div>
<div id="sheet" hidden></div>
<div id="toast"></div>

<script>
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var token = new URLSearchParams(location.search).get("token") || "";
  function stored(key) { try { return localStorage.getItem(key) || ""; } catch (error) { return ""; } }
  function save(key, value) { try { localStorage.setItem(key, value); } catch (error) { /* private mode */ } }

  var copy = {
    zh: {
      name: "你的名字", guest: "访客", other: "English",
      queue: "已点", queueEmpty: "还没有人点歌。", find: "找歌", query: "歌名、歌手", search: "搜索",
      rule: "歌曲优先，现场、翻唱、改编版排在后面。点封面可以先看一眼。输入歌手的名字，会先列出这位歌手的歌。",
      versions: { live: "现场", cover: "翻唱", remix: "改编", instrumental: "伴奏" }, watch: "看一下这个视频",
      pick: "点这首", openIn: ["在", "里打开"],
      more: "更多结果", noMore: "没有更多了", artist: ["", " 的歌"], all: ["全部 ", " 首"], fewer: "收起",
      searching: "正在搜索…", empty: "没有找到，换个说法试试。", searchFailed: "搜索没成功，稍后再试。",
      add: "点歌", added: "已点", addedToast: "已加入：", alreadyToast: "已经在已点里了：", failed: "没点成功，再试一次。",
      link: "或者贴一个视频链接", linkNote: "新歌要在电脑上下载并分离人声，一首大约一两分钟。",
      offline: "和电脑的连接断了，正在重连…", nowIdle: "电脑上的 VocalFlow Studio", nowIdleTitle: "点一首，电脑会准备好伴奏",
      nowRunning: "正在准备", nowSinging: "正在唱", by: " 点的", remove: "删除", close: "关闭", position: ["第 ", " 首"],
      status: { queued: "排队中", running: "电脑正在做这首", preparing: "电脑正在做这首", ready: "可以唱了", playing: "正在唱", complete: "已完成", done: "已完成", failed: "没处理成功", canceled: "已取消" }
    },
    en: {
      name: "Your name", guest: "Guest", other: "中文",
      queue: "Requests", queueEmpty: "No requests yet.", find: "Find a song", query: "Song or artist", search: "Search",
      rule: "Songs first; live, cover and remix versions come after. Press a picture to watch first. An artist's name brings a list of that artist's songs.",
      versions: { live: "Live", cover: "Cover", remix: "Remix", instrumental: "Backing" }, watch: "Watch this video",
      pick: "Add this one", openIn: ["Open in ", ""],
      more: "More results", noMore: "No more results", artist: ["Songs by ", ""], all: ["All ", ""], fewer: "Fewer",
      searching: "Searching…", empty: "Nothing found. Try other words.", searchFailed: "The search did not work. Try again later.",
      add: "Add", added: "Added", addedToast: "Added: ", alreadyToast: "Already on the list: ", failed: "That did not work. Try again.",
      link: "Or paste a video link", linkNote: "The computer downloads a new song and separates the vocals, a minute or two each.",
      offline: "Lost the computer. Reconnecting…", nowIdle: "VocalFlow Studio on the computer", nowIdleTitle: "Ask for a song and the computer prepares it",
      nowRunning: "Preparing", nowSinging: "Now singing", by: "", remove: "Remove", close: "Close", position: ["No. ", ""],
      status: { queued: "Waiting", running: "The computer is preparing it", preparing: "The computer is preparing it", ready: "Ready to sing", playing: "Playing", complete: "Done", done: "Done", failed: "Failed", canceled: "Cancelled" }
    }
  };
  var language = stored("vocalflow-remote-language") === "en" ? "en" : "zh";
  var t = function () { return copy[language]; };
  var room = { queue: [], nowPlaying: null };
  var sheetId = null;
  var preview = null;  // the search result whose video is being watched
  var lastResults = null;
  // What the list on screen answers, so "more" asks for the same search again.
  var lastQuery = "", lastPage = 1, noMore = false, searchSeq = 0;
  // { artist, songs } when the search text is an artist's name.
  var artist = null;
  var ARTIST_SHOWN = 18, MAX_PAGE = 5;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  var toastTimer;
  function toast(text) {
    $("toast").textContent = text;
    $("toast").classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { $("toast").classList.remove("on"); }, 2200);
  }

  async function post(path, body) {
    var response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-vocalflow-room-token": token },
      body: JSON.stringify(Object.assign({ token: token }, body))
    });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }

  /** Runs a button's work once, with the button off while it runs. */
  async function press(button, work) {
    if (button.disabled) return;
    button.disabled = true;
    try { await work(); } catch (error) { toast(t().failed); } finally { button.disabled = false; }
  }

  function who() { return $("name").value.trim() || t().guest; }

  function stateOf(item) {
    var text = t().status[item.status] || item.status;
    if (item.status === "failed") return [item.error || text, "bad"];
    return [text, item.status === "ready" || item.status === "playing" ? "ready" : ""];
  }

  function show(next) {
    room = next || room;
    // The song being sung is shown above the list; one made by an older Studio ("complete") is not a request.
    var queue = requests();
    var now = room.nowPlaying;
    $("nowLabel").textContent = now ? (now.status === "playing" ? t().nowSinging : t().nowRunning) + (now.requestedBy ? "　·　" + now.requestedBy + t().by : "") : t().nowIdle;
    $("nowTitle").textContent = now ? now.title : t().nowIdleTitle;
    $("queue").replaceChildren.apply($("queue"), queue.map(function (item, index) {
      var row = el("li");
      row.append(el("span", "index", String(index + 1).padStart(2, "0")));
      var body = el("div");
      var state = stateOf(item);
      body.append(el("div", "title", item.title), el("div", "sub " + state[1], (item.requestedBy ? item.requestedBy + "　·　" : "") + state[0]));
      var more = el("button", "more", "⋯");
      more.setAttribute("aria-label", item.title);
      more.onclick = function () { sheetId = item.id; drawSheet(); };
      row.append(body, more);
      return row;
    }));
    $("queueEmpty").hidden = queue.length > 0;
    if (sheetId) drawSheet();
  }

  function closeSheet() {
    sheetId = null;
    preview = null;
    $("sheet").replaceChildren();  // also stops a video that was being watched
    $("sheet").hidden = true;
    $("shade").hidden = true;
  }

  function requests() {
    return (room.queue || []).filter(function (item) { return item.status !== "playing" && item.status !== "complete"; });
  }

  function drawSheet() {
    var list = requests();
    var index = list.findIndex(function (item) { return item.id === sheetId; });
    var item = index < 0 ? null : list[index];
    if (!item) return closeSheet();
    var remove = el("button", "bad", t().remove);
    remove.onclick = function () {
      press(remove, async function () {
        show(await post("/api/room/remove-item", { itemId: item.id }));
        closeSheet();
      });
    };
    var close = el("button", "close", t().close);
    close.onclick = closeSheet;
    $("sheet").replaceChildren(
      el("div", "title", item.title),
      el("div", "sub", t().position[0] + (index + 1) + t().position[1] + "　·　" + stateOf(item)[0]),
      remove,
      close
    );
    $("sheet").hidden = false;
    $("shade").hidden = false;
  }
  $("shade").onclick = closeSheet;

  /** The address of a result's picture as a phone can load it: Studio wraps Bilibili's in its own loopback address. */
  function pictureOf(row) {
    var address = row.thumbnailUrl || "";
    // Studio's YouTube search gives no picture; YouTube keeps one for every video at a fixed address.
    if (!address && row.platform !== "bilibili" && /^[A-Za-z0-9_-]{11}$/.test(row.videoId || "")) {
      return "https://i.ytimg.com/vi/" + row.videoId + "/mqdefault.jpg";
    }
    try {
      if (address.indexOf("/api/thumbnail?") >= 0) address = new URL(address).searchParams.get("url") || "";
      if (address.indexOf("//") === 0) address = "https:" + address;
      var host = new URL(address).hostname;
      var bilibili = host.slice(-9) === "hdslb.com";
      if (!bilibili && host.slice(-9) !== "ytimg.com") return "";
      // Bilibili sends a small copy when asked; the full picture is several hundred kilobytes.
      if (bilibili && address.indexOf("@") < 0) address += "@320w_180h_1c.jpg";
      return address.replace("http://", "https://");
    } catch (error) {
      return "";
    }
  }

  /** The platform's own player for a result, which the phone loads from the platform itself. */
  function playerOf(row) {
    var id = row.videoId || "";
    if (row.platform === "bilibili" && /^BV[0-9A-Za-z]{10}$/.test(id)) {
      return "https://player.bilibili.com/player.html?isOutside=true&bvid=" + id + "&p=1&danmaku=0&autoplay=0";
    }
    if (row.platform !== "bilibili" && /^[A-Za-z0-9_-]{11}$/.test(id)) {
      return "https://www.youtube.com/embed/" + id + "?playsinline=1&rel=0";
    }
    return "";
  }

  /** The second line of a result: the version the title names, then length, channel and site. */
  function subOf(row) {
    var sub = el("div", "sub");
    if (t().versions[row.version]) sub.append(el("span", "tag", t().versions[row.version]));
    // The length first: it is what tells a song from a concert, and the end of the line is cut off.
    sub.append([row.durationLabel, row.channel, row.platform === "bilibili" ? "哔哩哔哩" : "YouTube"].filter(Boolean).join("　·　"));
    return sub;
  }

  function openPreview(row) {
    sheetId = null;
    preview = row;
    var site = row.platform === "bilibili" ? "哔哩哔哩" : "YouTube";
    var parts = [el("div", "title full", row.title), subOf(row)];
    var address = playerOf(row);
    if (address) {
      var frame = el("div", "frame");
      var player = el("iframe");
      player.src = address;
      player.allow = "autoplay; fullscreen; encrypted-media; picture-in-picture";
      player.allowFullscreen = true;
      frame.append(player);
      parts.push(frame);
    }
    var add = el("button", "main", row.added ? t().added : t().pick);
    add.disabled = Boolean(row.added);
    add.onclick = function () {
      press(add, async function () {
        await enqueue(row.url, row.title);
        row.added = true;
        closeSheet();
        drawResults();
      });
    };
    var open = el("a", "", t().openIn[0] + site + t().openIn[1]);
    open.href = row.url;
    open.target = "_blank";
    open.rel = "noopener";
    var close = el("button", "close", t().close);
    close.onclick = closeSheet;
    parts.push(add, open, close);
    $("sheet").replaceChildren.apply($("sheet"), parts);
    $("sheet").hidden = false;
    $("shade").hidden = false;
  }

  async function enqueue(input, title) {
    var status = await post("/api/room/enqueue", { input: input, title: title, requestedBy: who() });
    show(status);
    toast((status.alreadyQueued ? t().alreadyToast : t().addedToast) + title);
  }

  function drawResults() {
    if (!lastResults) return;
    $("searchNote").hidden = lastResults.length > 0;
    $("searchNote").textContent = t().empty;
    $("results").replaceChildren.apply($("results"), lastResults.map(function (row) {
      var line = el("li");
      var shot = el("button", "shot");
      shot.setAttribute("aria-label", t().watch);
      var address = pictureOf(row);
      if (address) {
        var picture = el("img");
        picture.loading = "lazy";
        picture.referrerPolicy = "no-referrer";  // Bilibili's pictures refuse a page that names itself
        picture.alt = "";
        picture.onerror = function () { picture.remove(); };
        picture.src = address;
        shot.append(picture);
      }
      shot.onclick = function () { openPreview(row); };
      var body = el("div");
      body.append(el("div", "title", row.title), subOf(row));
      var add = el("button", "", row.added ? t().added : t().add);
      add.disabled = Boolean(row.added);
      add.onclick = function () {
        press(add, async function () {
          await enqueue(row.url, row.title);
          row.added = true;
          drawResults();
        });
      };
      line.append(shot, body, add);
      return line;
    }));
    drawMore();
  }

  function drawMore() {
    var more = $("moreButton");
    more.hidden = !lastResults || !lastResults.length;
    more.disabled = noMore;
    more.textContent = noMore ? t().noMore : t().more;
  }

  function drawArtist() {
    $("artist").hidden = !artist;
    if (!artist) return;
    $("artistLabel").textContent = t().artist[0] + artist.artist + t().artist[1];
    var keys = (artist.open ? artist.songs : artist.songs.slice(0, ARTIST_SHOWN)).map(function (song) {
      var wanted = artist.artist + " " + song;
      var key = el("button", lastQuery === wanted ? "on" : "", song);
      key.type = "button";
      key.onclick = function () {
        $("query").value = wanted;
        runSearch(wanted, true);
      };
      return key;
    });
    if (artist.songs.length > ARTIST_SHOWN) {
      var all = el("button", "quiet", artist.open ? t().fewer : t().all[0] + artist.songs.length + t().all[1]);
      all.type = "button";
      all.onclick = function () { artist.open = !artist.open; drawArtist(); };
      keys.push(all);
    }
    $("artistSongs").replaceChildren.apply($("artistSongs"), keys);
  }

  /** The video search. With an artist's name the artist's songs come up as well; the videos do not wait for them. */
  function runSearch(query, keepArtist) {
    var seq = ++searchSeq;
    lastResults = null;
    lastQuery = query;
    lastPage = 1;
    noMore = false;
    $("results").replaceChildren();
    drawMore();
    $("searchNote").hidden = false;
    $("searchNote").textContent = t().searching;
    if (!keepArtist) {
      artist = null;
      post("/api/artist-songs", { query: query }).then(function (found) {
        if (seq === searchSeq) { artist = found; drawArtist(); }
      }).catch(function () { /* the list is an extra */ });
    }
    drawArtist();
    post("/api/media-search", { query: query }).then(function (rows) {
      if (seq !== searchSeq) return;
      lastResults = rows;
      drawResults();
    }).catch(function () {
      if (seq === searchSeq) $("searchNote").textContent = t().searchFailed;
    });
  }

  $("searchForm").onsubmit = function (event) {
    event.preventDefault();
    var query = $("query").value.trim();
    if (query) runSearch(query, false);
  };

  $("moreButton").onclick = function () {
    var seq = searchSeq;
    press($("moreButton"), async function () {
      var rows = await post("/api/media-search", { query: lastQuery, page: lastPage + 1 });
      if (seq !== searchSeq) return;
      var have = {};
      lastResults.forEach(function (row) { have[row.url] = true; });
      var fresh = rows.filter(function (row) { return !have[row.url]; });
      lastPage += 1;
      // A page with nothing new is the end of what the sites have for this search.
      noMore = !fresh.length || lastPage >= MAX_PAGE;
      lastResults = lastResults.concat(fresh);
      drawResults();
    }).then(drawMore);
  };

  $("linkForm").onsubmit = function (event) {
    event.preventDefault();
    var value = $("link").value.trim();
    if (!value) return;
    press($("linkButton"), async function () {
      await enqueue(value, value);
      $("link").value = "";
    });
  };

  function applyLanguage() {
    var text = t();
    document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
    document.title = language === "zh" ? "VocalFlow 点歌" : "VocalFlow Requests";
    $("language").textContent = text.other;
    $("name").placeholder = text.name;
    $("queueTitle").textContent = text.queue;
    $("queueEmpty").textContent = text.queueEmpty;
    $("findTitle").textContent = text.find;
    $("query").placeholder = text.query;
    $("searchButton").textContent = text.search;
    $("searchRule").textContent = text.rule;
    $("linkTitle").textContent = text.link;
    $("linkButton").textContent = text.add;
    $("linkNote").textContent = text.linkNote;
    $("offline").textContent = text.offline;
    show();
    drawResults();
    drawArtist();
    drawMore();
  }
  $("language").onclick = function () {
    language = language === "zh" ? "en" : "zh";
    save("vocalflow-remote-language", language);
    applyLanguage();
  };
  $("name").value = stored("vocalflow-remote-name");
  $("name").onchange = function () { save("vocalflow-remote-name", $("name").value.trim()); };

  applyLanguage();
  var events = new EventSource("/api/room/events?token=" + encodeURIComponent(token));
  events.onopen = function () { $("offline").hidden = true; };
  events.addEventListener("room", function (event) { show(JSON.parse(event.data)); });
  events.onerror = function () { $("offline").hidden = false; };
  fetch("/api/room/status?token=" + encodeURIComponent(token))
    .then(function (response) { if (!response.ok) throw new Error("room"); return response.json(); })
    .then(show)
    .catch(function () { $("offline").hidden = false; });
})();
</script>
</body>
</html>
`;
