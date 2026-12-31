/* Page detection for handheld monitor videos. Runs entirely in the browser. */
(function (global) {
  const SIG_W = 160;
  const SIG_H = 90;
  const GRAY_W = 256;

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function grayscaleFromImageData(data, w, h) {
    const g = new Float32Array(w * h);
    for (let i = 0, p = 0; i < g.length; i++, p += 4) {
      g[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
    return g;
  }

  function gaussianBlur(src, w, h, sigma) {
    const radius = Math.max(1, Math.ceil(sigma * 2.5));
    const kernel = new Float32Array(radius * 2 + 1);
    let sum = 0;
    for (let i = -radius; i <= radius; i++) {
      const v = Math.exp(-(i * i) / (2 * sigma * sigma));
      kernel[i + radius] = v;
      sum += v;
    }
    for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = -radius; k <= radius; k++) {
          acc += src[y * w + clamp(x + k, 0, w - 1)] * kernel[k + radius];
        }
        tmp[y * w + x] = acc;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = -radius; k <= radius; k++) {
          acc += tmp[clamp(y + k, 0, h - 1) * w + x] * kernel[k + radius];
        }
        out[y * w + x] = acc;
      }
    }
    return out;
  }

  function cropResize(src, sw, sh, dx0, dy0, dw, dh, tw, th) {
    const out = new Float32Array(tw * th);
    for (let y = 0; y < th; y++) {
      const sy = dy0 + ((y + 0.5) * dh) / th - 0.5;
      const y0 = clamp(Math.floor(sy), 0, sh - 1);
      const y1 = clamp(y0 + 1, 0, sh - 1);
      const fy = sy - y0;
      for (let x = 0; x < tw; x++) {
        const sx = dx0 + ((x + 0.5) * dw) / tw - 0.5;
        const x0 = clamp(Math.floor(sx), 0, sw - 1);
        const x1 = clamp(x0 + 1, 0, sw - 1);
        const fx = sx - x0;
        const v00 = src[y0 * sw + x0];
        const v10 = src[y0 * sw + x1];
        const v01 = src[y1 * sw + x0];
        const v11 = src[y1 * sw + x1];
        out[y * tw + x] = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
      }
    }
    return out;
  }

  function zscore(arr) {
    let mean = 0;
    for (let i = 0; i < arr.length; i++) mean += arr[i];
    mean /= arr.length;
    let v = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - mean;
      v += d * d;
    }
    const std = Math.sqrt(v / arr.length) + 1e-6;
    const out = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = (arr[i] - mean) / std;
    return out;
  }

  function laplacianVariance(gray, w, h) {
    let sum = 0;
    let sum2 = 0;
    let n = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const lap = gray[i - w] + gray[i + w] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
        sum += lap;
        sum2 += lap * lap;
        n++;
      }
    }
    if (!n) return 0;
    const mean = sum / n;
    return sum2 / n - mean * mean;
  }

  function meanGray(gray) {
    let sum = 0;
    for (let i = 0; i < gray.length; i++) sum += gray[i];
    return sum / gray.length;
  }

  function makeSignature(gray, w, h) {
    const blurred = gaussianBlur(gray, w, h, 1.35);
    const x0 = Math.round(w * 0.03);
    const y0 = Math.round(h * 0.03);
    const cw = Math.max(8, w - x0 * 2);
    const ch = Math.max(8, h - y0 * 2);
    const small = cropResize(blurred, w, h, x0, y0, cw, ch, SIG_W, SIG_H);
    return zscore(small);
  }

  function sampleBilinear(src, w, h, x, y) {
    const x0 = clamp(Math.floor(x), 0, w - 1);
    const y0 = clamp(Math.floor(y), 0, h - 1);
    const x1 = clamp(x0 + 1, 0, w - 1);
    const y1 = clamp(y0 + 1, 0, h - 1);
    const fx = x - x0;
    const fy = y - y0;
    const v00 = src[y0 * w + x0];
    const v10 = src[y0 * w + x1];
    const v01 = src[y1 * w + x0];
    const v11 = src[y1 * w + x1];
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  }

  function nccRegion(a, b, w, h, ax0, ay0, bx0, by0, rw, rh) {
    let meanA = 0;
    let meanB = 0;
    const n = rw * rh;
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        meanA += a[(ay0 + y) * w + (ax0 + x)];
        meanB += b[(by0 + y) * w + (bx0 + x)];
      }
    }
    meanA /= n;
    meanB /= n;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const va = a[(ay0 + y) * w + (ax0 + x)] - meanA;
        const vb = b[(by0 + y) * w + (bx0 + x)] - meanB;
        dot += va * vb;
        na += va * va;
        nb += vb * vb;
      }
    }
    return dot / (Math.sqrt(na) * Math.sqrt(nb) + 1e-6);
  }

  function nccShift(a, b, w, h, dx, dy) {
    const margin = 3;
    let meanA = 0;
    let meanB = 0;
    let n = 0;
    for (let y = margin; y < h - margin; y++) {
      for (let x = margin; x < w - margin; x++) {
        meanA += a[y * w + x];
        meanB += sampleBilinear(b, w, h, x - dx, y - dy);
        n++;
      }
    }
    meanA /= n;
    meanB /= n;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let y = margin; y < h - margin; y++) {
      for (let x = margin; x < w - margin; x++) {
        const va = a[y * w + x] - meanA;
        const vb = sampleBilinear(b, w, h, x - dx, y - dy) - meanB;
        dot += va * vb;
        na += va * va;
        nb += vb * vb;
      }
    }
    return dot / (Math.sqrt(na) * Math.sqrt(nb) + 1e-6);
  }

  function bestIntegerAlign(a, b) {
    const w = SIG_W;
    const h = SIG_H;
    const maxShift = 3;
    let best = -1;
    let bestDx = 0;
    let bestDy = 0;
    for (let dy = -maxShift; dy <= maxShift; dy++) {
      for (let dx = -maxShift; dx <= maxShift; dx++) {
        const ax0 = dx > 0 ? dx : 0;
        const ay0 = dy > 0 ? dy : 0;
        const bx0 = dx < 0 ? -dx : 0;
        const by0 = dy < 0 ? -dy : 0;
        const v = nccRegion(a, b, w, h, ax0, ay0, bx0, by0, w - Math.abs(dx), h - Math.abs(dy));
        if (v > best) {
          best = v;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }
    return { sim: best, dx: bestDx, dy: bestDy };
  }

  function bestAlign(a, b) {
    const w = SIG_W;
    const h = SIG_H;
    const maxShift = 4;
    let best = -1;
    let bestDx = 0;
    let bestDy = 0;
    const scores = [];
    for (let dy = -maxShift; dy <= maxShift; dy++) {
      scores[dy + maxShift] = [];
      for (let dx = -maxShift; dx <= maxShift; dx++) {
        const ax0 = dx > 0 ? dx : 0;
        const ay0 = dy > 0 ? dy : 0;
        const bx0 = dx < 0 ? -dx : 0;
        const by0 = dy < 0 ? -dy : 0;
        const rw = w - Math.abs(dx);
        const rh = h - Math.abs(dy);
        const v = nccRegion(a, b, w, h, ax0, ay0, bx0, by0, rw, rh);
        scores[dy + maxShift][dx + maxShift] = v;
        if (v > best) {
          best = v;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }
    let subDx = bestDx;
    let subDy = bestDy;
    if (bestDx > -maxShift && bestDx < maxShift) {
      const left = scores[bestDy + maxShift][bestDx - 1 + maxShift];
      const right = scores[bestDy + maxShift][bestDx + 1 + maxShift];
      const denom = left - 2 * best + right;
      if (Math.abs(denom) > 1e-6) subDx = bestDx + clamp((left - right) / (2 * denom), -0.5, 0.5);
    }
    if (bestDy > -maxShift && bestDy < maxShift) {
      const up = scores[bestDy - 1 + maxShift][bestDx + maxShift];
      const down = scores[bestDy + 1 + maxShift][bestDx + maxShift];
      const denom = up - 2 * best + down;
      if (Math.abs(denom) > 1e-6) subDy = bestDy + clamp((up - down) / (2 * denom), -0.5, 0.5);
    }
    const refined = nccShift(a, b, w, h, subDx, subDy);
    if (refined >= best) return { sim: refined, dx: subDx, dy: subDy };
    return { sim: best, dx: bestDx, dy: bestDy };
  }

  function bestShiftNcc(a, b) {
    return bestAlign(a, b).sim;
  }

  function warpSignature(sig, dx, dy) {
    const out = new Float32Array(SIG_W * SIG_H);
    for (let y = 0; y < SIG_H; y++) {
      for (let x = 0; x < SIG_W; x++) {
        out[y * SIG_W + x] = sampleBilinear(sig, SIG_W, SIG_H, x - dx, y - dy);
      }
    }
    return zscore(out);
  }

  function medianSignature(frames, idxs) {
    let best = idxs[0];
    for (let i = 1; i < idxs.length; i++) {
      if (frames[idxs[i]].sharp > frames[best].sharp) best = idxs[i];
    }
    const ref = frames[best].sig;
    const aligned = [];
    for (let i = 0; i < idxs.length; i++) {
      const fit = bestIntegerAlign(ref, frames[idxs[i]].sig);
      aligned.push(warpSignature(frames[idxs[i]].sig, fit.dx, fit.dy));
    }
    const out = new Float32Array(SIG_W * SIG_H);
    const buf = new Float32Array(aligned.length);
    for (let p = 0; p < out.length; p++) {
      for (let k = 0; k < aligned.length; k++) buf[k] = aligned[k][p];
      buf.sort();
      out[p] = buf[(buf.length - 1) >> 1];
    }
    return zscore(out);
  }

  function compactBlobMean(grayA, grayB, w, h, dx, dy) {
    const marginX = Math.max(4, Math.round(w * 0.04));
    const marginY = Math.max(4, Math.round(h * 0.04));
    const rw = w - marginX * 2;
    const rh = h - marginY * 2;
    const diff = new Float32Array(rw * rh);
    let meanA = 0;
    let meanB = 0;
    const n = rw * rh;
    const sampA = new Float32Array(n);
    const sampB = new Float32Array(n);
    let p = 0;
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const va = grayA[(y + marginY) * w + (x + marginX)];
        const vb = sampleBilinear(grayB, w, h, x + marginX - dx, y + marginY - dy);
        sampA[p] = va;
        sampB[p] = vb;
        meanA += va;
        meanB += vb;
        p++;
      }
    }
    meanA /= n;
    meanB /= n;
    let varA = 0;
    let varB = 0;
    for (let i = 0; i < n; i++) {
      const da = sampA[i] - meanA;
      const db = sampB[i] - meanB;
      varA += da * da;
      varB += db * db;
    }
    const stdA = Math.sqrt(varA / n) + 1e-6;
    const stdB = Math.sqrt(varB / n) + 1e-6;
    for (let i = 0; i < n; i++) {
      diff[i] = Math.abs((sampA[i] - meanA) / stdA - (sampB[i] - meanB) / stdB);
    }
    const blurred = new Float32Array(n);
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        let sum = 0;
        let count = 0;
        for (let oy = -1; oy <= 1; oy++) {
          const yy = y + oy;
          if (yy < 0 || yy >= rh) continue;
          for (let ox = -1; ox <= 1; ox++) {
            const xx = x + ox;
            if (xx < 0 || xx >= rw) continue;
            sum += diff[yy * rw + xx];
            count++;
          }
        }
        blurred[y * rw + x] = sum / count;
      }
    }
    const mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) mask[i] = blurred[i] > 1.25 ? 1 : 0;

    const seen = new Uint8Array(n);
    let bestMean = 0;
    const stack = [];
    for (let i = 0; i < n; i++) {
      if (!mask[i] || seen[i]) continue;
      stack.length = 0;
      stack.push(i);
      seen[i] = 1;
      let area = 0;
      let sum = 0;
      while (stack.length) {
        const cur = stack.pop();
        area++;
        sum += blurred[cur];
        const x = cur % rw;
        const y = (cur / rw) | 0;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            if (!ox && !oy) continue;
            const nx = x + ox;
            const ny = y + oy;
            if (nx < 0 || ny < 0 || nx >= rw || ny >= rh) continue;
            const ni = ny * rw + nx;
            if (!mask[ni] || seen[ni]) continue;
            seen[ni] = 1;
            stack.push(ni);
          }
        }
      }
      if (area < 12 || area > 700) continue;
      const mean = sum / area;
      if (mean > bestMean) bestMean = mean;
    }
    return bestMean;
  }

  function sensitivityToThreshold(sensitivity) {
    const s = clamp(Number(sensitivity) || 7, 1, 10);
    return 0.994 - (s - 1) * 0.001;
  }

  function sensitivityToBlob(sensitivity) {
    const s = clamp(Number(sensitivity) || 7, 1, 10);
    return 2.40 - (s - 1) * 0.032;
  }

  function framesMatch(a, b, thresh, blobThresh) {
    const fit = bestAlign(a.sig, b.sig);
    if (fit.sim < thresh) return false;
    if (!a.gray || !b.gray) return true;
    const scaleX = a.grayW / SIG_W;
    const scaleY = a.grayH / SIG_H;
    const blob = compactBlobMean(a.gray, b.gray, a.grayW, a.grayH, fit.dx * scaleX, fit.dy * scaleY);
    return blob < blobThresh;
  }

  function buildPage(frames, members) {
    let best = members[0];
    const innerStart = members.length >= 6 ? members[1] : members[0];
    const innerEnd = members.length >= 6 ? members[members.length - 2] : members[members.length - 1];
    for (let i = 0; i < members.length; i++) {
      const idx = members[i];
      if (members.length >= 6 && (idx < innerStart || idx > innerEnd)) continue;
      if (frames[idx].sharp > frames[best].sharp) best = idx;
    }
    if (frames[best].sharp < frames[members[0]].sharp * 0.5) {
      best = members.reduce((a, b) => (frames[b].sharp > frames[a].sharp ? b : a), members[0]);
    }
    return {
      start: frames[members[0]].t,
      end: frames[members[members.length - 1]].t,
      time: frames[best].t,
      sharp: frames[best].sharp,
      mean: frames[best].mean,
      count: members.length,
      members: members.slice(),
    };
  }

  function pageModel(frames, members) {
    let best = members[0];
    for (let i = 1; i < members.length; i++) {
      if (frames[members[i]].sharp > frames[best].sharp) best = members[i];
    }
    return {
      sig: medianSignature(frames, members),
      gray: frames[best].gray,
      grayW: frames[best].grayW,
      grayH: frames[best].grayH,
      sharp: frames[best].sharp,
    };
  }

  function detectFromFrames(frames, sensitivity) {
    const thresh = sensitivityToThreshold(sensitivity);
    const blobThresh = sensitivityToBlob(sensitivity);
    const pages = [];
    let i = 0;
    while (i < frames.length) {
      const members = [i];
      let model = {
        sig: frames[i].sig,
        gray: frames[i].gray,
        grayW: frames[i].grayW,
        grayH: frames[i].grayH,
        sharp: frames[i].sharp,
      };
      let j = i + 1;
      while (j < frames.length) {
        if (framesMatch(model, frames[j], thresh, blobThresh)) {
          members.push(j);
          if (members.length === 2 || members.length === 3 || members.length === 4 || members.length % 4 === 0) {
            model = pageModel(frames, members);
          }
          j++;
          continue;
        }
        let agree = 0;
        let seen = 0;
        for (let k = j; k < Math.min(frames.length, j + 5); k++) {
          seen++;
          if (framesMatch(model, frames[k], thresh, blobThresh)) agree++;
        }
        if (agree >= 2 && seen >= 3) {
          members.push(j);
          j++;
          continue;
        }
        break;
      }
      pages.push(buildPage(frames, members));
      i = members[members.length - 1] + 1;
    }
    return postProcess(frames, pages, thresh, blobThresh);
  }

  function mergePages(frames, a, b) {
    return buildPage(frames, a.members.concat(b.members));
  }

  function pagesMatch(frames, a, b, thresh, blobThresh) {
    return framesMatch(pageModel(frames, a.members), pageModel(frames, b.members), thresh, blobThresh);
  }

  function postProcess(frames, pages, thresh, blobThresh) {
    if (!pages.length) return pages;
    let merged = [pages[0]];
    for (let i = 1; i < pages.length; i++) {
      const prev = merged[merged.length - 1];
      const cur = pages[i];
      if (pagesMatch(frames, prev, cur, Math.min(0.995, thresh + 0.002), blobThresh)) {
        merged[merged.length - 1] = mergePages(frames, prev, cur);
      } else {
        merged.push(cur);
      }
    }

    let changed = true;
    while (changed && merged.length >= 2) {
      changed = false;
      const next = [];
      for (let i = 0; i < merged.length; i++) {
        const cur = merged[i];
        const short = cur.count <= 2 || cur.end - cur.start < 0.28;
        if (short && next.length) {
          const prev = next[next.length - 1];
          if (pagesMatch(frames, prev, cur, thresh - 0.008, blobThresh) || (cur.sharp < prev.sharp * 0.72 && cur.count <= 2)) {
            next[next.length - 1] = mergePages(frames, prev, cur);
            changed = true;
            continue;
          }
        }
        if (short && i + 1 < merged.length) {
          const fol = merged[i + 1];
          if (pagesMatch(frames, cur, fol, thresh - 0.008, blobThresh) || (cur.sharp < fol.sharp * 0.72 && cur.count <= 2)) {
            merged[i + 1] = mergePages(frames, cur, fol);
            changed = true;
            continue;
          }
        }
        next.push(cur);
      }
      merged = next;
    }

    // Drop nearly black frames, including the camera leaving the monitor.
    merged = merged.filter((p) => p.mean >= 28);
    if (merged.length >= 2) {
      const sharps = merged.map((p) => p.sharp).sort((a, b) => a - b);
      const med = sharps[(sharps.length - 1) >> 1] || 1;
      const last = merged[merged.length - 1];
      if ((last.end - last.start <= 0.9 || last.count <= 5) && (last.sharp < med * 0.55 || last.mean < 40)) {
        merged.pop();
      }
    }
    return merged;
  }

  function detectFixedInterval(frames, intervalSec) {
    const interval = Math.max(0.4, Number(intervalSec) || 2);
    if (!frames.length) return [];
    const pages = [];
    let bucket = [0];
    let bucketStart = frames[0].t;
    for (let i = 1; i < frames.length; i++) {
      if (frames[i].t - bucketStart >= interval) {
        pages.push(buildPage(frames, bucket));
        bucket = [i];
        bucketStart = frames[i].t;
      } else {
        bucket.push(i);
      }
    }
    if (bucket.length) pages.push(buildPage(frames, bucket));
    return pages.filter((p) => p.mean >= 28);
  }

  function shrinkGray(gray, w, h) {
    const scale = Math.min(1, GRAY_W / w);
    const gw = Math.max(8, Math.round(w * scale));
    const gh = Math.max(8, Math.round(h * scale));
    const out = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) {
      const sy = ((y + 0.5) * h) / gh - 0.5;
      for (let x = 0; x < gw; x++) {
        const sx = ((x + 0.5) * w) / gw - 0.5;
        out[y * gw + x] = sampleBilinear(gray, w, h, sx, sy);
      }
    }
    return { gray: out, grayW: gw, grayH: gh };
  }

  function frameFromCanvas(ctx, w, h, t) {
    const img = ctx.getImageData(0, 0, w, h);
    const gray = grayscaleFromImageData(img.data, w, h);
    const small = shrinkGray(gray, w, h);
    return {
      t: t,
      sharp: laplacianVariance(gray, w, h),
      mean: meanGray(gray),
      sig: makeSignature(gray, w, h),
      gray: small.gray,
      grayW: small.grayW,
      grayH: small.grayH,
    };
  }

  global.VideoPagesDetect = {
    SIG_W,
    SIG_H,
    sensitivityToThreshold,
    detectFromFrames,
    detectFixedInterval,
    frameFromCanvas,
    bestShiftNcc,
  };
})(window);
