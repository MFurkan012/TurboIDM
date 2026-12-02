const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// Standart PNG CRC32 tablosu
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeAscii, dataBuf) {
  const typeBuf = Buffer.from(typeAscii, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);

  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

const DEFAULT_ICO_SIZES = [256, 128, 64, 48, 32, 16];
const DEFAULT_ICNS_ENTRIES = [
  ['icp4', 16],
  ['icp5', 32],
  ['icp6', 64],
  ['ic07', 128],
  ['ic08', 256],
  ['ic09', 512],
];

/**
 * 2x2 süper-örnekleme (SSAA) ile mavi-indigo yuvarlatılmış kare içinde beyaz indirme oku RGBA tamponu üretir.
 */
function renderTurboIdmRgbaBuffer(size = 32) {
  const w = Math.max(16, Math.floor(size));
  const h = w;
  const rgba = Buffer.alloc(w * h * 4, 0);

  const marginNorm = 0.055;
  const radiusNorm = 0.22;

  const insideRoundedRectNorm = (nx, ny) => {
    const left = marginNorm;
    const right = 1 - marginNorm;
    const top = marginNorm;
    const bottom = 1 - marginNorm;
    if (nx < left || nx > right || ny < top || ny > bottom) return false;

    const cx = nx < left + radiusNorm ? left + radiusNorm : nx > right - radiusNorm ? right - radiusNorm : nx;
    const cy = ny < top + radiusNorm ? top + radiusNorm : ny > bottom - radiusNorm ? bottom - radiusNorm : ny;
    const dx = nx - cx;
    const dy = ny - cy;
    return dx * dx + dy * dy <= radiusNorm * radiusNorm;
  };

  const insideArrowGlyph = (nx, ny) => {
    // Dikey ok gövdesi
    if (Math.abs(nx - 0.5) <= 0.095 && ny >= 0.19 && ny <= 0.55) {
      return true;
    }
    // Ok ucu (üçgen)
    if (ny >= 0.45 && ny <= 0.69 && Math.abs(nx - 0.5) <= (0.69 - ny) * 1.15) {
      return true;
    }
    // Alt tepsi çizgisi (U-taban)
    if (ny >= 0.74 && ny <= 0.835 && nx >= 0.23 && nx <= 0.77) {
      return true;
    }
    return false;
  };

  const subSamples = w <= 128 ? 2 : 1;
  const invSub = 1 / subSamples;

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let hitCount = 0;

      for (let sy = 0; sy < subSamples; sy += 1) {
        for (let sx = 0; sx < subSamples; sx += 1) {
          const nx = (x + (sx + 0.5) * invSub) / w;
          const ny = (y + (sy + 0.5) * invSub) / h;

          if (!insideRoundedRectNorm(nx, ny)) {
            continue;
          }
          hitCount += 1;
          aSum += 255;

          if (insideArrowGlyph(nx, ny)) {
            rSum += 255;
            gSum += 255;
            bSum += 255;
          } else {
            // Mavi (#2563EB) -> İndigo (#4F46E5) diyagonal geçiş + hafif üst parlaklık
            const t = (nx + ny) * 0.5;
            const highlight = ny < 0.35 ? (0.35 - ny) * 28 : 0;
            rSum += Math.min(255, Math.round(37 * (1 - t) + 79 * t + highlight));
            gSum += Math.min(255, Math.round(99 * (1 - t) + 70 * t + highlight));
            bSum += Math.min(255, Math.round(235 * (1 - t) + 229 * t + highlight * 0.5));
          }
        }
      }

      const pxOffset = (y * w + x) * 4;
      if (hitCount === 0) {
        rgba[pxOffset] = 0;
        rgba[pxOffset + 1] = 0;
        rgba[pxOffset + 2] = 0;
        rgba[pxOffset + 3] = 0;
      } else {
        const totalSamples = subSamples * subSamples;
        rgba[pxOffset] = Math.round(rSum / hitCount);
        rgba[pxOffset + 1] = Math.round(gSum / hitCount);
        rgba[pxOffset + 2] = Math.round(bSum / hitCount);
        rgba[pxOffset + 3] = Math.round(aSum / totalSamples);
      }
    }
  }

  return { width: w, height: h, rgba };
}

/**
 * Harici dosya eksikliğine karşı tamamen bağımsız, bellek içinde geçerli RGBA PNG
 * TurboIDM ikonu (mavi-indigo yuvarlatılmış kare içinde beyaz indirme oku) üretir.
 */
function buildTrayPngBuffer(size = 32) {
  const { width: w, height: h, rgba } = renderTurboIdmRgbaBuffer(size);
  const stride = w * 4 + 1; // Her satır başında 1 bayt PNG filtre tipi (0 = None)
  const raw = Buffer.alloc(stride * h, 0);

  for (let y = 0; y < h; y += 1) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0;
    rgba.copy(raw, rowOffset + 1, y * w * 4, (y + 1) * w * 4);
  }

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth: 8
  ihdr[9] = 6; // color type: RGBA (6)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idatData = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idatData),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Windows ICO formatı için < 256px katmanlarda evrensel NSIS + Explorer uyumlu 32-bit BGRA DIB + AND maskesi üretir.
 */
function buildBmpDibIconFrame(size) {
  const { width: w, height: h, rgba } = renderTurboIdmRgbaBuffer(size);
  const header = Buffer.alloc(40, 0);
  const xorBytes = Buffer.alloc(w * h * 4, 0);
  const andRowStride = Math.ceil(w / 32) * 4;
  const andBytes = Buffer.alloc(andRowStride * h, 0);

  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(w, 4); // biWidth
  header.writeInt32LE(h * 2, 8); // biHeight (XOR + AND)
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // BI_RGB
  header.writeUInt32LE(xorBytes.length + andBytes.length, 20);

  // BMP DIB satırları aşağıdan yukarıya (bottom-up) dizilir
  for (let y = 0; y < h; y += 1) {
    const srcY = h - 1 - y;
    for (let x = 0; x < w; x += 1) {
      const srcIdx = (srcY * w + x) * 4;
      const dstIdx = (y * w + x) * 4;
      const r = rgba[srcIdx];
      const g = rgba[srcIdx + 1];
      const b = rgba[srcIdx + 2];
      const a = rgba[srcIdx + 3];

      xorBytes[dstIdx] = b;
      xorBytes[dstIdx + 1] = g;
      xorBytes[dstIdx + 2] = r;
      xorBytes[dstIdx + 3] = a;

      if (a === 0) {
        const byteIdx = y * andRowStride + (x >> 3);
        andBytes[byteIdx] |= 0x80 >> (x & 7);
      }
    }
  }

  return Buffer.concat([header, xorBytes, andBytes]);
}

/**
 * Çok katmanlı (256, 128, 64, 48, 32, 16) Windows .ico ikili tamponu üretir.
 * 256x256 katmanı Vista+ PNG, diğer katmanlar NSIS uyumlu 32-bit BGRA DIB olarak saklanır.
 */
function buildMultiLayerIcoBuffer(sizes = DEFAULT_ICO_SIZES) {
  const validSizes = Array.isArray(sizes) && sizes.length > 0 ? sizes : DEFAULT_ICO_SIZES;
  const frames = validSizes.map((sz) => {
    const clamped = Math.max(16, Math.min(256, Math.floor(sz)));
    const data = clamped >= 256 ? buildTrayPngBuffer(256) : buildBmpDibIconFrame(clamped);
    return { size: clamped, data };
  });

  const iconDir = Buffer.alloc(6);
  iconDir.writeUInt16LE(0, 0); // Reserved
  iconDir.writeUInt16LE(1, 2); // Type = 1 (ICO)
  iconDir.writeUInt16LE(frames.length, 4);

  const entriesBuf = Buffer.alloc(frames.length * 16);
  let currentOffset = 6 + entriesBuf.length;

  frames.forEach((frame, idx) => {
    const entryOffset = idx * 16;
    entriesBuf[entryOffset] = frame.size >= 256 ? 0 : frame.size;
    entriesBuf[entryOffset + 1] = frame.size >= 256 ? 0 : frame.size;
    entriesBuf[entryOffset + 2] = 0; // Palette
    entriesBuf[entryOffset + 3] = 0; // Reserved
    entriesBuf.writeUInt16LE(1, entryOffset + 4); // Color planes
    entriesBuf.writeUInt16LE(32, entryOffset + 6); // Bits per pixel
    entriesBuf.writeUInt32LE(frame.data.length, entryOffset + 8);
    entriesBuf.writeUInt32LE(currentOffset, entryOffset + 12);
    currentOffset += frame.data.length;
  });

  return Buffer.concat([iconDir, entriesBuf, ...frames.map((f) => f.data)]);
}

/**
 * macOS .icns (Apple Icon Image) çok katmanlı ikili tamponu üretir.
 */
function buildIcnsBuffer(entries = DEFAULT_ICNS_ENTRIES) {
  const chunks = entries.map(([ostype, size]) => {
    const pngBuf = buildTrayPngBuffer(size);
    const chunkHeader = Buffer.alloc(8);
    chunkHeader.write(ostype, 0, 4, 'ascii');
    chunkHeader.writeUInt32BE(8 + pngBuf.length, 4);
    return Buffer.concat([chunkHeader, pngBuf]);
  });

  const bodyLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(8 + bodyLen, 4);

  return Buffer.concat([fileHeader, ...chunks]);
}

function resolveAppIconPath(platform = process.platform) {
  const ext = platform === 'win32' ? 'icon.ico' : platform === 'darwin' ? 'icon.icns' : 'icon.png';
  const candidates = [];

  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'assets', ext));
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', ext));
    candidates.push(path.join(process.resourcesPath, 'assets', 'icon.png'));
  }

  candidates.push(
    path.join(__dirname, '..', 'assets', ext),
    path.join(__dirname, '..', 'assets', 'icon.png'),
    path.join(__dirname, 'assets', ext),
    path.join(__dirname, 'assets', 'tray-icon.png')
  );

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function createTrayNativeImage(nativeImage, size = 32) {
  const primaryExt = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidatePaths = [];

  if (process.resourcesPath) {
    candidatePaths.push(
      path.join(process.resourcesPath, 'assets', primaryExt),
      path.join(process.resourcesPath, 'assets', 'icon.png')
    );
  }

  candidatePaths.push(
    path.join(__dirname, '..', 'assets', primaryExt),
    path.join(__dirname, '..', 'assets', 'icon.png'),
    path.join(__dirname, 'assets', 'tray-icon.png'),
    path.join(__dirname, '..', 'assets', 'tray-icon.png'),
    path.join(__dirname, '..', 'chrome-extension', 'icons', 'icon48.png'),
    path.join(__dirname, '..', 'chrome-extension', 'icons', 'icon16.png')
  );

  for (const filePath of candidatePaths) {
    try {
      if (fs.existsSync(filePath)) {
        const img = nativeImage.createFromPath(filePath);
        if (img && !img.isEmpty()) {
          return size ? img.resize({ width: size, height: size }) : img;
        }
      }
    } catch {
      // Gömülü PNG üretecine düş
    }
  }

  const pngBuffer = buildTrayPngBuffer(size || 32);
  return nativeImage.createFromBuffer(pngBuffer);
}

function createWindowIconNativeImage(nativeImage) {
  const iconPath = resolveAppIconPath(process.platform);
  if (iconPath) {
    try {
      const img = nativeImage.createFromPath(iconPath);
      if (img && !img.isEmpty()) {
        return img;
      }
    } catch {
      // fallback below
    }
  }
  return createTrayNativeImage(nativeImage, 256);
}

module.exports = {
  DEFAULT_ICO_SIZES,
  buildTrayPngBuffer,
  buildMultiLayerIcoBuffer,
  buildIcnsBuffer,
  resolveAppIconPath,
  createTrayNativeImage,
  createWindowIconNativeImage,
};
