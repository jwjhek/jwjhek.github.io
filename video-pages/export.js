/* Client-side PDF and ZIP writers. No network calls. */
(function (global) {
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function u16(n) {
    return new Uint8Array([n & 255, (n >>> 8) & 255]);
  }
  function u32(n) {
    return new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
  }

  function concat(parts) {
    let len = 0;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  async function blobBytes(blob) {
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function makeZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    const encoder = new TextEncoder();
    for (const file of files) {
      const name = encoder.encode(file.name);
      const data = await blobBytes(file.blob);
      const crc = crc32(data);
      const local = concat([
        u32(0x04034b50),
        u16(20),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(crc),
        u32(data.length),
        u32(data.length),
        u16(name.length),
        u16(0),
        name,
        data,
      ]);
      const central = concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(crc),
        u32(data.length),
        u32(data.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ]);
      locals.push(local);
      centrals.push(central);
      offset += local.length;
    }
    const centralDir = concat(centrals);
    const end = concat([
      u32(0x06054b50),
      u16(0),
      u16(0),
      u16(files.length),
      u16(files.length),
      u32(centralDir.length),
      u32(offset),
      u16(0),
    ]);
    return new Blob([concat(locals.concat([centralDir, end]))], { type: "application/zip" });
  }

  function pdfEscape(s) {
    return String(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  }

  async function makePdf(pages) {
    // pages: [{blob, width, height}] JPEG blobs
    const encoder = new TextEncoder();
    const chunks = [];
    const offsets = [0];
    let pos = 0;
    function add(bytes) {
      chunks.push(bytes);
      pos += bytes.length;
    }
    function addStr(s) {
      add(encoder.encode(s));
    }
    addStr("%PDF-1.4\n");

    const objects = [];
    // 1 catalog, 2 pages, then per page: page obj, image obj, content obj
    const pageCount = pages.length;
    const kids = [];
    let nextId = 3;
    const pageIds = [];
    for (let i = 0; i < pageCount; i++) {
      const pageId = nextId++;
      const imgId = nextId++;
      const contentId = nextId++;
      pageIds.push({ pageId, imgId, contentId });
      kids.push(pageId + " 0 R");
    }

    const jpegBytes = [];
    for (const p of pages) jpegBytes.push(await blobBytes(p.blob));

    function writeObj(id, bodyBytes) {
      offsets[id] = pos;
      addStr(id + " 0 obj\n");
      add(bodyBytes);
      addStr("\nendobj\n");
    }

    writeObj(1, encoder.encode("<< /Type /Catalog /Pages 2 0 R >>"));
    writeObj(2, encoder.encode("<< /Type /Pages /Count " + pageCount + " /Kids [" + kids.join(" ") + "] >>"));

    for (let i = 0; i < pageCount; i++) {
      const p = pages[i];
      const ids = pageIds[i];
      const w = p.width;
      const h = p.height;
      // PDF page size in points, 1 px ~= 0.75 pt so 2560px stays readable
      const pw = Math.max(1, w * 0.75);
      const ph = Math.max(1, h * 0.75);
      writeObj(
        ids.pageId,
        encoder.encode(
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " +
            pw.toFixed(2) +
            " " +
            ph.toFixed(2) +
            "] /Resources << /XObject << /Im0 " +
            ids.imgId +
            " 0 R >> >> /Contents " +
            ids.contentId +
            " 0 R >>"
        )
      );
      const imgHead = encoder.encode(
        "<< /Type /XObject /Subtype /Image /Width " +
          w +
          " /Height " +
          h +
          " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
          jpegBytes[i].length +
          " >>\nstream\n"
      );
      const imgTail = encoder.encode("\nendstream");
      offsets[ids.imgId] = pos;
      addStr(ids.imgId + " 0 obj\n");
      add(imgHead);
      add(jpegBytes[i]);
      add(imgTail);
      addStr("\nendobj\n");

      const content = "q " + pw.toFixed(2) + " 0 0 " + ph.toFixed(2) + " 0 0 cm /Im0 Do Q";
      writeObj(
        ids.contentId,
        encoder.encode("<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream")
      );
    }

    const xrefPos = pos;
    const maxId = nextId - 1;
    addStr("xref\n0 " + (maxId + 1) + "\n");
    addStr("0000000000 65535 f \n");
    for (let id = 1; id <= maxId; id++) {
      addStr(String(offsets[id]).padStart(10, "0") + " 00000 n \n");
    }
    addStr("trailer\n<< /Size " + (maxId + 1) + " /Root 1 0 R /Info << /Title (" + pdfEscape("pages") + ") >> >>\n");
    addStr("startxref\n" + xrefPos + "\n%%EOF");
    return new Blob(chunks, { type: "application/pdf" });
  }

  function formatBytes(n) {
    if (!n && n !== 0) return "-";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  global.VideoPagesExport = { makeZip, makePdf, formatBytes, downloadBlob };
})(window);
