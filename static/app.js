/* Modify Video 前端逻辑 */
"use strict";

const $ = (s) => document.querySelector(s);
const el = {
  envBadge: $("#envBadge"),
  empty: $("#empty"), player: $("#player"),
  btnPick: $("#btnPick"), btnLoad: $("#btnLoad"), pathInput: $("#pathInput"),
  video: $("#video"), gifView: $("#gifView"), meta: $("#meta"),
  tl: $("#tl"), sel: $("#sel"), dimL: $("#dimL"), dimR: $("#dimR"),
  hA: $("#hA"), hB: $("#hB"), ph: $("#ph"), ruler: $("#ruler"), film: $("#film"),
  tA: $("#tA"), tB: $("#tB"), tCur: $("#tCur"), selLabel: $("#selLabel"),
  btnPlay: $("#btnPlay"), icPlay: $("#icPlay"), icPause: $("#icPause"), playLabel: $("#playLabel"),
  btnSetIn: $("#btnSetIn"), btnSetOut: $("#btnSetOut"), btnReset: $("#btnReset"),
  chkLoop: $("#chkLoop"), btnChange: $("#btnChange"),
  fmtSeg: $("#fmtSeg"), fmtNote: $("#fmtNote"), srcHint: $("#srcHint"),
  gifOpts: $("#gifOpts"), gifFps: $("#gifFps"), gifFpsVal: $("#gifFpsVal"), gifWidth: $("#gifWidth"),
  speed: $("#speed"), speedVal: $("#speedVal"), speedChips: $("#speedChips"),
  btnExport: $("#btnExport"), enhanceChips: $("#enhanceChips"), outName: $("#outName"),
  prog: $("#prog"), progBar: $("#progBar"), progText: $("#progText"), btnCancel: $("#btnCancel"),
  result: $("#result"), okLineText: $("#okLineText"), outPath: $("#outPath"),
  btnReveal: $("#btnReveal"), btnPreviewOut: $("#btnPreviewOut"), btnBackEdit: $("#btnBackEdit"),
  btnUpdate: $("#btnUpdate"), updatePanel: $("#updatePanel"),
  tabEdit: $("#tabEdit"), tabCompress: $("#tabCompress"), tabMerge: $("#tabMerge"),
  editorExtras: $("#editorExtras"), editPanel: $("#editPanel"), compressPanel: $("#compressPanel"),
  strengthChips: $("#strengthChips"), cmpRes: $("#cmpRes"), cmpFmtSeg: $("#cmpFmtSeg"),
  cmpEnhanceChips: $("#cmpEnhanceChips"), imgEnhanceChips: $("#imgEnhanceChips"), cmpName: $("#cmpName"),
  vidCmpFields: $("#vidCmpFields"), imgCmpFields: $("#imgCmpFields"),
  imgFmtSeg: $("#imgFmtSeg"), imgQuality: $("#imgQuality"), imgQVal: $("#imgQVal"), imgWidth: $("#imgWidth"),
  btnCompress: $("#btnCompress"),
  cmpProg: $("#cmpProg"), cmpBar: $("#cmpBar"), cmpText: $("#cmpText"), cmpCancel: $("#cmpCancel"),
  cmpResult: $("#cmpResult"), cmpOkText: $("#cmpOkText"), cmpSize: $("#cmpSize"),
  cmpReveal: $("#cmpReveal"), cmpPreview: $("#cmpPreview"),
  mergeUI: $("#mergeUI"), mergeList: $("#mergeList"), mergeEmpty: $("#mergeEmpty"),
  pvVideo: $("#pvVideo"), pvBadge: $("#pvBadge"), pvEmpty: $("#pvEmpty"),
  btnPreviewMerge: $("#btnPreviewMerge"), pvHint: $("#pvHint"),
  btnMergeAdd: $("#btnMergeAdd"), btnMergeClear: $("#btnMergeClear"), mergeSummary: $("#mergeSummary"),
  mergePanel: $("#mergePanel"), mergeFmtSeg: $("#mergeFmtSeg"), mergeName: $("#mergeName"),
  btnMerge: $("#btnMerge"),
  mergeProg: $("#mergeProg"), mergeBar: $("#mergeBar"), mergeText: $("#mergeText"), mergeCancel: $("#mergeCancel"),
  mergeResult: $("#mergeResult"), mergeOkText: $("#mergeOkText"), mergeOut: $("#mergeOut"),
  mergeReveal: $("#mergeReveal"), mergePreview: $("#mergePreview"),
  dropOverlay: $("#dropOverlay"), toast: $("#toast"),
};

const state = {
  path: null,
  info: null,
  duration: 0,
  selA: 0,
  selB: 0,
  format: "mp4",
  speed: 1,
  exporting: false,
  outputPath: null,
  pollTimer: null,
  prevPath: null,
  previewPending: false,
  videoMode: "video",
  pendingDuration: 0,
  mode: "edit",
  kind: "video",
  fileLoaded: false,
  mergeItems: [],
  merging: false,
  mergeOutput: null,
  mergeTimer: null,
  compressing: false,
  cmpOutput: null,
  cmpOriginalSize: 0,
  cmpTimer: null,
};

/* ---------------- 工具函数 ---------------- */
function fmtTime(t) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(1).padStart(4, "0")}`;
}
function fmtSize(n) {
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + " GB";
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + " MB";
  return (n / 1024).toFixed(0) + " KB";
}
let toastTimer = null;
function toast(msg, isErr = false) {
  el.toast.textContent = msg;
  el.toast.className = isErr ? "err show" : "show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.className = ""; }, isErr ? 5000 : 2600);
}
async function postJSON(url, data) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `请求失败 (${r.status})`);
  return j;
}

/* ---------------- 环境检查 ---------------- */
(async () => {
  try {
    const j = await (await fetch("/api/env")).json();
    if (j.ffmpeg) {
      el.envBadge.textContent = "FFmpeg 已就绪";
      el.envBadge.className = "env ok";
    } else {
      el.envBadge.textContent = "未找到 FFmpeg，无法导出";
      el.envBadge.className = "env bad";
    }
  } catch {
    el.envBadge.textContent = "后端连接失败";
    el.envBadge.className = "env bad";
  }
})();

/* ---------------- 文件载入 ---------------- */
function setFile(path, info, fromPreview = false) {
  state.path = path;
  state.info = info;
  state.outputPath = null;
  el.empty.hidden = true;
  el.player.hidden = false;
  el.btnExport.disabled = false;
  state.fileLoaded = true;

  // GIF 结果用 <img> 预览（浏览器 <video> 无法播放 GIF）；
  // 视频文件交给 <video>，加载失败时回退到 ffprobe 的时长刷新时间轴
  const ext = (path.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  state.kind = ["jpg", "jpeg", "png", "webp", "bmp"].includes(ext) ? "image" : "video";
  state.videoMode = ext === "gif" || state.kind === "image" ? "img" : "video";
  if (state.videoMode === "img") {
    el.video.hidden = true;
    el.video.removeAttribute("src");
    el.video.load();
    el.gifView.src = "/media?path=" + encodeURIComponent(path);
    el.gifView.hidden = false;
    applyDuration(info.duration || 0);
  } else {
    el.gifView.hidden = true;
    el.gifView.removeAttribute("src");
    el.video.hidden = false;
    state.pendingDuration = info.duration || 0;
    el.video.src = "/media?path=" + encodeURIComponent(path);
  }

  if (info.thumb) {
    el.film.style.backgroundImage = `url("${info.thumb}")`;
    el.film.classList.remove("no-thumb");
  } else {
    el.film.style.backgroundImage = "";
    el.film.classList.add("no-thumb");
  }
  el.meta.textContent =
    `${info.name} · ${info.width || "?"}×${info.height || "?"} · ${fmtSize(info.size)}` +
    (info.kind === "image" ? " · 图片" : (info.hasAudio ? "" : " · 无音轨"));
  el.tabEdit.disabled = state.kind === "image";
  const isGifSource = state.kind === "video" && ext === "gif";
  el.srcHint.hidden = !isGifSource;
  if (isGifSource) {
    el.srcHint.textContent = "当前为 GIF：选择 MP4 / WebM 即可转换为视频，剪辑和变速同样适用";
  }
  el.vidCmpFields.hidden = state.kind !== "video";
  el.imgCmpFields.hidden = state.kind !== "image";
  el.btnCompress.disabled = false;
  if (state.kind === "image") setMode("compress");

  if (fromPreview) {
    el.result.hidden = false;
    el.okLineText.textContent = "正在预览导出结果";
    el.outPath.textContent = path;
    el.btnBackEdit.textContent = state.kind === "image" ? "返回原文件" : "返回编辑原视频";
    el.btnBackEdit.hidden = !state.prevPath;
  } else {
    el.result.hidden = true;
    state.prevPath = null;
    el.btnBackEdit.hidden = true;
  }
  el.cmpResult.hidden = true;
  state.cmpOutput = null;
}

function applyDuration(d) {
  if (!d || !isFinite(d) || d <= 0) return;
  state.duration = d;
  state.selA = 0;
  state.selB = d;
  el.video.playbackRate = state.speed;
  renderTL();
  renderRuler();
  updateSelLabel();
  if (state.previewPending) {
    state.previewPending = false;
    if (state.videoMode === "img") {
      el.okLineText.textContent = "正在预览导出结果（GIF 循环动图）";
    } else {
      el.video.currentTime = state.selA;
      const p = el.video.play();
      if (p && p.catch) p.catch(() => {});
      el.okLineText.textContent = "正在预览导出结果（播放中，可拖动时间轴检查）";
    }
  }
}

async function loadPath(path, fromPreview = false) {
  if (!path) return;
  try {
    const j = await postJSON("/api/load", { path });
    setFile(j.path, j.info, fromPreview);
  } catch (e) {
    toast(e.message, true);
  }
}

el.btnPick.addEventListener("click", async () => {
  try {
    const r = await fetch("/api/pick", { method: "POST" });
    const j = await r.json();
    if (j.error) {
      toast(j.error, true);
      el.pathInput.focus();
      return;
    }
    if (j.path) setFile(j.path, j.info);
  } catch (e) {
    toast(e.message, true);
  }
});
el.btnLoad.addEventListener("click", () => loadPath(el.pathInput.value.trim()));
el.pathInput.addEventListener("keydown", (e) => { if (e.key === "Enter") loadPath(el.pathInput.value.trim()); });
el.btnChange.addEventListener("click", () => {
  el.video.pause();
  el.video.removeAttribute("src");
  el.video.load();
  el.gifView.removeAttribute("src");
  el.gifView.hidden = true;
  el.video.hidden = false;
  state.videoMode = "video";
  state.path = null;
  state.fileLoaded = false;
  el.player.hidden = true;
  el.empty.hidden = false;
});

/* 拖放上传 */
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
  dragDepth++;
  el.dropOverlay.hidden = false;
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) el.dropOverlay.hidden = true;
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  el.dropOverlay.hidden = true;
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  if (state.mode === "merge") {
    (async () => {
      let skipped = 0;
      for (const f of files) {
        try {
          const j = await uploadRaw(f);
          if (j.info.kind === "video" && j.info.duration > 0) {
            state.mergeItems.push({ path: j.path, info: j.info });
          } else skipped++;
        } catch { skipped++; }
      }
      if (skipped) toast(`${skipped} 个文件无效，已跳过`, true);
      renderMergeList();
    })();
    return;
  }
  uploadFile(files[0]);
});

function uploadFile(f) {
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/upload");
  el.prog.hidden = false;
  el.progText.textContent = "正在载入文件…";
  el.btnExport.disabled = true;
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) {
      const p = Math.round((e.loaded / e.total) * 100);
      el.progBar.style.width = p + "%";
      el.progText.textContent = `正在载入文件 ${p}%`;
    }
  };
  xhr.onload = () => {
    el.prog.hidden = true;
    el.progBar.style.width = "0%";
    el.btnExport.disabled = false;
    try {
      const j = JSON.parse(xhr.responseText);
      if (xhr.status >= 400 || j.error) return toast(j.error || "上传失败", true);
      setFile(j.path, j.info);
    } catch { toast("上传失败", true); }
  };
  xhr.onerror = () => {
    el.prog.hidden = true;
    el.btnExport.disabled = false;
    toast("上传失败", true);
  };
  const fd = new FormData();
  fd.append("file", f);
  xhr.send(fd);
}

/* ---------------- 预览与时间轴 ---------------- */
el.video.addEventListener("loadedmetadata", () => {
  const d = isFinite(el.video.duration) && el.video.duration > 0 ? el.video.duration : state.pendingDuration;
  applyDuration(d);
});
el.video.addEventListener("error", () => {
  if (state.videoMode === "video" && state.pendingDuration) {
    applyDuration(state.pendingDuration);
    if (state.previewPending) {
      state.previewPending = false;
      toast("该格式浏览器无法直接预览，时间轴已按导出文件刷新", true);
    }
  }
});
el.video.addEventListener("timeupdate", () => {
  el.tCur.textContent = fmtTime(el.video.currentTime);
  el.ph.style.left = pct(el.video.currentTime) + "%";
  if (!el.video.paused && el.video.currentTime >= state.selB - 0.02) {
    if (el.chkLoop.checked && state.selB - state.selA > 0.1) {
      el.video.currentTime = state.selA;
    } else {
      el.video.pause();
    }
  }
});
el.video.addEventListener("play", () => setPlayIcon(true));
el.video.addEventListener("pause", () => setPlayIcon(false));
el.video.addEventListener("ended", () => {
  if (el.chkLoop.checked && state.selB - state.selA > 0.1) {
    el.video.currentTime = state.selA;
    const p = el.video.play();
    if (p && p.catch) p.catch(() => {});
  }
});

function setPlayIcon(playing) {
  el.icPlay.style.display = playing ? "none" : "";
  el.icPause.style.display = playing ? "" : "none";
  el.playLabel.textContent = playing ? "暂停" : "播放";
}

function pct(t) { return state.duration ? (t / state.duration) * 100 : 0; }

function fmtRuler(t) {
  t = Math.round(t * 10) / 10;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  if (m > 0) return `${m}:${String(Math.round(s)).padStart(2, "0")}`;
  return Number.isInteger(s) ? `${s}s` : `${s.toFixed(1)}s`;
}

function renderRuler() {
  el.ruler.innerHTML = "";
  const dur = state.duration;
  if (!dur) return;
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];
  const step = steps.find((s) => dur / s <= 8) || 3600;
  for (let t = 0; t <= dur + 1e-6; t += step) {
    const pos = pct(t);
    const tick = document.createElement("div");
    tick.className = "tl-tick";
    tick.style.left = pos + "%";
    const lab = document.createElement("span");
    lab.className = "tl-tick-label";
    lab.textContent = fmtRuler(t);
    if (pos < 2) lab.style.transform = "translateX(0)";
    else if (pos > 98) lab.style.transform = "translateX(-100%)";
    tick.appendChild(lab);
    el.ruler.appendChild(tick);
  }
}

function renderTL() {
  const a = pct(state.selA), b = pct(state.selB);
  el.sel.style.left = a + "%";
  el.sel.style.width = (b - a) + "%";
  el.dimL.style.left = "0%";
  el.dimL.style.width = a + "%";
  el.dimR.style.left = b + "%";
  el.dimR.style.width = (100 - b) + "%";
  el.hA.style.left = a + "%";
  el.hB.style.left = b + "%";
  el.tA.textContent = fmtTime(state.selA);
  el.tB.textContent = fmtTime(state.selB);
  updateSelLabel();
}
function updateSelLabel() {
  el.selLabel.textContent = `已选 ${fmtTime(state.selA)} – ${fmtTime(state.selB)}（${(state.selB - state.selA).toFixed(1)} 秒）`;
}
function clampSel() {
  state.selA = Math.max(0, Math.min(state.selA, state.selB - 0.05));
  state.selB = Math.min(state.duration, Math.max(state.selB, state.selA + 0.05));
}

el.btnPlay.addEventListener("click", () => {
  if (state.videoMode === "img") return;
  if (el.video.paused) {
    if (el.video.currentTime >= state.selB - 0.05 || el.video.currentTime < state.selA) {
      el.video.currentTime = state.selA;
    }
    el.video.play();
  } else {
    el.video.pause();
  }
});
el.btnSetIn.addEventListener("click", () => {
  state.selA = Math.min(el.video.currentTime, state.selB - 0.05);
  clampSel(); renderTL();
});
el.btnSetOut.addEventListener("click", () => {
  state.selB = Math.max(el.video.currentTime, state.selA + 0.05);
  clampSel(); renderTL();
});
el.btnReset.addEventListener("click", () => {
  state.selA = 0;
  state.selB = state.duration;
  renderTL();
});

/* 时间轴拖拽 */
function tlPos(e) {
  const rect = el.tl.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  return ratio * state.duration;
}
function scrubTo(t) {
  el.video.currentTime = t;
  el.tCur.textContent = fmtTime(t);
  el.ph.style.left = pct(t) + "%";
}
function startHandleDrag(handle, onMove) {
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    handle.classList.add("dragging");
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      // 仅按住左键时拖动；pointercancel/pointerup 兜底卸载，避免悬停误触发
      if (!(ev.buttons & 1)) return;
      onMove(tlPos(ev));
    };
    const up = () => {
      handle.classList.remove("dragging");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
}
startHandleDrag(el.hA, (t) => {
  state.selA = Math.min(t, state.selB - 0.05);
  clampSel(); renderTL(); scrubTo(state.selA);
});
startHandleDrag(el.hB, (t) => {
  state.selB = Math.max(t, state.selA + 0.05);
  clampSel(); renderTL(); scrubTo(state.selB);
});
el.tl.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  el.tl.setPointerCapture(e.pointerId);
  scrubTo(tlPos(e));
  const move = (ev) => {
    if (!(ev.buttons & 1)) return;
    scrubTo(tlPos(ev));
  };
  const up = () => {
    el.tl.removeEventListener("pointermove", move);
    el.tl.removeEventListener("pointerup", up);
    el.tl.removeEventListener("pointercancel", up);
  };
  el.tl.addEventListener("pointermove", move);
  el.tl.addEventListener("pointerup", up);
  el.tl.addEventListener("pointercancel", up);
});

/* ---------------- 导出设置 ---------------- */
const FORMAT_NOTES = {
  mp4: "画质与原片一致时将直接流复制，速度极快",
  webm: "VP9 编码，体积小、网页友好",
  gif: "动图导出，自动生成优化调色板",
  mkv: "Matroska 容器，兼容多种编码",
  avi: "传统格式，兼容老设备",
  mov: "QuickTime 容器，适合苹果生态",
};
el.fmtSeg.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-fmt]");
  if (!btn) return;
  el.fmtSeg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
  state.format = btn.dataset.fmt;
  el.fmtNote.textContent = FORMAT_NOTES[state.format] || "";
  el.gifOpts.hidden = state.format !== "gif";
});
el.gifFps.addEventListener("input", () => { el.gifFpsVal.textContent = el.gifFps.value; });

function setSpeed(v) {
  state.speed = Math.min(4, Math.max(0.25, v));
  el.speed.value = state.speed;
  el.speedVal.textContent = state.speed.toFixed(2) + "×";
  el.video.playbackRate = state.speed;
  el.speedChips.querySelectorAll("button").forEach((b) =>
    b.classList.toggle("active", Math.abs(parseFloat(b.dataset.speed) - state.speed) < 0.001));
  paintRange(el.speed);
}
el.speed.addEventListener("input", () => setSpeed(parseFloat(el.speed.value)));
el.speedChips.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-speed]");
  if (btn) setSpeed(parseFloat(btn.dataset.speed));
});
function paintRange(input) {
  const min = parseFloat(input.min), max = parseFloat(input.max);
  input.style.setProperty("--fill", ((input.value - min) / (max - min)) * 100 + "%");
}
paintRange(el.speed);
paintRange(el.gifFps);
el.gifFps.addEventListener("input", () => paintRange(el.gifFps));

/* ---------------- 导出流程 ---------------- */
el.btnExport.addEventListener("click", async () => {
  if (!state.path || state.exporting) return;
  if (state.selB - state.selA < 0.05) return toast("所选时间范围太短", true);
  state.exporting = true;
  el.btnExport.disabled = true;
  el.btnCompress.disabled = true;
  el.btnMerge.disabled = true;
  el.result.hidden = true;
  el.prog.hidden = false;
  el.progBar.style.width = "0%";
  el.progText.textContent = "正在处理…";
  try {
    await postJSON("/api/export", {
      path: state.path,
      start: state.selA,
      end: state.selB,
      speed: state.speed,
      format: state.format,
      gifFps: parseInt(el.gifFps.value, 10),
      gifWidth: parseInt(el.gifWidth.value, 10),
      enhance: chipValue(el.enhanceChips, "data-enhance"),
      outputName: el.outName.value.trim(),
    });
    pollStatus();
  } catch (e) {
    state.exporting = false;
    el.btnExport.disabled = false;
    el.btnCompress.disabled = false;
    el.btnMerge.disabled = false;
    el.prog.hidden = true;
    toast(e.message, true);
  }
});

function pollStatus() {
  clearTimeout(state.pollTimer);
  state.pollTimer = setTimeout(async () => {
    try {
      const j = await (await fetch("/api/status")).json();
      if (j.running) {
        el.progBar.style.width = (j.progress || 0) + "%";
        el.progText.textContent = `正在处理 ${j.progress || 0}%`;
        pollStatus();
        return;
      }
      el.prog.hidden = true;
      el.progBar.style.width = "0%";
      state.exporting = false;
      el.btnExport.disabled = false;
      el.btnCompress.disabled = false;
      el.btnMerge.disabled = false;
      if (j.output) {
        state.outputPath = j.output;
        el.outPath.textContent = j.output;
        el.result.hidden = false;
        toast("导出完成 🎉");
      } else if (j.error) {
        toast(`导出失败：${j.error}`, true);
      }
    } catch {
      pollStatus();
    }
  }, 400);
}

el.btnCancel.addEventListener("click", async () => {
  try { await postJSON("/api/cancel"); } catch {}
  el.prog.hidden = true;
  state.exporting = false;
  el.btnExport.disabled = false;
  el.btnCompress.disabled = false;
  el.btnMerge.disabled = false;
  toast("已取消导出");
});

el.btnReveal.addEventListener("click", async () => {
  if (!state.outputPath) return;
  try { await postJSON("/api/reveal", { path: state.outputPath }); } catch (e) { toast(e.message, true); }
});

el.btnPreviewOut.addEventListener("click", () => {
  if (!state.outputPath) return;
  state.prevPath = state.path;
  state.previewPending = true;
  toast("正在载入导出结果…");
  loadPath(state.outputPath, true);
});

el.btnBackEdit.addEventListener("click", () => {
  if (!state.prevPath) return;
  loadPath(state.prevPath);
});

/* ---------------- 检查更新 ---------------- */
const UP = { open: false, data: null, busy: false };

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cleanNotes = (s) => String(s || "")
  .replace(/\r/g, "").replace(/^#+\s*/gm, "").replace(/\*\*/g, "").replace(/`/g, "").trim();
const fmtMB = (n) => (n / 1048576).toFixed(0) + " MB";

el.btnUpdate.addEventListener("click", () => {
  UP.open = !UP.open;
  el.updatePanel.hidden = !UP.open;
  if (UP.open) {
    if (!UP.data && !UP.busy) runCheck();
    else renderUpdate();
  }
});

document.addEventListener("click", (e) => {
  if (!UP.open) return;
  if (el.updatePanel.contains(e.target) || el.btnUpdate.contains(e.target)) return;
  UP.open = false;
  el.updatePanel.hidden = true;
});

function runCheck() {
  UP.busy = true;
  renderUpdate({ phase: "checking" });
  fetch("/api/update/check")
    .then((r) => r.json())
    .then((j) => { UP.busy = false; UP.data = j; renderUpdate(); })
    .catch((e) => { UP.busy = false; renderUpdate({ phase: "error", message: e.message }); });
}

function updateHead(title) {
  return `<div class="update-head"><span>${title}</span>
    <button class="update-close" id="updClose" title="关闭">✕</button></div>`;
}

function renderUpdate(o = {}) {
  const p = el.updatePanel;
  if (o.phase === "checking") {
    p.innerHTML = updateHead("检查更新") + `<div class="update-ver">正在连接 GitHub…</div>`;
  } else if (o.phase === "error" || (UP.data && UP.data.error)) {
    const msg = esc(o.message || (UP.data && UP.data.error) || "未知错误");
    p.innerHTML = updateHead("检查更新") +
      `<div class="update-ver">检查失败：${msg}</div>
       <div class="update-actions"><button id="updRetry" class="btn">重试</button></div>`;
  } else {
    const d = UP.data;
    const verLine = d.updateAvailable
      ? `发现新版本 <b>${esc(d.latest)}</b>（当前 v${esc(d.current)}）`
      : `已是最新版本 v${esc(d.current)}`;
    let html = updateHead(d.updateAvailable ? "发现更新" : "检查更新") +
      `<div class="update-ver">${verLine}</div>`;
    if (d.updateAvailable && d.notes) {
      html += `<div class="update-notes">${esc(cleanNotes(d.notes))}</div>`;
    }
    const acts = [];
    if (d.updateAvailable) {
      const label = d.mode === "exe" ? "一键更新（自动下载安装并重启）"
        : d.mode === "system" ? "一键更新（自动下载安装并重启）"
        : "一键更新（同步代码并自动重启）";
      acts.push(`<button id="updGo" class="btn primary">${label}</button>`);
    } else if (d.mode === "source") {
      acts.push(`<button id="updGo" class="btn">同步代码（git pull）</button>`);
    }
    if (d.url) acts.push(`<button id="updPage" class="btn ghost">打开发布页</button>`);
    html += `<div class="update-actions">${acts.join("")}</div><div id="updMsg"></div>`;
    p.innerHTML = html;
  }

  const q = (s) => p.querySelector(s);
  const close = q("#updClose");
  if (close) close.addEventListener("click", () => { UP.open = false; el.updatePanel.hidden = true; });
  const retry = q("#updRetry");
  if (retry) retry.addEventListener("click", runCheck);

  const go = q("#updGo");
  if (go) go.addEventListener("click", async () => {
    if (UP.busy) return;
    UP.busy = true;
    go.disabled = true;
    go.textContent = "正在下载并安装…（请保持网络畅通，可能需要几分钟）";
    const msg = q("#updMsg");
    try {
      const j = await postJSON("/api/update/install");
      UP.busy = false;
      if (j.ok) {
        msg.innerHTML = `<p class="hint">${esc(j.message)}</p>`;
        go.textContent = j.stage === "installing" ? "安装中，完成后将自动重启…" : "即将自动重启…";
        toast(j.message);
      } else if (j.needsManual) {
        msg.innerHTML = `<div class="update-cmd"><span></span>
          <button id="updCopy" class="btn">复制命令</button></div>
          <p class="hint">${esc(j.message)}</p>`;
        const span = msg.querySelector(".update-cmd span");
        if (span) span.textContent = j.command;
        const cp = q("#updCopy");
        if (cp) cp.addEventListener("click", () => {
          navigator.clipboard.writeText(j.command).then(() => toast("已复制"));
        });
        go.disabled = false;
        go.textContent = "一键更新";
      } else {
        msg.innerHTML = `<p class="hint">${esc(j.message || "无需更新")}</p>`;
        go.disabled = false;
        go.textContent = "一键更新";
      }
    } catch (e) {
      UP.busy = false;
      msg.innerHTML = `<p class="hint">${esc(e.message)}</p>`;
      go.disabled = false;
      go.textContent = "一键更新";
    }
  });

  const page = q("#updPage");
  if (page) page.addEventListener("click", () => {
    const d = UP.data;
    if (d && d.url) window.open(d.url, "_blank");
  });
}

/* ---------------- 模式切换 ---------------- */
function setMode(mode) {
  if (mode === "edit" && state.kind === "image") return;
  if (state.mode === mode) return;
  state.mode = mode;
  el.video.pause();
  stopPreview();
  el.tabEdit.classList.toggle("active", mode === "edit");
  el.tabCompress.classList.toggle("active", mode === "compress");
  el.tabMerge.classList.toggle("active", mode === "merge");
  el.editorExtras.hidden = mode !== "edit";
  el.editPanel.hidden = mode !== "edit";
  el.compressPanel.hidden = mode !== "compress";
  el.mergePanel.hidden = mode !== "merge";
  el.mergeUI.hidden = mode !== "merge";
  el.player.hidden = mode === "merge" || !state.fileLoaded;
  el.empty.hidden = state.fileLoaded || mode === "merge";
}
el.tabEdit.addEventListener("click", () => setMode("edit"));
el.tabCompress.addEventListener("click", () => setMode("compress"));

/* ---------------- 压缩流程 ---------------- */
function bindChips(root, attr) {
  root.addEventListener("click", (e) => {
    const b = e.target.closest(`button[${attr}]`);
    if (!b) return;
    root.querySelectorAll(`button[${attr}]`).forEach((x) => x.classList.toggle("active", x === b));
  });
}
function chipValue(root, attr) {
  return root.querySelector(`button[${attr}].active`)?.dataset[attr.slice(6).replace(/-([a-z])/g, (m, c) => c.toUpperCase())];
}
bindChips(el.strengthChips, "data-strength");
bindChips(el.enhanceChips, "data-enhance");
bindChips(el.cmpEnhanceChips, "data-enhance");
bindChips(el.imgEnhanceChips, "data-enhance");
el.cmpFmtSeg.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-fmt]");
  if (!b) return;
  el.cmpFmtSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
});
el.imgFmtSeg.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-fmt]");
  if (!b) return;
  el.imgFmtSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
  el.imgQuality.disabled = b.dataset.fmt === "png";
});
el.imgQuality.addEventListener("input", () => {
  el.imgQVal.textContent = el.imgQuality.value;
  paintRange(el.imgQuality);
});
paintRange(el.imgQuality);

el.btnCompress.addEventListener("click", async () => {
  if (!state.path || state.compressing || state.exporting) return;
  const isImg = state.kind === "image";
  const body = { path: state.path };
  if (isImg) {
    body.fmt = el.imgFmtSeg.querySelector("button.active").dataset.fmt;
    body.imgQuality = parseInt(el.imgQuality.value, 10);
    body.imgWidth = parseInt(el.imgWidth.value, 10);
    body.enhance = chipValue(el.imgEnhanceChips, "data-enhance");
  } else {
    body.fmt = el.cmpFmtSeg.querySelector("button.active").dataset.fmt;
    body.strength = el.strengthChips.querySelector("button.active").dataset.strength;
    body.res = parseInt(el.cmpRes.value, 10);
    body.enhance = chipValue(el.cmpEnhanceChips, "data-enhance");
  }
  body.outputName = el.cmpName.value.trim();
  state.compressing = true;
  state.cmpOriginalSize = state.info?.size || 0;
  el.btnCompress.disabled = true;
  el.btnExport.disabled = true;
  el.btnMerge.disabled = true;
  el.cmpResult.hidden = true;
  el.cmpProg.hidden = false;
  el.cmpBar.style.width = "0%";
  el.cmpText.textContent = "正在压缩…";
  try {
    await postJSON("/api/compress", body);
    pollCompress();
  } catch (e) {
    state.compressing = false;
    el.btnCompress.disabled = false;
    el.btnExport.disabled = false;
    el.btnMerge.disabled = false;
    el.cmpProg.hidden = true;
    toast(e.message, true);
  }
});

function pollCompress() {
  clearTimeout(state.cmpTimer);
  state.cmpTimer = setTimeout(async () => {
    try {
      const j = await (await fetch("/api/status")).json();
      if (j.running) {
        el.cmpBar.style.width = (j.progress || 0) + "%";
        el.cmpText.textContent = `正在压缩 ${j.progress || 0}%`;
        pollCompress();
        return;
      }
      el.cmpProg.hidden = true;
      el.cmpBar.style.width = "0%";
      state.compressing = false;
      el.btnCompress.disabled = false;
      el.btnExport.disabled = false;
      el.btnMerge.disabled = false;
      if (j.output) {
        state.cmpOutput = j.output;
        el.cmpResult.hidden = false;
        el.cmpOkText.textContent = "压缩完成";
        el.cmpSize.textContent = "统计中…";
        try {
          const info = (await postJSON("/api/load", { path: j.output })).info;
          const a = state.cmpOriginalSize, b = info.size;
          if (a > 0) {
            el.cmpSize.textContent = b < a
              ? `${fmtSize(a)} → ${fmtSize(b)}（缩小 ${Math.round((1 - b / a) * 100)}%）`
              : `${fmtSize(a)} → ${fmtSize(b)}（体积未减小，可尝试更高强度或更换格式）`;
          } else {
            el.cmpSize.textContent = fmtSize(b);
          }
        } catch {
          el.cmpSize.textContent = j.output;
        }
        toast("压缩完成 🎉");
      } else if (j.error) {
        toast(`压缩失败：${j.error}`, true);
      }
    } catch {
      pollCompress();
    }
  }, 400);
}

el.cmpCancel.addEventListener("click", async () => {
  try { await postJSON("/api/cancel"); } catch {}
  el.cmpProg.hidden = true;
  state.compressing = false;
  el.btnCompress.disabled = false;
  el.btnExport.disabled = false;
  el.btnMerge.disabled = false;
  toast("已取消压缩");
});

el.cmpReveal.addEventListener("click", async () => {
  if (!state.cmpOutput) return;
  try { await postJSON("/api/reveal", { path: state.cmpOutput }); } catch (e) { toast(e.message, true); }
});

el.cmpPreview.addEventListener("click", () => {
  if (!state.cmpOutput) return;
  state.prevPath = state.path;
  state.previewPending = true;
  toast("正在载入压缩结果…");
  loadPath(state.cmpOutput, true);
});

/* ---------------- 合并模式 ---------------- */
function renderMergeList() {
  stopPreview();
  el.mergeEmpty.hidden = state.mergeItems.length > 0;
  el.pvEmpty.hidden = state.mergeItems.length > 0;
  el.mergeList.innerHTML = "";
  state.mergeItems.forEach((it, i) => {
    const card = document.createElement("div");
    card.className = "mcard";
    card.title = "点击从该片段开始预览合并效果";
    card.innerHTML = `
      <div class="tlm compact">
        <div class="tlm-track">
          <div class="tlm-film"></div>
          <div class="tlm-dim l"></div>
          <div class="tlm-sel"></div>
          <div class="tlm-dim r"></div>
        </div>
        <div class="tlm-h a"></div>
        <div class="tlm-h b"></div>
        <div class="tlm-times">
          <span class="a"></span><span class="sel"></span><span class="b"></span>
        </div>
      </div>
      <div class="mcard-info">
        <span class="m-idx">${i + 1}</span>
        <div class="m-txt">
          <div class="m-name">${esc(it.info.name)}</div>
          <div class="m-sub">${fmtTime(it.a)}–${fmtTime(it.b)} · 保留 ${(it.b - it.a).toFixed(1)} 秒</div>
        </div>
      </div>
      <div class="m-ops">
        <button data-op="up" title="上移" ${i === 0 ? "disabled" : ""}>↑</button>
        <button data-op="down" title="下移" ${i === state.mergeItems.length - 1 ? "disabled" : ""}>↓</button>
        <button data-op="rm" title="移除" class="m-remove">✕</button>
      </div>`;
    el.mergeList.appendChild(card);
    if (it.info.thumb) card.querySelector(".tlm-film").style.backgroundImage = `url("${it.info.thumb}")`;
    else card.querySelector(".tlm-film").classList.add("no-thumb");
    card.querySelectorAll(".m-ops button").forEach((b) => {
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (state.merging) return;
        const arr = state.mergeItems;
        if (b.dataset.op === "up" && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
        else if (b.dataset.op === "down" && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
        else if (b.dataset.op === "rm") arr.splice(i, 1);
        else return;
        renderMergeList();
      });
    });
    makeMiniTL(card.querySelector(".tlm"), it, updateMergeSummary);
    card.addEventListener("click", (ev) => {
      if (ev.target.closest(".tlm") || ev.target.closest(".m-ops")) return;
      startPreviewFrom(i);
    });
  });
  updateMergeSummary();
  el.btnPreviewMerge.disabled = state.mergeItems.length === 0;
  el.btnMerge.disabled = state.mergeItems.length < 2 || state.merging;
}

function makeMiniTL(container, item, onChange) {
  const dur = item.info.duration;
  const track = container.querySelector(".tlm-track");
  const film = container.querySelector(".tlm-film");
  const sel = container.querySelector(".tlm-sel");
  const dimL = container.querySelector(".tlm-dim.l");
  const dimR = container.querySelector(".tlm-dim.r");
  const hA = container.querySelector(".tlm-h.a");
  const hB = container.querySelector(".tlm-h.b");
  const tA = container.querySelector(".tlm-times .a");
  const tSel = container.querySelector(".tlm-times .sel");
  const tB = container.querySelector(".tlm-times .b");
  if (item.info.thumb) film.style.backgroundImage = `url("${item.info.thumb}")`;

  const pct = (t) => dur ? (t / dur) * 100 : 0;
  const pos = (e) => {
    const r = track.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * dur;
  };
  const clamp = (t, which) => {
    t = Math.min(dur - 0.1, Math.max(0.1, t));
    return which === "a" ? Math.min(t, item.b - 0.1) : Math.max(t, item.a + 0.1);
  };
  function render() {
    const a = pct(item.a), b = pct(item.b);
    sel.style.left = a + "%";
    sel.style.width = (b - a) + "%";
    dimL.style.width = a + "%";
    dimR.style.left = b + "%";
    dimR.style.width = (100 - b) + "%";
    hA.style.left = a + "%";
    hB.style.left = b + "%";
    tA.textContent = fmtTime(item.a);
    tB.textContent = fmtTime(item.b);
    tSel.textContent = `保留 ${(item.b - item.a).toFixed(1)} 秒`;
  }
  function setPoint(which, t) {
    if (which === "a") item.a = clamp(t, "a");
    else item.b = clamp(t, "b");
    render();
    if (onChange) onChange();
  }
  function drag(handle, which) {
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add("dragging");
      const move = (ev) => {
        if (!(ev.buttons & 1)) return;
        setPoint(which, pos(ev));
      };
      const up = () => {
        handle.classList.remove("dragging");
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
  }
  drag(hA, "a");
  drag(hB, "b");
  track.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    track.setPointerCapture(e.pointerId);
    const t0 = pos(e);
    const which = Math.abs(t0 - item.a) <= Math.abs(t0 - item.b) ? "a" : "b";
    setPoint(which, t0);
    const move = (ev) => {
      if (!(ev.buttons & 1)) return;
      setPoint(which, pos(ev));
    };
    const up = () => {
      track.removeEventListener("pointermove", move);
      track.removeEventListener("pointerup", up);
      track.removeEventListener("pointercancel", up);
    };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
    track.addEventListener("pointercancel", up);
  });
  render();
}

function updateMergeSummary() {
  const n = state.mergeItems.length;
  if (!n) {
    el.mergeSummary.textContent = "";
    return;
  }
  const totalDur = state.mergeItems.reduce((s, it) => s + (it.b - it.a), 0);
  const totalSize = state.mergeItems.reduce((s, it) => s + (it.info.size || 0), 0);
  el.mergeSummary.textContent = `共 ${n} 个视频 · 合并后约 ${fmtTime(totalDur)} · 输入总大小 ${fmtSize(totalSize)}`;
}

function uploadRaw(file) {
  const fd = new FormData();
  fd.append("file", file);
  return fetch("/api/upload", { method: "POST", body: fd }).then(async (r) => {
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "上传失败");
    return j;
  });
}

async function addMergePaths(paths) {
  let skipped = 0;
  for (const p of paths) {
    try {
      const j = await postJSON("/api/load", { path: p });
      if (j.info.kind === "video" && j.info.duration > 0) {
        state.mergeItems.push({ path: j.path, info: j.info, a: 0, b: j.info.duration });
      } else skipped++;
    } catch { skipped++; }
  }
  if (skipped) toast(`${skipped} 个文件不是有效视频，已跳过`, true);
  el.mergeResult.hidden = true;
  state.mergeOutput = null;
  renderMergeList();
}

function uploadRaw(file) {
  const fd = new FormData();
  fd.append("file", file);
  return fetch("/api/upload", { method: "POST", body: fd }).then(async (r) => {
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "上传失败");
    return j;
  });
}

async function addMergePaths(paths) {
  let skipped = 0;
  for (const p of paths) {
    try {
      const j = await postJSON("/api/load", { path: p });
      if (j.info.kind === "video" && j.info.duration > 0) {
        state.mergeItems.push({ path: j.path, info: j.info });
      } else skipped++;
    } catch { skipped++; }
  }
  if (skipped) toast(`${skipped} 个文件不是有效视频，已跳过`, true);
  el.mergeResult.hidden = true;
  state.mergeOutput = null;
  renderMergeList();
}

/* ---------------- 合并预览：顺序连播所有裁剪片段 ---------------- */
const PV = { playing: false, queue: [], idx: 0 };

function stopPreview() {
  PV.playing = false;
  el.pvVideo.pause();
  el.pvBadge.hidden = true;
  el.btnPreviewMerge.textContent = "▶ 预览合并效果";
  el.pvHint.textContent = "";
}

function playSeg(i) {
  PV.idx = i;
  const seg = PV.queue[i];
  el.pvBadge.hidden = false;
  el.pvBadge.textContent = `合并预览 · 片段 ${i + 1}/${PV.queue.length} · ${seg.name}`;
  el.pvVideo.addEventListener("loadedmetadata", function onMeta() {
    el.pvVideo.removeEventListener("loadedmetadata", onMeta);
    el.pvVideo.currentTime = seg.a;
    const p = el.pvVideo.play();
    if (p && p.catch) p.catch(() => {});
  }, { once: true });
  el.pvVideo.src = "/media?path=" + encodeURIComponent(seg.path);
  el.pvVideo.load();
}

function startPreviewFrom(idx) {
  if (state.merging) return;
  PV.queue = state.mergeItems.map((it) => ({ path: it.path, a: it.a, b: it.b, name: it.info.name }));
  if (!PV.queue.length) return toast("请先添加视频", true);
  PV.playing = true;
  el.pvEmpty.hidden = true;
  el.btnPreviewMerge.textContent = "⏹ 停止预览";
  el.pvHint.textContent = "播放顺序即合并顺序，可在下方卡片拖动胶片条调整各片段的保留区间";
  playSeg(idx);
}

el.btnPreviewMerge.addEventListener("click", () => {
  if (PV.playing) stopPreview();
  else startPreviewFrom(0);
});

el.pvVideo.addEventListener("timeupdate", () => {
  if (!PV.playing) return;
  const seg = PV.queue[PV.idx];
  if (seg && el.pvVideo.currentTime >= seg.b - 0.05) {
    if (PV.idx + 1 < PV.queue.length) playSeg(PV.idx + 1);
    else {
      PV.playing = false;
      el.pvVideo.pause();
      el.pvBadge.hidden = true;
      el.btnPreviewMerge.textContent = "▶ 预览合并效果";
      el.pvHint.textContent = "预览结束";
    }
  }
});

el.pvVideo.addEventListener("error", () => {
  if (PV.playing) {
    PV.playing = false;
    el.pvBadge.hidden = true;
    el.btnPreviewMerge.textContent = "▶ 预览合并效果";
    toast("预览加载失败", true);
  }
});

el.tabMerge.addEventListener("click", () => setMode("merge"));

el.btnMergeAdd.addEventListener("click", async () => {
  if (state.merging) return;
  try {
    const j = await postJSON("/api/pick", { multiple: true });
    const paths = j.paths || [];
    if (!paths.length) return;
    await addMergePaths(paths);
  } catch (e) {
    toast(e.message, true);
  }
});

el.btnMergeClear.addEventListener("click", () => {
  if (state.merging) return;
  state.mergeItems = [];
  renderMergeList();
});

el.mergeList.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-op]");
  if (!b) return;
  const i = parseInt(b.dataset.i, 10);
  const arr = state.mergeItems;
  if (b.dataset.op === "up" && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
  else if (b.dataset.op === "down" && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
  else if (b.dataset.op === "rm") arr.splice(i, 1);
  else return;
  renderMergeList();
});

el.mergeFmtSeg.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-fmt]");
  if (!b) return;
  el.mergeFmtSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
});

el.btnMerge.addEventListener("click", async () => {
  if (state.merging || state.exporting || state.compressing) return;
  if (state.mergeItems.length < 2) return toast("请至少添加两个视频", true);
  state.merging = true;
  el.btnMerge.disabled = true;
  el.btnExport.disabled = true;
  el.btnCompress.disabled = true;
  el.mergeResult.hidden = true;
  el.mergeProg.hidden = false;
  el.mergeBar.style.width = "0%";
  el.mergeText.textContent = "正在合并…";
  try {
    await postJSON("/api/merge", {
      items: state.mergeItems.map((it) => ({ path: it.path, start: it.a, end: it.b })),
      fmt: el.mergeFmtSeg.querySelector("button.active").dataset.fmt,
      outputName: el.mergeName.value.trim(),
    });
    pollMerge();
  } catch (e) {
    state.merging = false;
    el.btnMerge.disabled = false;
    el.btnExport.disabled = false;
    el.btnCompress.disabled = false;
    el.mergeProg.hidden = true;
    toast(e.message, true);
  }
});

function pollMerge() {
  clearTimeout(state.mergeTimer);
  state.mergeTimer = setTimeout(async () => {
    try {
      const j = await (await fetch("/api/status")).json();
      if (j.running) {
        el.mergeBar.style.width = (j.progress || 0) + "%";
        el.mergeText.textContent = `正在合并 ${j.progress || 0}%`;
        pollMerge();
        return;
      }
      el.mergeProg.hidden = true;
      el.mergeBar.style.width = "0%";
      state.merging = false;
      el.btnMerge.disabled = state.mergeItems.length < 2;
      el.btnExport.disabled = false;
      el.btnCompress.disabled = false;
      if (j.output) {
        state.mergeOutput = j.output;
        el.mergeResult.hidden = false;
        el.mergeOut.textContent = j.output;
        try {
          const info = (await postJSON("/api/load", { path: j.output })).info;
          el.mergeOut.textContent = `${info.name} · ${info.width || "?"}×${info.height || "?"} · ${fmtTime(info.duration)} · ${fmtSize(info.size)}`;
        } catch {}
        toast("合并完成 🎉");
      } else if (j.error) {
        toast(`合并失败：${j.error}`, true);
      }
    } catch {
      pollMerge();
    }
  }, 400);
}

el.mergeCancel.addEventListener("click", async () => {
  try { await postJSON("/api/cancel"); } catch {}
  el.mergeProg.hidden = true;
  state.merging = false;
  el.btnMerge.disabled = state.mergeItems.length < 2;
  el.btnExport.disabled = false;
  el.btnCompress.disabled = false;
  toast("已取消合并");
});

el.mergeReveal.addEventListener("click", async () => {
  if (!state.mergeOutput) return;
  try { await postJSON("/api/reveal", { path: state.mergeOutput }); } catch (e) { toast(e.message, true); }
});

el.mergePreview.addEventListener("click", () => {
  if (!state.mergeOutput) return;
  setMode("edit");
  state.prevPath = null;
  state.previewPending = false;
  loadPath(state.mergeOutput);
});
