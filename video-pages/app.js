(function () {
  const fileInput = document.getElementById("fileInput");
  const fileMeta = document.getElementById("fileMeta");
  const setupCard = document.getElementById("setupCard");
  const decodeError = document.getElementById("decodeError");
  const decodeErrorText = document.getElementById("decodeErrorText");
  const sensitivity = document.getElementById("sensitivity");
  const sensValue = document.getElementById("sensValue");
  const fixedMode = document.getElementById("fixedMode");
  const intervalSec = document.getElementById("intervalSec");
  const intervalField = document.getElementById("intervalField");
  const analyzeBtn = document.getElementById("analyzeBtn");
  const cancelBtn = document.getElementById("cancelBtn");
  const reanalyzeBtn = document.getElementById("reanalyzeBtn");
  const progressWrap = document.getElementById("progressWrap");
  const progressBar = document.getElementById("progressBar");
  const progressText = document.getElementById("progressText");
  const reviewCard = document.getElementById("reviewCard");
  const exportCard = document.getElementById("exportCard");
  const reviewSummary = document.getElementById("reviewSummary");
  const pageGrid = document.getElementById("pageGrid");
  const previewVideo = document.getElementById("previewVideo");
  const manualTime = document.getElementById("manualTime");
  const addFrameBtn = document.getElementById("addFrameBtn");
  const cropEnable = document.getElementById("cropEnable");
  const cropStage = document.getElementById("cropStage");
  const cropCanvas = document.getElementById("cropCanvas");
  const prefixInput = document.getElementById("prefixInput");
  const resSelect = document.getElementById("resSelect");
  const qualityInput = document.getElementById("qualityInput");
  const qualityValue = document.getElementById("qualityValue");
  const imgFormat = document.getElementById("imgFormat");
  const sizeEstimate = document.getElementById("sizeEstimate");
  const exportPdfBtn = document.getElementById("exportPdfBtn");
  const exportZipBtn = document.getElementById("exportZipBtn");
  const shareBtn = document.getElementById("shareBtn");
  const exportStatus = document.getElementById("exportStatus");
  const selectAllBtn = document.getElementById("selectAllBtn");
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightboxImg");
  const lightboxCap = document.getElementById("lightboxCap");
  const lightboxClose = document.getElementById("lightboxClose");
  const workVideo = document.getElementById("workVideo");
  const workCanvas = document.getElementById("workCanvas");

  const DECODE_MSG =
    "이 브라우저는 이 영상의 화면을 보여 주지 못했습니다. HEVC, H.265 영상일 수 있습니다. 촬영한 휴대전화의 브라우저에서 다시 시도하거나, 카메라 설정에서 고효율 동영상, HEVC 촬영을 끄고 다시 찍어 보세요.";

  const state = {
    file: null,
    objectUrl: null,
    frames: [],
    pages: [],
    duration: 0,
    srcW: 0,
    srcH: 0,
    cancel: false,
    analyzing: false,
    crop: null,
    drag: null,
    cropPreview: null,
  };

  function show(el) { el.classList.remove("hidden"); }
  function hide(el) { el.classList.add("hidden"); }

  function setProgress(ratio, text) {
    progressBar.style.width = Math.round(clamp(ratio, 0, 1) * 100) + "%";
    progressText.textContent = text;
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function pageNumber(i) {
    return String(i).padStart(2, "0");
  }

  function safePrefix() {
    const raw = (prefixInput.value || "pages").trim() || "pages";
    return raw.replace(/[\\/:*?"<>|]+/g, "_");
  }

  function revokePages() {
    for (const p of state.pages) {
      if (p.thumbUrl) URL.revokeObjectURL(p.thumbUrl);
    }
  }

  function resetVideo(video, url) {
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (url) {
      video.src = url;
    }
  }

  function waitEvent(target, name, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("timeout"));
      }, timeoutMs || 15000);
      function cleanup() {
        clearTimeout(timer);
        target.removeEventListener(name, onOk);
        target.removeEventListener("error", onErr);
      }
      function onOk() { cleanup(); resolve(); }
      function onErr() { cleanup(); reject(new Error("media")); }
      target.addEventListener(name, onOk, { once: true });
      target.addEventListener("error", onErr, { once: true });
    });
  }

  async function loadVideo(video, url) {
    resetVideo(video, url);
    video.muted = true;
    video.playsInline = true;
    await waitEvent(video, "loadedmetadata", 20000);
    if (!video.videoWidth || !video.videoHeight) {
      // Some browsers fire metadata before the picture size is known.
      try { await waitEvent(video, "loadeddata", 8000); } catch (e) {}
    }
    if (!video.videoWidth || !video.videoHeight) {
      throw new Error("no-picture");
    }
    // Force a decoded frame so rotation and picture availability are known.
    try {
      await video.play();
      video.pause();
    } catch (e) {
      // Autoplay can fail; seeking still works for many files.
    }
    if (!video.videoWidth || !video.videoHeight) throw new Error("no-picture");
  }

  function waitForPaintedFrame(video) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = setTimeout(finish, 250);
      if (typeof video.requestVideoFrameCallback === "function") {
        video.requestVideoFrameCallback(() => {
          clearTimeout(timer);
          finish();
        });
      } else {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            clearTimeout(timer);
            finish();
          });
        });
      }
    });
  }

  function seekVideo(video, t) {
    const target = clamp(t, 0, Math.max(0, (video.duration || 0) - 0.001));
    const alreadyThere = Math.abs((video.currentTime || 0) - target) < 0.001 && video.readyState >= 2;
    const seeked = alreadyThere
      ? Promise.resolve()
      : new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            cleanup();
            reject(new Error("seek-timeout"));
          }, 12000);
          function cleanup() {
            clearTimeout(timer);
            video.removeEventListener("seeked", onSeeked);
            video.removeEventListener("error", onErr);
          }
          function onSeeked() { cleanup(); resolve(); }
          function onErr() { cleanup(); reject(new Error("seek")); }
          video.addEventListener("seeked", onSeeked);
          video.addEventListener("error", onErr);
          try {
            video.currentTime = target;
          } catch (e) {
            cleanup();
            reject(e);
          }
        });
    return seeked.then(() => waitForPaintedFrame(video));
  }

  function drawVideo(video, canvas, maxLong) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    let w = vw;
    let h = vh;
    if (maxLong && Math.max(w, h) > maxLong) {
      const s = maxLong / Math.max(w, h);
      w = Math.max(1, Math.round(w * s));
      h = Math.max(1, Math.round(h * s));
    }
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, w, h);
    return { ctx, w, h };
  }

  async function captureThumb(time) {
    await seekVideo(workVideo, time);
    const drawn = drawVideo(workVideo, workCanvas, 480);
    const blob = await new Promise((resolve) => workCanvas.toBlob(resolve, "image/jpeg", 0.72));
    return URL.createObjectURL(blob);
  }

  function includedPages() {
    return state.pages.filter((p) => p.include);
  }

  function renderGrid() {
    pageGrid.innerHTML = "";
    state.pages.forEach((page, idx) => {
      const card = document.createElement("article");
      card.className = "page-card" + (page.include ? "" : " off");
      const img = document.createElement("img");
      img.alt = "페이지 " + (idx + 1);
      img.src = page.thumbUrl || "";
      img.addEventListener("click", () => openLightbox(page, idx));
      const meta = document.createElement("div");
      meta.className = "meta";
      const label = document.createElement("div");
      label.textContent = (idx + 1) + "페이지, " + page.time.toFixed(2) + "초" + (page.manual ? ", 직접 추가" : "");
      const actions = document.createElement("div");
      actions.className = "actions";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.textContent = page.include ? "제외" : "포함";
      toggle.addEventListener("click", () => {
        page.include = !page.include;
        renderGrid();
        updateSummary();
      });
      const zoom = document.createElement("button");
      zoom.type = "button";
      zoom.textContent = "확대";
      zoom.addEventListener("click", () => openLightbox(page, idx));
      const save = document.createElement("button");
      save.type = "button";
      save.textContent = "저장";
      save.addEventListener("click", () => downloadOne(page, idx));
      actions.append(toggle, zoom, save);
      meta.append(label, actions);
      card.append(img, meta);
      pageGrid.appendChild(card);
    });
  }

  function updateSummary() {
    const kept = includedPages().length;
    reviewSummary.textContent = "찾은 페이지 " + state.pages.length + "장, 내보내기 " + kept + "장";
  }

  async function openLightbox(page, idx) {
    show(lightbox);
    lightboxCap.textContent = (idx + 1) + "페이지, " + page.time.toFixed(2) + "초, 불러오는 중";
    lightboxImg.removeAttribute("src");
    try {
      await seekVideo(workVideo, page.time);
      const drawn = drawVideo(workVideo, workCanvas, 1600);
      const cropped = applyCropToCanvas(workCanvas, drawn.w, drawn.h);
      lightboxImg.src = cropped.toDataURL("image/jpeg", 0.86);
      lightboxCap.textContent = (idx + 1) + "페이지, " + page.time.toFixed(2) + "초";
    } catch (e) {
      lightboxCap.textContent = "이 장면을 크게 보여 주지 못했습니다.";
    }
  }

  function applyCropToCanvas(srcCanvas, w, h) {
    if (!cropEnable.checked || !state.crop) return srcCanvas;
    const c = state.crop;
    const sx = Math.round(c.x * w);
    const sy = Math.round(c.y * h);
    const sw = Math.max(1, Math.round(c.w * w));
    const sh = Math.max(1, Math.round(c.h * h));
    const out = document.createElement("canvas");
    out.width = sw;
    out.height = sh;
    out.getContext("2d").drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    return out;
  }

  async function buildPagesFromDetect(detected) {
    revokePages();
    state.pages = [];
    for (let i = 0; i < detected.length; i++) {
      if (state.cancel) throw new Error("cancel");
      setProgress(0.82 + 0.18 * (i / Math.max(1, detected.length)), "선명한 장면 저장 중 " + (i + 1) + "/" + detected.length);
      const thumbUrl = await captureThumb(detected[i].time);
      state.pages.push({
        time: detected[i].time,
        include: true,
        manual: false,
        thumbUrl: thumbUrl,
      });
    }
    state.pages.sort((a, b) => a.time - b.time);
    renderGrid();
    updateSummary();
    show(reviewCard);
    show(exportCard);
    await prepareCropPreview();
    estimateSize();
  }

  function currentDetect() {
    if (fixedMode.checked) {
      return VideoPagesDetect.detectFixedInterval(state.frames, intervalSec.value);
    }
    return VideoPagesDetect.detectFromFrames(state.frames, sensitivity.value);
  }

  async function analyze() {
    if (!state.file || state.analyzing) return;
    state.analyzing = true;
    state.cancel = false;
    hide(decodeError);
    show(progressWrap);
    show(cancelBtn);
    analyzeBtn.disabled = true;
    setProgress(0.02, "영상을 여는 중");
    try {
      await loadVideo(workVideo, state.objectUrl);
      state.duration = workVideo.duration || 0;
      state.srcW = workVideo.videoWidth;
      state.srcH = workVideo.videoHeight;
      if (!state.duration || !isFinite(state.duration)) throw new Error("no-picture");

      const sampleFps = 8;
      const step = 1 / sampleFps;
      const endSafe = Math.max(0, state.duration - 0.12);
      const times = [];
      for (let t = 0.04; t <= endSafe; t += step) times.push(t);
      if (!times.length) times.push(Math.min(0.04, endSafe));

      state.frames = [];
      for (let i = 0; i < times.length; i++) {
        if (state.cancel) throw new Error("cancel");
        await seekVideo(workVideo, times[i]);
        if (!workVideo.videoWidth) throw new Error("no-picture");
        const drawn = drawVideo(workVideo, workCanvas, 480);
        const frame = VideoPagesDetect.frameFromCanvas(drawn.ctx, drawn.w, drawn.h, workVideo.currentTime || times[i]);
        if (frame.sharp < 1 || frame.mean < 28) continue;
        state.frames.push(frame);
        if (i % 2 === 0) {
          setProgress(0.05 + 0.75 * (i / times.length), "분석 중 " + Math.round((i / times.length) * 100) + "%");
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      const detected = currentDetect();
      if (!detected.length) throw new Error("no-pages");
      await buildPagesFromDetect(detected);
      setProgress(1, "분석 완료, 페이지 " + state.pages.length + "장");
      previewVideo.src = state.objectUrl;
      previewVideo.onloadeddata = () => {
        try { previewVideo.currentTime = Math.min(0.1, state.duration || 0); } catch (e) {}
      };
      manualTime.max = String(state.duration.toFixed(2));
    } catch (err) {
      if (String(err && err.message) === "cancel") {
        setProgress(0, "취소했습니다");
      } else if (String(err && err.message) === "no-picture" || String(err && err.message) === "media" || String(err && err.message) === "timeout") {
        decodeErrorText.textContent = DECODE_MSG;
        show(decodeError);
        setProgress(0, "화면을 읽지 못했습니다");
      } else if (String(err && err.message) === "no-pages") {
        decodeErrorText.textContent = "페이지를 찾지 못했습니다. 민감도를 높이거나 고정 간격 추출을 사용해 보세요.";
        show(decodeError);
        setProgress(0, "페이지를 찾지 못했습니다");
      } else {
        decodeErrorText.textContent = "분석 중 문제가 생겼습니다. 같은 파일을 다시 선택하거나 고정 간격 추출을 사용해 보세요.";
        show(decodeError);
        setProgress(0, "분석에 실패했습니다");
      }
    } finally {
      state.analyzing = false;
      analyzeBtn.disabled = false;
      hide(cancelBtn);
      workVideo.pause();
    }
  }

  async function reanalyze() {
    if (!state.frames.length || state.analyzing) return;
    state.analyzing = true;
    state.cancel = false;
    show(progressWrap);
    show(cancelBtn);
    try {
      const detected = currentDetect();
      await buildPagesFromDetect(detected);
      setProgress(1, "다시 나눔, 페이지 " + state.pages.length + "장");
    } catch (err) {
      if (String(err && err.message) !== "cancel") {
        exportStatus.textContent = "다시 나누기에 실패했습니다.";
      }
    } finally {
      state.analyzing = false;
      hide(cancelBtn);
    }
  }

  async function prepareCropPreview() {
    if (!state.pages.length) return;
    await seekVideo(workVideo, state.pages[0].time);
    const preview = document.createElement("canvas");
    drawVideo(workVideo, preview, 720);
    state.cropPreview = preview;
    if (!state.crop) state.crop = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
    paintCrop();
    if (cropEnable.checked) show(cropStage); else hide(cropStage);
  }

  function paintCrop() {
    if (!state.cropPreview) return;
    const src = state.cropPreview;
    cropCanvas.width = src.width;
    cropCanvas.height = src.height;
    const ctx = cropCanvas.getContext("2d");
    ctx.drawImage(src, 0, 0);
    const w = cropCanvas.width;
    const h = cropCanvas.height;
    const c = state.crop || { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
    ctx.fillStyle = "rgba(0,0,0,0.38)";
    ctx.fillRect(0, 0, w, h);
    const x = c.x * w;
    const y = c.y * h;
    const cw = c.w * w;
    const ch = c.h * h;
    ctx.drawImage(src, x, y, cw, ch, x, y, cw, ch);
    ctx.strokeStyle = "#f4d35e";
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, Math.max(1, cw - 2), Math.max(1, ch - 2));
  }

  function refreshCropCanvas() {
    paintCrop();
  }

  function canvasPoint(ev) {
    const rect = cropCanvas.getBoundingClientRect();
    const src = ev.touches ? ev.touches[0] : ev;
    return {
      x: clamp((src.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((src.clientY - rect.top) / rect.height, 0, 1),
    };
  }

  function onCropStart(ev) {
    if (!cropEnable.checked) return;
    ev.preventDefault();
    const p = canvasPoint(ev);
    state.drag = { x0: p.x, y0: p.y };
  }
  function onCropMove(ev) {
    if (!state.drag) return;
    ev.preventDefault();
    const p = canvasPoint(ev);
    const x = Math.min(state.drag.x0, p.x);
    const y = Math.min(state.drag.y0, p.y);
    const w = Math.max(0.05, Math.abs(p.x - state.drag.x0));
    const h = Math.max(0.05, Math.abs(p.y - state.drag.y0));
    state.crop = { x: x, y: y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
    refreshCropCanvas();
  }
  function onCropEnd() { state.drag = null; }

  async function renderExportCanvas(time, longSide) {
    await seekVideo(workVideo, time);
    const drawn = drawVideo(workVideo, workCanvas, null);
    let src = workCanvas;
    let w = drawn.w;
    let h = drawn.h;
    if (cropEnable.checked && state.crop) {
      src = applyCropToCanvas(workCanvas, w, h);
      w = src.width;
      h = src.height;
    }
    // Scale so the long side matches the chosen size, without upscaling beyond the source.
    const useScale = Math.min(1, longSide / Math.max(w, h));
    const outW = Math.max(1, Math.round(w * useScale));
    const outH = Math.max(1, Math.round(h * useScale));
    const out = document.createElement("canvas");
    out.width = outW;
    out.height = outH;
    out.getContext("2d").drawImage(src, 0, 0, outW, outH);
    return out;
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  }

  async function exportImages(kind) {
    const pages = includedPages();
    if (!pages.length) {
      exportStatus.textContent = "내보낼 페이지가 없습니다.";
      return null;
    }
    const longSide = Number(resSelect.value) || 2560;
    const quality = Number(qualityInput.value) || 0.86;
    const format = kind === "pdf" ? "jpg" : imgFormat.value;
    const mime = format === "png" ? "image/png" : "image/jpeg";
    const ext = format === "png" ? "png" : "jpg";
    const files = [];
    let total = 0;
    for (let i = 0; i < pages.length; i++) {
      exportStatus.textContent = "내보내는 중 " + (i + 1) + "/" + pages.length;
      const canvas = await renderExportCanvas(pages[i].time, longSide);
      const blob = await canvasToBlob(canvas, mime, quality);
      total += blob.size;
      files.push({
        name: safePrefix() + "_p" + pageNumber(i + 1) + "." + ext,
        blob: blob,
        width: canvas.width,
        height: canvas.height,
      });
    }
    sizeEstimate.textContent = "실제 이미지 용량 " + VideoPagesExport.formatBytes(total) + ", 페이지 " + files.length + "장";
    return files;
  }

  async function estimateSize() {
    const pages = includedPages();
    if (!pages.length) {
      sizeEstimate.textContent = "내보낼 페이지가 없습니다.";
      return;
    }
    // Estimate from a mid page thumbnail-scale encode, then scale by pixel count.
    try {
      const longSide = Number(resSelect.value) || 2560;
      const quality = Number(qualityInput.value) || 0.86;
      const sample = pages[Math.min(pages.length - 1, Math.floor(pages.length / 2))];
      const canvas = await renderExportCanvas(sample.time, Math.min(longSide, 1280));
      const blob = await canvasToBlob(canvas, "image/jpeg", quality);
      const srcLong = Math.max(state.srcW, state.srcH) || longSide;
      const outLong = Math.min(longSide, srcLong);
      const factor = Math.pow(outLong / Math.max(canvas.width, canvas.height), 2);
      const per = blob.size * factor * (imgFormat.value === "png" ? 2.4 : 1);
      const total = per * pages.length;
      sizeEstimate.textContent = "예상 용량 약 " + VideoPagesExport.formatBytes(total) + ", 페이지 " + pages.length + "장";
    } catch (e) {
      sizeEstimate.textContent = "예상 용량을 계산하지 못했습니다.";
    }
  }

  async function downloadOne(page, idx) {
    exportStatus.textContent = "이미지 저장 중";
    try {
      const longSide = Number(resSelect.value) || 2560;
      const quality = Number(qualityInput.value) || 0.86;
      const format = imgFormat.value;
      const mime = format === "png" ? "image/png" : "image/jpeg";
      const ext = format === "png" ? "png" : "jpg";
      const canvas = await renderExportCanvas(page.time, longSide);
      const blob = await canvasToBlob(canvas, mime, quality);
      const name = safePrefix() + "_p" + pageNumber(idx + 1) + "." + ext;
      VideoPagesExport.downloadBlob(blob, name);
      exportStatus.textContent = name + " 저장, " + VideoPagesExport.formatBytes(blob.size);
      sizeEstimate.textContent = "이 이미지 용량 " + VideoPagesExport.formatBytes(blob.size);
    } catch (e) {
      exportStatus.textContent = "이미지를 저장하지 못했습니다.";
    }
  }

  async function exportPdf() {
    exportPdfBtn.disabled = true;
    try {
      const files = await exportImages("pdf");
      if (!files) return;
      const pdf = await VideoPagesExport.makePdf(files);
      VideoPagesExport.downloadBlob(pdf, safePrefix() + ".pdf");
      exportStatus.textContent = "PDF를 저장했습니다. 용량 " + VideoPagesExport.formatBytes(pdf.size);
    } catch (e) {
      exportStatus.textContent = "PDF를 만들지 못했습니다.";
    } finally {
      exportPdfBtn.disabled = false;
    }
  }

  async function exportZip() {
    exportZipBtn.disabled = true;
    try {
      const files = await exportImages("zip");
      if (!files) return;
      const zip = await VideoPagesExport.makeZip(files);
      VideoPagesExport.downloadBlob(zip, safePrefix() + ".zip");
      exportStatus.textContent = "ZIP을 저장했습니다. 용량 " + VideoPagesExport.formatBytes(zip.size);
    } catch (e) {
      exportStatus.textContent = "ZIP을 만들지 못했습니다.";
    } finally {
      exportZipBtn.disabled = false;
    }
  }

  async function shareOut() {
    shareBtn.disabled = true;
    try {
      const files = await exportImages("zip");
      if (!files) return;
      const zip = await VideoPagesExport.makeZip(files);
      const file = new File([zip], safePrefix() + ".zip", { type: "application/zip" });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
        await navigator.share({ files: [file], title: safePrefix() });
        exportStatus.textContent = "공유 창을 열었습니다.";
      } else {
        VideoPagesExport.downloadBlob(zip, safePrefix() + ".zip");
        exportStatus.textContent = "이 브라우저는 파일 공유를 지원하지 않아 ZIP을 저장했습니다.";
      }
    } catch (e) {
      if (e && e.name === "AbortError") exportStatus.textContent = "공유를 취소했습니다.";
      else exportStatus.textContent = "공유하지 못했습니다.";
    } finally {
      shareBtn.disabled = false;
    }
  }

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    revokePages();
    state.file = file;
    state.objectUrl = URL.createObjectURL(file);
    state.frames = [];
    state.pages = [];
    state.cropPreview = null;
    hide(reviewCard);
    hide(exportCard);
    hide(decodeError);
    fileMeta.textContent = file.name + ", " + VideoPagesExport.formatBytes(file.size);
    show(setupCard);
    try {
      await loadVideo(workVideo, state.objectUrl);
      fileMeta.textContent = file.name + ", " + VideoPagesExport.formatBytes(file.size) + ", " +
        workVideo.videoWidth + "x" + workVideo.videoHeight + ", " + (workVideo.duration || 0).toFixed(1) + "초";
    } catch (e) {
      decodeErrorText.textContent = DECODE_MSG;
      show(decodeError);
      hide(setupCard);
    }
  });

  sensitivity.addEventListener("input", () => { sensValue.textContent = sensitivity.value; });
  qualityInput.addEventListener("input", () => { qualityValue.textContent = Number(qualityInput.value).toFixed(2); });
  analyzeBtn.addEventListener("click", analyze);
  reanalyzeBtn.addEventListener("click", reanalyze);
  cancelBtn.addEventListener("click", () => { state.cancel = true; });
  selectAllBtn.addEventListener("click", () => {
    state.pages.forEach((p) => { p.include = true; });
    renderGrid();
    updateSummary();
  });
  addFrameBtn.addEventListener("click", async () => {
    const t = clamp(Number(manualTime.value) || previewVideo.currentTime || 0, 0, state.duration || 0);
    const thumbUrl = await captureThumb(t);
    state.pages.push({ time: t, include: true, manual: true, thumbUrl: thumbUrl });
    state.pages.sort((a, b) => a.time - b.time);
    renderGrid();
    updateSummary();
    estimateSize();
  });
  previewVideo.addEventListener("timeupdate", () => {
    if (document.activeElement !== manualTime) manualTime.value = previewVideo.currentTime.toFixed(2);
  });
  cropEnable.addEventListener("change", async () => {
    if (cropEnable.checked) {
      show(cropStage);
      if (!state.cropPreview) await prepareCropPreview();
      else paintCrop();
    } else hide(cropStage);
    estimateSize();
  });
  fixedMode.addEventListener("change", () => {
    if (fixedMode.checked) show(intervalField);
    else hide(intervalField);
  });
  cropCanvas.addEventListener("mousedown", onCropStart);
  cropCanvas.addEventListener("mousemove", onCropMove);
  window.addEventListener("mouseup", onCropEnd);
  cropCanvas.addEventListener("touchstart", onCropStart, { passive: false });
  cropCanvas.addEventListener("touchmove", onCropMove, { passive: false });
  cropCanvas.addEventListener("touchend", onCropEnd);
  resSelect.addEventListener("change", estimateSize);
  qualityInput.addEventListener("change", estimateSize);
  imgFormat.addEventListener("change", estimateSize);
  exportPdfBtn.addEventListener("click", exportPdf);
  exportZipBtn.addEventListener("click", exportZip);
  shareBtn.addEventListener("click", shareOut);
  lightboxClose.addEventListener("click", () => hide(lightbox));
  lightbox.addEventListener("click", (ev) => { if (ev.target === lightbox) hide(lightbox); });

  // Expose a small test hook for local verification. Not used by the UI.
  window.__videoPagesTest = {
    state,
    analyze,
    currentDetect,
  };
})();
