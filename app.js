(function () {
  "use strict";

  const STORAGE_MASTERED = "cogbooks_mastered_v1";
  const STORAGE_NOTES = "cogbooks_notes_v1";
  const STORAGE_FONT = "cogbooks_font_lg_v1";
  const STORAGE_TTS_VOICE = "cogbooks_tts_voice_v1";
  const STORAGE_TTS_RATE = "cogbooks_tts_rate_v1";
  const STORAGE_AUDIO_POS = "cogbooks_audio_pos_v1";

  let currentView = "shelf";
  let currentCategory = "全部";
  let currentEngine = "all";
  let activeBookId = null;
  let activeLocalId = null;
  let liveLocalData = window.LOCAL_BOOKS || { status: {}, books: [] };
  let audioManifest = window.AUDIO_MANIFEST || { ready_count: 0, total_count: 40, books: {} };
  let audioPosMap = loadJson(STORAGE_AUDIO_POS, {});
  const isLocalHost = location.hostname === "127.0.0.1" || location.hostname === "localhost";

  const tts = {
    open: false,
    playing: false,
    loading: false,
    mode: "full", // "full" | "chunk" | "speech"
    bookId: null,
    bookMeta: null,
    voice: loadJson(STORAGE_TTS_VOICE, "doubao"),
    rate: loadJson(STORAGE_TTS_RATE, 1.0),
    chunks: [],
    segments: [],
    domBlocks: [],
    index: 0,
    audio: new Audio(),
    cache: new Map(),
    inflight: new Map(),
    reqSeq: 0,
    rootSelector: "#articleContent",
    barId: "ttsPlayerBar",
    btnId: "readerTtsBtn",
    activeEl: null,
    scrubbing: false,
    lastPosSave: 0,
    speechUtter: null,
  };
  tts.audio.preload = "auto";

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  let masteredMap = loadJson(STORAGE_MASTERED, {});
  let notesMap = loadJson(STORAGE_NOTES, {});

  function esc(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function inlineMd(str) {
    let s = esc(str);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return s;
  }

  function renderMarkdown(md) {
    if (!md) return "<p>内容生成中，请稍候刷新...</p>";
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let inUl = false;
    let inOl = false;
    let inCode = false;
    let inTable = false;
    let tableRows = [];

    function closeLists() {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (inOl) { out.push("</ol>"); inOl = false; }
    }

    function flushTable() {
      if (!inTable) return;
      if (tableRows.length >= 2) {
        const heads = tableRows[0];
        let html = '<div class="table-wrap"><table><thead><tr>';
        heads.forEach(h => { html += `<th>${inlineMd(h)}</th>`; });
        html += "</tr></thead><tbody>";
        for (let i = 2; i < tableRows.length; i++) {
          html += "<tr>";
          tableRows[i].forEach(c => { html += `<td>${inlineMd(c)}</td>`; });
          html += "</tr>";
        }
        html += "</tbody></table></div>";
        out.push(html);
      }
      inTable = false;
      tableRows = [];
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim().startsWith("```")) {
        closeLists();
        flushTable();
        if (!inCode) {
          inCode = true;
          out.push("<pre><code>");
        } else {
          inCode = false;
          out.push("</code></pre>");
        }
        continue;
      }
      if (inCode) {
        out.push(esc(line) + "\n");
        continue;
      }

      if (line.trim().startsWith("|") && line.trim().endsWith("|")) {
        closeLists();
        const cells = line.trim().slice(1, -1).split("|").map(s => s.trim());
        inTable = true;
        tableRows.push(cells);
        continue;
      } else {
        flushTable();
      }

      const trimmed = line.trim();
      if (!trimmed) {
        closeLists();
        continue;
      }

      if (/^---+$/.test(trimmed)) {
        closeLists();
        out.push('<hr style="border:none;border-top:1px solid var(--border);margin:24px 0;">');
        continue;
      }

      const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (hMatch) {
        closeLists();
        const lvl = hMatch[1].length;
        const txt = hMatch[2];
        const anchor = "sec-" + out.length;
        out.push(`<h${lvl} id="${anchor}">${inlineMd(txt)}</h${lvl}>`);
        continue;
      }

      if (trimmed.startsWith(">")) {
        closeLists();
        out.push(`<blockquote>${inlineMd(trimmed.replace(/^>\s*/, ""))}</blockquote>`);
        continue;
      }

      const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) { out.push("</ol>"); inOl = false; }
        if (!inUl) { out.push("<ul>"); inUl = true; }
        const body = ulMatch[1];
        let cls = "";
        if (/例子\s*3/.test(body)) cls = ' class="ex-item ex-3"';
        else if (/例子\s*[12]/.test(body)) cls = ' class="ex-item"';
        out.push(`<li${cls}>${inlineMd(body)}</li>`);
        continue;
      }

      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        if (inUl) { out.push("</ul>"); inUl = false; }
        if (!inOl) { out.push("<ol>"); inOl = true; }
        out.push(`<li>${inlineMd(olMatch[1])}</li>`);
        continue;
      }

      closeLists();
      out.push(`<p>${inlineMd(trimmed)}</p>`);
    }

    closeLists();
    flushTable();
    return out.join("\n");
  }

  function getCloudBooks() {
    return (window.CLOUD_BOOKS && window.CLOUD_BOOKS.books) || [];
  }

  function getLocalBooks() {
    return (liveLocalData && liveLocalData.books) || [];
  }

  function getAllBooks() {
    return [...getCloudBooks(), ...getLocalBooks()];
  }

  function getReadyBooks() {
    return getAllBooks().filter(b => b.done && b.markdown);
  }

  function updateSidebarStats() {
    const cloud = getCloudBooks();
    const local = getLocalBooks();
    const localDone = local.filter(b => b.done).length;
    const all = getAllBooks();
    const mastered = all.filter(b => masteredMap[b.id]).length;

    document.getElementById("badgeShelf").textContent = String(all.length || 40);
    document.getElementById("badgeReader").textContent = String(cloud.length + localDone);
    document.getElementById("badgeUpgrades").textContent = String(
      getReadyBooks().filter(b => b.old_program && b.new_program).length
    );
    document.getElementById("badgeLocal").textContent = `${localDone}/${local.length || 24}`;
    document.getElementById("masteredCount").textContent = String(mastered);

    const st = (liveLocalData && liveLocalData.status) || {};
    const dot = document.getElementById("liveDot");
    const txt = document.getElementById("livePillText");
    if (st.finished) {
      dot.classList.add("idle");
      txt.textContent = `本地已完成 ${localDone}/${local.length || 24}`;
    } else if (st.running) {
      dot.classList.remove("idle");
      txt.textContent = `本地通宵精讲中 ${localDone}/${local.length || 24}`;
    } else {
      dot.classList.add("idle");
      txt.textContent = `本地就绪 ${localDone}/${local.length || 24}`;
    }
  }

  function toggleMastered(id, ev) {
    if (ev) ev.stopPropagation();
    masteredMap[id] = !masteredMap[id];
    if (!masteredMap[id]) delete masteredMap[id];
    saveJson(STORAGE_MASTERED, masteredMap);
    updateSidebarStats();
    if (currentView === "reader" || currentView === "local") {
      const btnId = currentView === "reader" ? "readerMasterBtn" : "localMasterBtn";
      const btn = document.getElementById(btnId);
      if (btn) {
        const done = !!masteredMap[id];
        btn.classList.toggle("done", done);
        btn.textContent = done ? "已吃透本书 ✓" : "读完点此：标记已吃透";
      }
      return;
    }
    renderCurrentView();
  }

  function openBookInReader(id) {
    stopTts();
    activeBookId = id;
    currentView = "reader";
    syncNavButtons();
    renderCurrentView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function clearSpeakingHighlight() {
    if (tts.activeEl) {
      tts.activeEl.classList.remove("tts-speaking");
      tts.activeEl = null;
    }
  }

  function formatSec(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function stopTts() {
    tts.reqSeq += 1;
    tts.open = false;
    tts.playing = false;
    tts.loading = false;
    try {
      tts.audio.pause();
      tts.audio.removeAttribute("src");
      tts.audio.load();
    } catch {}
    try {
      if (window.speechSynthesis) window.speechSynthesis.cancel();
    } catch {}
    tts.speechUtter = null;
    clearSpeakingHighlight();
    const bar = document.getElementById(tts.barId);
    if (bar) bar.hidden = true;
    const btn = document.getElementById(tts.btnId);
    if (btn) {
      btn.classList.remove("active");
      btn.textContent = "朗读本书";
    }
    if ("mediaSession" in navigator) {
      try { navigator.mediaSession.playbackState = "none"; } catch {}
    }
  }

  function splitTextForSpeech(text) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) return [];
    if (clean.length <= 105) return [clean];
    const parts = clean.split(/(?<=[。！？；\n])/);
    const out = [];
    let buf = "";
    for (const p of parts) {
      const seg = p.trim();
      if (!seg) continue;
      if ((buf + seg).length <= 105) {
        buf += seg;
      } else {
        if (buf) out.push(buf);
        if (seg.length <= 105) {
          buf = seg;
        } else {
          // Split overly long sentence on commas
          const subs = seg.split(/(?<=[，、：])/);
          let sbuf = "";
          for (const sub of subs) {
            if ((sbuf + sub).length <= 95) {
              sbuf += sub;
            } else {
              if (sbuf) out.push(sbuf);
              sbuf = sub;
            }
          }
          buf = sbuf;
        }
      }
    }
    if (buf) out.push(buf);
    return out;
  }

  function buildSpokenChunks(rootEl) {
    if (!rootEl) return [];
    const nodes = rootEl.querySelectorAll("h1, h2, h3, blockquote, p, li");
    const list = [];
    nodes.forEach(el => {
      const chunks = splitTextForSpeech(el.innerText || el.textContent || "");
      chunks.forEach(t => {
        if (t.length >= 2) list.push({ el, text: t });
      });
    });
    return list;
  }

  function setupMediaSession(book) {
    if (!("mediaSession" in navigator) || !book) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: `《${book.title}》`,
        artist: "豆包原声 · 40本认知神书",
        album: book.category || "认知升级",
        artwork: [
          { src: "./assets/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "./assets/icon-512.png", sizes: "512x512", type: "image/png" },
        ],
      });
      navigator.mediaSession.setActionHandler("play", () => {
        tts.audio.play().then(() => {
          tts.playing = true;
          updateTtsBarUi();
        }).catch(() => {});
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        tts.audio.pause();
        tts.playing = false;
        updateTtsBarUi();
      });
      navigator.mediaSession.setActionHandler("seekbackward", details => {
        const offset = (details && details.seekOffset) || 15;
        seekFullAudioBy(-offset);
      });
      navigator.mediaSession.setActionHandler("seekforward", details => {
        const offset = (details && details.seekOffset) || 15;
        seekFullAudioBy(offset);
      });
      navigator.mediaSession.setActionHandler("seekto", details => {
        if (details && typeof details.seekTime === "number" && isFinite(tts.audio.duration)) {
          tts.audio.currentTime = Math.max(0, Math.min(tts.audio.duration, details.seekTime));
          updateFullProgressUi();
        }
      });
      navigator.mediaSession.setActionHandler("previoustrack", () => jumpFullSegment(-1));
      navigator.mediaSession.setActionHandler("nexttrack", () => jumpFullSegment(1));
    } catch {}
  }

  function updateMediaPosition() {
    if (!("mediaSession" in navigator) || tts.mode !== "full") return;
    try {
      navigator.mediaSession.playbackState = tts.playing ? "playing" : "paused";
      if (isFinite(tts.audio.duration) && tts.audio.duration > 0 && navigator.mediaSession.setPositionState) {
        navigator.mediaSession.setPositionState({
          duration: tts.audio.duration,
          playbackRate: tts.audio.playbackRate || 1.0,
          position: Math.min(tts.audio.currentTime || 0, tts.audio.duration),
        });
      }
    } catch {}
  }

  function seekFullAudioBy(deltaSec) {
    if (tts.mode !== "full" || !isFinite(tts.audio.duration)) return;
    tts.audio.currentTime = Math.max(0, Math.min(tts.audio.duration, (tts.audio.currentTime || 0) + deltaSec));
    updateFullProgressUi();
    updateMediaPosition();
  }

  function jumpFullSegment(delta) {
    if (tts.mode === "chunk") {
      playChunkAt(Math.max(0, Math.min(tts.chunks.length - 1, tts.index + delta)));
      return;
    }
    if (tts.mode !== "full" || !tts.segments.length) {
      seekFullAudioBy(delta * 15);
      return;
    }
    const curT = tts.audio.currentTime || 0;
    let idx = tts.segments.findIndex(s => curT >= s.start && curT <= s.end + 0.35);
    if (idx === -1) {
      idx = tts.segments.findIndex(s => s.start > curT);
      if (idx === -1) idx = tts.segments.length - 1;
    }
    const nextIdx = Math.max(0, Math.min(tts.segments.length - 1, idx + delta));
    tts.audio.currentTime = tts.segments[nextIdx].start;
    updateFullProgressUi();
  }

  function updateFullProgressUi() {
    const bar = document.getElementById(tts.barId);
    if (!bar || !tts.open) return;
    const scrubRow = bar.querySelector("[data-tts-scrubber-row]");
    const range = bar.querySelector("[data-tts-range]");
    const timeEl = bar.querySelector("[data-tts-time]");
    if (tts.mode === "full") {
      if (scrubRow) scrubRow.hidden = false;
      const dur = isFinite(tts.audio.duration) ? tts.audio.duration : 0;
      const cur = tts.audio.currentTime || 0;
      if (range && !tts.scrubbing && dur > 0) {
        range.max = String(Math.floor(dur));
        range.value = String(Math.floor(cur));
      }
      if (timeEl) {
        timeEl.textContent = `${formatSec(cur)} / ${formatSec(dur)}`;
      }
      // Highlight matching paragraph from segment timestamps
      if (tts.segments.length && tts.domBlocks.length) {
        let segIdx = -1;
        for (let i = 0; i < tts.segments.length; i++) {
          if (cur >= tts.segments[i].start && cur <= tts.segments[i].end + 0.45) {
            segIdx = i;
            break;
          }
        }
        if (segIdx !== -1) {
          tts.index = segIdx;
          const bIdx = tts.segments[segIdx].block_idx;
          const targetEl = tts.domBlocks[bIdx];
          if (targetEl && targetEl !== tts.activeEl) {
            clearSpeakingHighlight();
            tts.activeEl = targetEl;
            targetEl.classList.add("tts-speaking");
          }
        }
      }
      // Persist resume position every 3 seconds
      const now = Date.now();
      if (tts.bookId && now - tts.lastPosSave > 3000 && cur > 2) {
        tts.lastPosSave = now;
        audioPosMap[tts.bookId] = Math.floor(cur);
        saveJson(STORAGE_AUDIO_POS, audioPosMap);
      }
    } else {
      if (scrubRow) scrubRow.hidden = true;
    }
  }

  function updateTtsBarUi() {
    const bar = document.getElementById(tts.barId);
    const btn = document.getElementById(tts.btnId);
    if (btn) {
      btn.classList.toggle("active", tts.open);
      btn.textContent = tts.open ? (tts.playing ? "正在朗读" : "已暂停朗读") : "朗读本书";
    }
    if (!bar) return;
    bar.hidden = !tts.open;
    if (!tts.open) return;

    const statusEl = bar.querySelector("[data-tts-status]");
    const playBtn = bar.querySelector("[data-tts-play]");
    const prevBtn = bar.querySelector("[data-tts-prev]");
    const nextBtn = bar.querySelector("[data-tts-next]");
    if (playBtn) {
      playBtn.textContent = tts.playing ? "暂停" : "继续";
    }
    if (prevBtn) prevBtn.textContent = tts.mode === "full" ? "-15秒" : "上一段";
    if (nextBtn) nextBtn.textContent = tts.mode === "full" ? "+15秒" : "下一段";

    if (tts.mode === "full") {
      const total = tts.segments.length;
      const curSeg = total ? Math.min(tts.index + 1, total) : 0;
      if (statusEl) {
        if (tts.loading) statusEl.textContent = "豆包原声 · 缓冲音频中...";
        else if (tts.playing) statusEl.textContent = total ? `豆包原声 · 第 ${curSeg}/${total} 段 · 后台不断流` : "豆包原声 · 后台持续朗读中";
        else statusEl.textContent = "豆包原声 · 已暂停";
      }
      updateFullProgressUi();
      return;
    }

    if (tts.mode === "speech") {
      if (statusEl) {
        const readyCnt = audioManifest.ready_count || 0;
        statusEl.textContent = `本书豆包音频后台上传中 (${readyCnt}/40) · 当前由系统语音代读`;
      }
      updateFullProgressUi();
      return;
    }

    const total = tts.chunks.length;
    const cur = Math.min(tts.index + 1, total);
    if (statusEl) {
      if (tts.loading) {
        statusEl.textContent = `第 ${cur}/${total} 段 · 合成人声中...`;
      } else if (tts.playing) {
        statusEl.textContent = `第 ${cur}/${total} 段 · 正在朗读`;
      } else {
        statusEl.textContent = `第 ${cur}/${total} 段 · 已暂停`;
      }
    }
    updateFullProgressUi();
  }

  async function fetchChunkBlobUrl(text, voice) {
    const key = `${voice}::${text}`;
    if (tts.cache.has(key)) return tts.cache.get(key);
    if (tts.inflight.has(key)) return tts.inflight.get(key);

    const p = (async () => {
      const resp = await fetch("/api/tts/chunk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice }),
      });
      if (!resp.ok) {
        const err = await resp.text();
        throw new Error(err || `HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      tts.cache.set(key, url);
      return url;
    })().finally(() => {
      tts.inflight.delete(key);
    });

    tts.inflight.set(key, p);
    return p;
  }

  async function playChunkAt(idx) {
    if (!tts.open || !tts.chunks.length) return;
    if (idx < 0) idx = 0;
    if (idx >= tts.chunks.length) {
      stopTts();
      return;
    }

    const seq = ++tts.reqSeq;
    tts.index = idx;
    tts.loading = true;
    tts.playing = false;
    clearSpeakingHighlight();
    const item = tts.chunks[idx];
    if (item && item.el) {
      tts.activeEl = item.el;
      item.el.classList.add("tts-speaking");
      item.el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    updateTtsBarUi();

    try {
      const url = await fetchChunkBlobUrl(item.text, tts.voice);
      if (seq !== tts.reqSeq || !tts.open) return;
      tts.audio.src = url;
      tts.audio.playbackRate = Number(tts.rate) || 1.0;
      tts.loading = false;
      tts.playing = true;
      updateTtsBarUi();
      await tts.audio.play();

      // Prefetch next chunk in background once current chunk starts playing
      if (idx + 1 < tts.chunks.length) {
        fetchChunkBlobUrl(tts.chunks[idx + 1].text, tts.voice).catch(() => {});
      }
    } catch (e) {
      if (seq !== tts.reqSeq || !tts.open) return;
      tts.loading = false;
      tts.playing = false;
      const bar = document.getElementById(tts.barId);
      const statusEl = bar && bar.querySelector("[data-tts-status]");
      if (statusEl) {
        statusEl.textContent = `朗读合成失败（${e.message || "服务未响应"}）`;
      }
    }
  }

  tts.audio.onended = () => {
    if (tts.mode === "full") {
      if (tts.bookId) {
        delete audioPosMap[tts.bookId];
        saveJson(STORAGE_AUDIO_POS, audioPosMap);
      }
      stopTts();
      return;
    }
    if (tts.open && tts.playing) {
      playChunkAt(tts.index + 1);
    }
  };

  tts.audio.ontimeupdate = () => {
    if (tts.mode === "full" && tts.open) {
      updateFullProgressUi();
      updateMediaPosition();
    }
  };

  tts.audio.onplay = () => {
    if (tts.mode === "full" && tts.open) {
      tts.loading = false;
      tts.playing = true;
      updateTtsBarUi();
      updateMediaPosition();
    }
  };

  tts.audio.onpause = () => {
    if (tts.mode === "full" && tts.open) {
      tts.playing = false;
      updateTtsBarUi();
      updateMediaPosition();
    }
  };

  function startSpeechFallback(rootEl) {
    if (!window.speechSynthesis) {
      tts.loading = false;
      tts.playing = false;
      updateTtsBarUi();
      return;
    }
    tts.mode = "speech";
    tts.chunks = buildSpokenChunks(rootEl);
    tts.index = 0;
    const speakNext = idx => {
      if (!tts.open || tts.mode !== "speech" || idx >= tts.chunks.length) {
        stopTts();
        return;
      }
      tts.index = idx;
      const item = tts.chunks[idx];
      clearSpeakingHighlight();
      if (item && item.el) {
        tts.activeEl = item.el;
        item.el.classList.add("tts-speaking");
      }
      const u = new SpeechSynthesisUtterance(item.text);
      u.lang = "zh-CN";
      u.rate = Number(tts.rate) || 1.05;
      u.onend = () => {
        if (tts.open && tts.playing && tts.mode === "speech") speakNext(idx + 1);
      };
      tts.speechUtter = u;
      tts.playing = true;
      tts.loading = false;
      updateTtsBarUi();
      window.speechSynthesis.speak(u);
    };
    speakNext(0);
  }

  function startPlaybackForBook(book, rootEl) {
    stopTts();
    tts.open = true;
    tts.bookId = book.id;
    tts.bookMeta = book;
    tts.domBlocks = Array.from(rootEl.querySelectorAll("h1, h2, h3, blockquote, p, li"));
    tts.segments = [];
    tts.index = 0;

    const fullEntry = (audioManifest.books || {})[book.id];
    if (fullEntry && fullEntry.mp3 && tts.voice === "doubao") {
      // Priority 1: Synchronous gesture-unlocked full-book MP3 for true iOS background playback
      tts.mode = "full";
      tts.loading = true;
      tts.playing = true;
      tts.audio.src = fullEntry.mp3;
      tts.audio.playbackRate = Number(tts.rate) || 1.0;

      const savedPos = audioPosMap[book.id] || 0;
      tts.audio.onloadedmetadata = () => {
        if (savedPos > 5 && isFinite(tts.audio.duration) && savedPos < tts.audio.duration - 10) {
          tts.audio.currentTime = savedPos;
        }
        updateFullProgressUi();
        updateMediaPosition();
      };

      // Must call play() synchronously inside click gesture for iOS Safari!
      tts.audio.play().then(() => {
        tts.loading = false;
        tts.playing = true;
        updateTtsBarUi();
        updateMediaPosition();
      }).catch(() => {
        tts.loading = false;
        tts.playing = false;
        updateTtsBarUi();
      });

      setupMediaSession(book);
      updateTtsBarUi();

      // Load segment timestamps asynchronously without blocking audio gesture
      if (fullEntry.json) {
        const seq = tts.reqSeq;
        fetch(fullEntry.json)
          .then(r => (r.ok ? r.json() : null))
          .then(meta => {
            if (seq === tts.reqSeq && meta && Array.isArray(meta.segments)) {
              tts.segments = meta.segments;
              updateTtsBarUi();
            }
          })
          .catch(() => {});
      }
      return;
    }

    if (isLocalHost) {
      // Priority 2: Local Mac live /api/tts/chunk streaming
      tts.mode = "chunk";
      tts.chunks = buildSpokenChunks(rootEl);
      playChunkAt(0);
      return;
    }

    // Priority 3: Graceful fallback on GitHub Pages for books still rendering in background
    startSpeechFallback(rootEl);
  }

  function bindTtsBarEvents(book, rootSelector, barId, btnId) {
    tts.rootSelector = rootSelector;
    tts.barId = barId;
    tts.btnId = btnId;
    const bookId = book.id;
    const rootEl = document.querySelector(rootSelector);
    const bar = document.getElementById(barId);
    const btn = document.getElementById(btnId);
    if (!btn || !bar || !rootEl) return;

    const voiceSel = bar.querySelector("[data-tts-voice]");
    const rateSel = bar.querySelector("[data-tts-rate]");
    if (voiceSel) voiceSel.value = tts.voice;
    if (rateSel) rateSel.value = String(tts.rate);

    const togglePlay = () => {
      if (tts.mode === "speech") {
        if (tts.playing) {
          window.speechSynthesis && window.speechSynthesis.pause();
          tts.playing = false;
        } else {
          window.speechSynthesis && window.speechSynthesis.resume();
          tts.playing = true;
        }
        updateTtsBarUi();
        return;
      }
      if (tts.playing) {
        tts.audio.pause();
        tts.playing = false;
        updateTtsBarUi();
      } else if (tts.audio.src && !tts.loading) {
        tts.playing = true;
        tts.audio.playbackRate = Number(tts.rate) || 1.0;
        tts.audio.play().catch(() => {});
        updateTtsBarUi();
      } else {
        playChunkAt(tts.index);
      }
    };

    btn.addEventListener("click", () => {
      if (tts.open && tts.bookId === bookId) {
        togglePlay();
        return;
      }
      startPlaybackForBook(book, rootEl);
    });

    bar.querySelector("[data-tts-play]").addEventListener("click", togglePlay);

    bar.querySelector("[data-tts-prev]").addEventListener("click", () => {
      if (tts.mode === "full") seekFullAudioBy(-15);
      else playChunkAt(Math.max(0, tts.index - 1));
    });

    bar.querySelector("[data-tts-next]").addEventListener("click", () => {
      if (tts.mode === "full") seekFullAudioBy(15);
      else playChunkAt(Math.min(tts.chunks.length - 1, tts.index + 1));
    });

    bar.querySelector("[data-tts-stop]").addEventListener("click", () => {
      stopTts();
    });

    const range = bar.querySelector("[data-tts-range]");
    if (range) {
      range.addEventListener("input", () => {
        tts.scrubbing = true;
        const timeEl = bar.querySelector("[data-tts-time]");
        if (timeEl && isFinite(tts.audio.duration)) {
          timeEl.textContent = `${formatSec(range.value)} / ${formatSec(tts.audio.duration)}`;
        }
      });
      range.addEventListener("change", () => {
        tts.scrubbing = false;
        if (tts.mode === "full" && isFinite(tts.audio.duration)) {
          tts.audio.currentTime = Number(range.value) || 0;
          updateFullProgressUi();
          updateMediaPosition();
        }
      });
    }

    voiceSel.addEventListener("change", () => {
      tts.voice = voiceSel.value;
      saveJson(STORAGE_TTS_VOICE, tts.voice);
      if (tts.open) {
        startPlaybackForBook(book, rootEl);
      }
    });

    rateSel.addEventListener("change", () => {
      tts.rate = Number(rateSel.value) || 1.0;
      saveJson(STORAGE_TTS_RATE, tts.rate);
      tts.audio.playbackRate = tts.rate;
      updateMediaPosition();
    });

    // Click any paragraph while player is open to seek/jump straight to it
    rootEl.addEventListener("click", ev => {
      if (!tts.open) return;
      const targetEl = ev.target.closest("h1, h2, h3, blockquote, p, li");
      if (!targetEl) return;
      if (tts.mode === "full" && tts.segments.length) {
        const bIdx = tts.domBlocks.indexOf(targetEl);
        if (bIdx !== -1) {
          const seg = tts.segments.find(s => s.block_idx === bIdx);
          if (seg) {
            tts.audio.currentTime = seg.start;
            if (!tts.playing) tts.audio.play().catch(() => {});
            updateFullProgressUi();
          }
        }
        return;
      }
      const foundIdx = tts.chunks.findIndex(c => c.el === targetEl);
      if (foundIdx !== -1) {
        playChunkAt(foundIdx);
      }
    });

    updateTtsBarUi();
  }

  function ttsBarHtml(barId) {
    return `
      <div class="tts-player-bar" id="${barId}" hidden>
        <div class="tts-top-row">
          <div class="tts-controls-group">
            <button class="tts-ctrl-btn primary" data-tts-play type="button">暂停</button>
            <button class="tts-ctrl-btn" data-tts-prev type="button">-15秒</button>
            <button class="tts-ctrl-btn" data-tts-next type="button">+15秒</button>
            <button class="tts-ctrl-btn" data-tts-stop type="button">停止</button>
          </div>
          <div class="tts-controls-group">
            <select class="tts-select" data-tts-voice aria-label="选择朗读音色">
              <option value="doubao">豆包原声 · 1:1实录克隆</option>
              ${isLocalHost ? `<option value="qwen">千问风男声 · 1.7B本地</option><option value="edge_fast">极速女声 · Edge在线</option>` : ""}
            </select>
            <select class="tts-select" data-tts-rate aria-label="选择语速">
              <option value="0.9">0.9x</option>
              <option value="1">1.0x 豆包原速</option>
              <option value="1.15">1.15x</option>
              <option value="1.3">1.3x</option>
              <option value="1.5">1.5x</option>
            </select>
          </div>
        </div>
        <div class="tts-status-text" data-tts-status>准备就绪</div>
        <div class="tts-scrubber-row" data-tts-scrubber-row hidden>
          <input class="tts-range" data-tts-range type="range" min="0" max="100" value="0" />
          <span class="tts-time" data-tts-time>00:00 / 00:00</span>
        </div>
        <div class="tts-tip">手机后台提示：微信里打开请点右上角「在 Safari 打开」，开始朗读后切回微信聊天或锁屏都能持续不断流。</div>
      </div>
    `;
  }

  function renderShelfView(container) {
    const all = getAllBooks();
    const ready = getReadyBooks();
    const totalChars = ready.reduce((s, b) => s + (b.chars || 0), 0);
    const totalEx = ready.reduce((s, b) => s + (b.example_mentions || 0), 0);
    const localDone = getLocalBooks().filter(b => b.done).length;

    const cats = ["全部", "赚钱底层", "人性与说服", "壁垒与风险", "超级个体与心智"];
    const engines = [
      { id: "all", label: `全部引擎 (${all.length})` },
      { id: "cloud", label: `云端精讲 (${getCloudBooks().length})` },
      { id: "local", label: `本地通宵 (${localDone}/${getLocalBooks().length || 24})` },
    ];

    const filtered = all.filter(b => {
      if (currentEngine !== "all" && b.engine !== currentEngine) return false;
      if (currentCategory !== "全部" && b.category !== currentCategory) return false;
      return true;
    });

    container.innerHTML = `
      <div class="section-kicker">40-BOOK COGNITIVE OPERATING SYSTEM</div>
      <h2 class="page-title">全部 40 本顶级认知神书 · 大白话书架</h2>
      <p class="page-lead">拒绝学术黑话和成功学鸡汤。每一本书只讲最核心的 5 个赚钱/认知论点，每一个论点强制配齐 3 个接地气例子（商业真案例 + 日常生活场景 + 直接套到你手头怎么用）。</p>

      <div class="kpi-strip">
        <div class="kpi-cell">
          <div class="kpi-label">已完稿可精读</div>
          <div class="kpi-value">${ready.length} / ${all.length} 本</div>
          <div class="kpi-note">云端 ${getCloudBooks().length} 本 + 本地 ${localDone} 本</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">累计纯大白话正文</div>
          <div class="kpi-value">${(totalChars / 10000).toFixed(1)} 万字</div>
          <div class="kpi-note">持续随本地通宵自动增长</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">已配齐实战例子</div>
          <div class="kpi-value">${totalEx} 个</div>
          <div class="kpi-note">硬性标准：每论点 ≥ 3 例</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">我的内化进度</div>
          <div class="kpi-value">${all.filter(b => masteredMap[b.id]).length} 本已吃透</div>
          <div class="kpi-note">点击右侧按钮永久记录</div>
        </div>
      </div>

      <div class="filter-row" id="engineFilterRow">
        ${engines.map(e => `<button class="chip ${currentEngine === e.id ? "active" : ""}" data-engine="${e.id}">${esc(e.label)}</button>`).join("")}
      </div>

      <div class="filter-row" id="catFilterRow">
        ${cats.map(c => `<button class="chip ${currentCategory === c ? "active" : ""}" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}
      </div>

      <div class="shelf-list">
        ${filtered.map(b => {
          const isMastered = !!masteredMap[b.id];
          const isPending = !b.done;
          return `
            <div class="book-row ${isPending ? "pending" : ""}" data-book-id="${esc(b.id)}" data-ready="${b.done ? "1" : "0"}">
              <div class="book-num">#${String(b.num).padStart(2, "0")}</div>
              <div>
                <h3 class="book-row-title">《${esc(b.title)}》</h3>
                <p class="book-row-one">${esc(b.one_liner || b.why)}</p>
                <div class="book-row-meta">
                  <span class="pill-tag ${b.engine === "cloud" ? "pill-cloud" : "pill-local"}">${b.engine === "cloud" ? "云端精讲" : "本地通宵"}</span>
                  <span class="pill-tag">${esc(b.category)}</span>
                  ${(audioManifest.books || {})[b.id] ? `<span class="pill-tag pill-audio">豆包有声就绪</span>` : ""}
                  <span>作者：${esc(b.author)}</span>
                  ${b.done ? `<span>· ${b.chars.toLocaleString()} 字 · ${b.arguments.length || 5} 论点 / ${b.example_mentions || 15} 例</span>` : `<span>· 本地大模型排队双轮精讲中...</span>`}
                </div>
              </div>
              <div>
                ${b.done ? `
                  <button class="mastered-toggle ${isMastered ? "done" : ""}" data-master="${esc(b.id)}" type="button">
                    ${isMastered ? "已吃透 ✓" : "标记已吃透"}
                  </button>
                ` : `<span class="pill-tag">队列等待</span>`}
              </div>
            </div>
          `;
        }).join("")}
      </div>
    `;

    container.querySelectorAll("[data-engine]").forEach(btn => {
      btn.addEventListener("click", () => {
        currentEngine = btn.dataset.engine;
        renderShelfView(container);
      });
    });
    container.querySelectorAll("[data-cat]").forEach(btn => {
      btn.addEventListener("click", () => {
        currentCategory = btn.dataset.cat;
        renderShelfView(container);
      });
    });
    container.querySelectorAll(".book-row").forEach(row => {
      row.addEventListener("click", () => {
        if (row.dataset.ready === "1") {
          openBookInReader(row.dataset.bookId);
        }
      });
    });
    container.querySelectorAll("[data-master]").forEach(btn => {
      btn.addEventListener("click", ev => toggleMastered(btn.dataset.master, ev));
    });
  }

  function renderReaderView(container) {
    const ready = getReadyBooks();
    if (!ready.length) {
      container.innerHTML = "<p>暂无已完稿书籍。</p>";
      return;
    }
    if (!activeBookId || !ready.find(b => b.id === activeBookId)) {
      activeBookId = ready[0].id;
    }
    const book = ready.find(b => b.id === activeBookId);
    const isMastered = !!masteredMap[book.id];
    const savedNote = notesMap[book.id] || "";

    container.innerHTML = `
      <div class="section-kicker">${book.engine === "cloud" ? "CLOUD DEEP BRIEF" : "LOCAL LOOPED-QWEN3.8"} · #${String(book.num).padStart(2, "0")}</div>
      <div class="reader-layout">
        <aside class="reader-rail" aria-label="书目切换">
          ${ready.map(b => `
            <button class="reader-switch-btn ${b.id === book.id ? "active" : ""}" data-switch-book="${esc(b.id)}">
              <div style="font-family:var(--mono);font-size:10.5px;opacity:0.7;">#${String(b.num).padStart(2, "0")} · ${b.engine === "cloud" ? "云端" : "本地"} ${masteredMap[b.id] ? "· ✓" : ""}</div>
              <div>《${esc(b.title)}》</div>
            </button>
          `).join("")}
        </aside>

        <article class="article-body">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
            <span class="pill-tag ${book.engine === "cloud" ? "pill-cloud" : "pill-local"}">${esc(book.category)} · ${book.chars.toLocaleString()} 字</span>
            <div class="reader-actions">
              <button class="tts-btn" id="readerTtsBtn" type="button">朗读本书</button>
              <button class="mastered-toggle ${isMastered ? "done" : ""}" id="readerMasterBtn" type="button">
                ${isMastered ? "已吃透本书 ✓" : "读完点此：标记已吃透"}
              </button>
            </div>
          </div>

          ${ttsBarHtml("ttsPlayerBar")}

          <div id="articleContent">${renderMarkdown(book.markdown)}</div>

          <div class="notes-box">
            <h3 style="margin:0 0 8px 0;font-family:var(--serif);background:none;border:none;padding:0;">我的内化笔记（自动保存在本地浏览器）</h3>
            <p style="font-size:13px;color:var(--ink-muted);margin:0 0 10px 0;">写下你读完《${esc(book.title)}》后决定明天立刻改掉的一个旧习惯，或马上要用的一个报价/选品动作：</p>
            <textarea id="bookNoteArea" placeholder="例如：明天给医美/SaaS 客户报价前，先做三档方案表，绝不单给一个价格...">${esc(savedNote)}</textarea>
            <div style="font-size:12px;color:var(--forest);margin-top:6px;" id="noteSavedHint"></div>
          </div>
        </article>
      </div>
    `;

    container.querySelectorAll("[data-switch-book]").forEach(btn => {
      btn.addEventListener("click", () => openBookInReader(btn.dataset.switchBook));
    });

    document.getElementById("readerMasterBtn").addEventListener("click", ev => {
      toggleMastered(book.id, ev);
    });

    bindTtsBarEvents(book, "#articleContent", "ttsPlayerBar", "readerTtsBtn");

    const ta = document.getElementById("bookNoteArea");
    const hint = document.getElementById("noteSavedHint");
    ta.addEventListener("input", () => {
      notesMap[book.id] = ta.value;
      saveJson(STORAGE_NOTES, notesMap);
      hint.textContent = "笔记已实时保存";
    });
  }

  function renderUpgradesView(container) {
    const ready = getReadyBooks().filter(b => b.old_program || b.new_program);
    container.innerHTML = `
      <div class="section-kicker">MENTAL OS PATCH NOTES</div>
      <h2 class="page-title">大脑程序升级总表（旧程序 → 新程序）</h2>
      <p class="page-lead">这是从每一本书里提炼出来的「底层思维替换补丁」。每天花 3 分钟扫一遍，把穷忙直觉替换成高手算法。点击任意一行可直接跳转精读原书。</p>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:60px;">#</th>
              <th style="width:180px;">书名</th>
              <th>旧程序（容易亏钱/卡住的本能）</th>
              <th>新程序（真正能赚钱的决策算法）</th>
              <th style="width:220px;">防蠢口诀</th>
            </tr>
          </thead>
          <tbody>
            ${ready.map(b => `
              <tr data-jump="${esc(b.id)}" style="cursor:pointer;">
                <td style="font-family:var(--mono);">${String(b.num).padStart(2, "0")}</td>
                <td><strong>《${esc(b.title)}》</strong><br><span class="pill-tag">${esc(b.category)}</span></td>
                <td class="old-cell">${esc(b.old_program || "—")}</td>
                <td class="new-cell">${esc(b.new_program || "—")}</td>
                <td style="font-size:13px;color:var(--ink-secondary);">${esc(b.mantra || "—")}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;

    container.querySelectorAll("[data-jump]").forEach(tr => {
      tr.addEventListener("click", () => openBookInReader(tr.dataset.jump));
    });
  }

  function renderLocalView(container) {
    const st = (liveLocalData && liveLocalData.status) || {};
    const books = getLocalBooks();
    const doneBooks = books.filter(b => b.done);
    if (!activeLocalId || !books.find(b => b.id === activeLocalId)) {
      activeLocalId = (doneBooks[0] && doneBooks[0].id) || (books[0] && books[0].id);
    }
    const sel = books.find(b => b.id === activeLocalId);

    container.innerHTML = `
      <div class="section-kicker">LOCAL OVERNIGHT GRINDER · ${esc(st.model || "Qwen3.8-Flash-Next")}</div>
      <h2 class="page-title">本地大模型通宵书库（24 本双轮精讲 · 实时进库）</h2>
      <p class="page-lead">由本机 <code>${esc(st.endpoint || "http://127.0.0.1:8000/v1/chat/completions")}</code> 的 <code>${esc(st.model || "Qwen3.8-Flash-Next-Uncensored-oQ4e-100K-MTP")}</code> 在 <code>caffeinate -i</code> 防休眠守护下通宵串行跑双轮（初稿 → 挑刺去黑话补足 3 例重写）。</p>

      <div class="kpi-strip">
        <div class="kpi-cell">
          <div class="kpi-label">通宵进度</div>
          <div class="kpi-value">${st.completed_count || 0} / ${st.total_count || 24} 本</div>
          <div class="kpi-note">${st.finished ? "全部已完稿" : "通宵持续运行中"}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">本地累计输出</div>
          <div class="kpi-value">${((st.total_chars || 0) / 10000).toFixed(1)} 万字</div>
          <div class="kpi-note">零云端额度消耗</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">平均每本耗时</div>
          <div class="kpi-value">${st.avg_sec_per_book ? st.avg_sec_per_book + "s" : "计算中"}</div>
          <div class="kpi-note">含两轮完整推演与重写</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">当前状态</div>
          <div class="kpi-value" style="font-size:15px;line-height:1.4;">${esc(st.current_book || "等待中")}</div>
          <div class="kpi-note">${st.eta_minutes ? "预计剩余约 " + st.eta_minutes + " 分钟" : ""}</div>
        </div>
      </div>

      <div class="reader-layout">
        <aside class="reader-rail">
          ${books.map(b => `
            <button class="reader-switch-btn ${sel && sel.id === b.id ? "active" : ""}" data-local-id="${esc(b.id)}">
              <div style="font-family:var(--mono);font-size:10.5px;opacity:0.75;">#${String(b.num).padStart(2, "0")} · ${b.done ? `${b.chars}字` : "排队中"}</div>
              <div>《${esc(b.title)}》</div>
            </button>
          `).join("")}
        </aside>

        <article class="article-body">
          ${sel && sel.done ? `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
              <span class="pill-tag pill-local">${esc(sel.category)} · ${sel.chars.toLocaleString()} 字</span>
              <div class="reader-actions">
                <button class="tts-btn" id="localTtsBtn" type="button">朗读本书</button>
                <button class="mastered-toggle ${masteredMap[sel.id] ? "done" : ""}" id="localMasterBtn" type="button">
                  ${masteredMap[sel.id] ? "已吃透本书 ✓" : "读完点此：标记已吃透"}
                </button>
              </div>
            </div>
            ${ttsBarHtml("localTtsBar")}
            <div id="localArticleContent">${renderMarkdown(sel.markdown)}</div>
          ` : `
            <h2>《${esc(sel ? sel.title : "")}》正在队列中</h2>
            <p>作者：${esc(sel ? sel.author : "")} | 分类：${esc(sel ? sel.category : "")}</p>
            <p>${esc(sel ? sel.why : "")}</p>
            <p style="color:var(--ink-muted);">本地大模型正在依次完成前面书目的两轮“初稿 + 去黑话重写”，你可以先精读已经完稿的云端 16 本核心神书，或点击右上角「刷新本地进度」查看最新出炉的书。</p>
          `}
        </article>
      </div>
    `;

    container.querySelectorAll("[data-local-id]").forEach(btn => {
      btn.addEventListener("click", () => {
        stopTts();
        activeLocalId = btn.dataset.localId;
        renderLocalView(container);
      });
    });

    if (sel && sel.done) {
      document.getElementById("localMasterBtn").addEventListener("click", ev => {
        toggleMastered(sel.id, ev);
      });
      bindTtsBarEvents(sel, "#localArticleContent", "localTtsBar", "localTtsBtn");
    }
  }

  function renderCurrentView() {
    const container = document.getElementById("viewContainer");
    if (currentView === "shelf") renderShelfView(container);
    else if (currentView === "reader") renderReaderView(container);
    else if (currentView === "upgrades") renderUpgradesView(container);
    else if (currentView === "local") renderLocalView(container);
  }

  function syncNavButtons() {
    document.querySelectorAll(".nav-btn").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.view === currentView);
    });
  }

  function runSearch(query) {
    const overlay = document.getElementById("searchOverlay");
    const q = query.trim().toLowerCase();
    if (!q) {
      overlay.hidden = true;
      overlay.innerHTML = "";
      return;
    }

    const hits = [];
    getReadyBooks().forEach(b => {
      const hay = `${b.title}\n${b.author}\n${b.one_liner}\n${b.markdown}`.toLowerCase();
      const idx = hay.indexOf(q);
      if (idx !== -1) {
        const raw = `${b.title} · ${b.one_liner}\n${b.markdown}`;
        const pos = raw.toLowerCase().indexOf(q);
        const start = Math.max(0, pos - 40);
        const snippet = raw
          .slice(start, start + 140)
          .replace(/[#>*`]+/g, "")
          .replace(/\s+/g, " ");
        hits.push({ id: b.id, num: b.num, title: b.title, engine: b.engine, snippet });
      }
    });

    overlay.hidden = false;
    if (!hits.length) {
      overlay.innerHTML = `<strong>未找到与「${esc(query)}」匹配的内容</strong>`;
      return;
    }

    overlay.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <strong>找到 ${hits.length} 本匹配书籍</strong>
        <button class="ctrl-btn" id="closeSearchBtn" type="button">关闭</button>
      </div>
      ${hits.slice(0, 12).map(h => `
        <div class="search-hit" data-hit-id="${esc(h.id)}">
          <div style="font-weight:700;">#${String(h.num).padStart(2, "0")} 《${esc(h.title)}》 <span class="pill-tag">${h.engine === "cloud" ? "云端" : "本地"}</span></div>
          <div style="font-size:13px;color:var(--ink-secondary);margin-top:3px;">...${esc(h.snippet)}...</div>
        </div>
      `).join("")}
    `;

    document.getElementById("closeSearchBtn").addEventListener("click", () => {
      document.getElementById("globalSearch").value = "";
      overlay.hidden = true;
    });

    overlay.querySelectorAll("[data-hit-id]").forEach(el => {
      el.addEventListener("click", () => {
        overlay.hidden = true;
        openBookInReader(el.dataset.hitId);
      });
    });
  }

  async function refreshAudioManifest() {
    if (location.protocol !== "http:" && location.protocol !== "https:") return;
    try {
      const resp = await fetch("./audio/manifest.json", { cache: "no-store" });
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.books) {
          audioManifest = data;
          if (!tts.open && (currentView === "shelf" || currentView === "reader")) {
            renderCurrentView();
          }
        }
      }
    } catch {}
  }

  async function refreshLocalFromApi() {
    await refreshAudioManifest();
    if (!isLocalHost) {
      updateSidebarStats();
      return;
    }
    try {
      const resp = await fetch("/api/local", { cache: "no-store" });
      if (resp.ok) {
        const data = await resp.json();
        if (data && Array.isArray(data.books)) {
          liveLocalData = data;
          updateSidebarStats();
          if (!tts.open && (currentView === "local" || currentView === "shelf")) {
            renderCurrentView();
          }
        }
      }
    } catch {}
  }

  function init() {
    document.querySelectorAll(".nav-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        stopTts();
        currentView = btn.dataset.view;
        syncNavButtons();
        renderCurrentView();
        document.getElementById("sidebarRail").classList.remove("open");
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });

    document.getElementById("mobileMenuBtn").addEventListener("click", () => {
      document.getElementById("sidebarRail").classList.toggle("open");
    });

    const searchInput = document.getElementById("globalSearch");
    searchInput.addEventListener("input", () => runSearch(searchInput.value));
    window.addEventListener("keydown", ev => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        searchInput.focus();
      }
    });

    const fontBtn = document.getElementById("fontToggleBtn");
    const canvas = document.getElementById("mainCanvas");
    let fontLg = loadJson(STORAGE_FONT, false);
    function applyFont() {
      canvas.classList.toggle("font-lg", !!fontLg);
      fontBtn.textContent = fontLg ? "字号：护眼大字" : "字号：标准";
    }
    applyFont();
    fontBtn.addEventListener("click", () => {
      fontLg = !fontLg;
      saveJson(STORAGE_FONT, fontLg);
      applyFont();
    });

    document.getElementById("refreshLocalBtn").addEventListener("click", refreshLocalFromApi);

    window.addEventListener("scroll", () => {
      const docH = document.documentElement.scrollHeight - window.innerHeight;
      const pct = docH > 0 ? Math.min(100, (window.scrollY / docH) * 100) : 0;
      document.getElementById("readingProgress").style.width = pct.toFixed(1) + "%";
    });

    updateSidebarStats();
    renderCurrentView();
    if (location.protocol === "http:" || location.protocol === "https:") {
      refreshAudioManifest();
      if (isLocalHost) setInterval(refreshLocalFromApi, 25000);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
