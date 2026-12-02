const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

// CRC32 tablosu (ZIP Local & Central Directory için)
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

function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function encodeProtoBytesField(fieldNumber, dataBuf) {
  const tag = (fieldNumber << 3) | 2; // wire type 2 (length-delimited)
  return Buffer.concat([encodeVarint(tag), encodeVarint(dataBuf.length), dataBuf]);
}

function computeExtensionIdFromSpki(spkiDer) {
  const hash = crypto.createHash('sha256').update(spkiDer).digest();
  const crxId = hash.subarray(0, 16);
  const alphabet = 'abcdefghijklmnop';
  let extId = '';
  for (let i = 0; i < 16; i += 1) {
    extId += alphabet[(crxId[i] >> 4) & 0x0f];
    extId += alphabet[crxId[i] & 0x0f];
  }
  return { crxId, extensionId: extId };
}

function collectFilesRecursive(baseDir, relPrefix = '') {
  const entries = fs.readdirSync(baseDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  const results = [];
  for (const entry of entries) {
    const absPath = path.join(baseDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(absPath, relPath));
    } else if (entry.isFile()) {
      results.push({ absPath, relPath });
    }
  }
  return results;
}

/**
 * Standart PKZIP (Deflate) arşivi oluşturur.
 */
function createZipBufferFromDirectory(sourceDir) {
  const files = collectFilesRecursive(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // Sabit DOS zaman damgası (tekrarlanabilir deterministik arşiv için: 2026-01-01 00:00:00)
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const file of files) {
    const rawData = fs.readFileSync(file.absPath);
    const compressed = zlib.deflateRawSync(rawData, { level: 9 });
    const useDeflate = compressed.length < rawData.length;
    const payload = useDeflate ? compressed : rawData;
    const method = useDeflate ? 8 : 0;
    const fileCrc = crc32(rawData);
    const nameBuf = Buffer.from(file.relPath, 'utf-8');

    // Local File Header (30 + nameLen)
    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(fileCrc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    localParts.push(localHeader, payload);

    // Central Directory Header (46 + nameLen)
    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(fileCrc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // local header offset
    nameBuf.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Chromium CRX3 formatında imzalı paket üretir.
 */
function buildCrx3Buffer(zipBuf, privateKey, spkiDer, crxId) {
  // SignedData { bytes crx_id = 1; }
  const signedDataProto = encodeProtoBytesField(1, crxId);

  // "CRX3 SignedData\0" + uint32LE(signedDataProto.length) + signedDataProto + zipBuf
  const prefix = Buffer.from('CRX3 SignedData\x00', 'binary');
  const signedLenBuf = Buffer.alloc(4);
  signedLenBuf.writeUInt32LE(signedDataProto.length, 0);

  const dataToSign = Buffer.concat([prefix, signedLenBuf, signedDataProto, zipBuf]);
  const signature = crypto.sign('sha256', dataToSign, privateKey);

  // AsymmetricKeyProof { bytes public_key = 1; bytes signature = 2; }
  const keyProofProto = Buffer.concat([
    encodeProtoBytesField(1, spkiDer),
    encodeProtoBytesField(2, signature),
  ]);

  // CrxFileHeader { repeated AsymmetricKeyProof sha256_with_rsa = 2; bytes signed_header_data = 10000; }
  const crxFileHeaderProto = Buffer.concat([
    encodeProtoBytesField(2, keyProofProto),
    encodeProtoBytesField(10000, signedDataProto),
  ]);

  const magic = Buffer.from('Cr24', 'ascii');
  const version = Buffer.alloc(4);
  version.writeUInt32LE(3, 0); // CRX3
  const headerLen = Buffer.alloc(4);
  headerLen.writeUInt32LE(crxFileHeaderProto.length, 0);

  return Buffer.concat([magic, version, headerLen, crxFileHeaderProto, zipBuf]);
}

function packChromeExtension({
  rootDir = path.join(__dirname, '..'),
  extensionDir = path.join(rootDir, 'chrome-extension'),
  buildDir = path.join(rootDir, 'build'),
  outputCrxPath = path.join(rootDir, 'build', 'extension.crx'),
  metaJsonPath = path.join(rootDir, 'electron', 'extensionMeta.json'),
} = {}) {
  fs.mkdirSync(buildDir, { recursive: true });
  const keyPemPath = path.join(buildDir, 'extension-key.pem');

  let privateKey;
  if (fs.existsSync(keyPemPath)) {
    privateKey = crypto.createPrivateKey(fs.readFileSync(keyPemPath, 'utf-8'));
  } else {
    const generated = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    privateKey = generated.privateKey;
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    fs.writeFileSync(keyPemPath, pem, { encoding: 'utf-8', mode: 0o600 });
  }

  const publicKey = crypto.createPublicKey(privateKey);
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const pubKeyBase64 = spkiDer.toString('base64');
  const { crxId, extensionId } = computeExtensionIdFromSpki(spkiDer);

  // manifest.json içine sabit "key" alanını yaz ki hem .crx hem paketlenmemiş klasör aynı ID'yi alsın
  const manifestPath = path.join(extensionDir, 'manifest.json');
  const manifestObj = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  if (manifestObj.key !== pubKeyBase64) {
    manifestObj.key = pubKeyBase64;
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifestObj, null, 2)}\n`, 'utf-8');
  }

  const zipBuf = createZipBufferFromDirectory(extensionDir);
  const crxBuf = buildCrx3Buffer(zipBuf, privateKey, spkiDer, crxId);
  fs.mkdirSync(path.dirname(outputCrxPath), { recursive: true });
  fs.writeFileSync(outputCrxPath, crxBuf);

  const meta = {
    extensionId,
    version: manifestObj.version || '1.1.0',
    crxFileName: 'extension.crx',
    crxBytes: crxBuf.length,
  };

  if (metaJsonPath) {
    fs.mkdirSync(path.dirname(metaJsonPath), { recursive: true });
    fs.writeFileSync(metaJsonPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf-8');
  }

  return {
    ...meta,
    outputCrxPath,
    keyPemPath,
  };
}

if (require.main === module) {
  const res = packChromeExtension();
  console.log('[CRX3] Chrome/Edge uzantısı paketlendi:', JSON.stringify(res));
}

module.exports = {
  packChromeExtension,
  computeExtensionIdFromSpki,
  createZipBufferFromDirectory,
  buildCrx3Buffer,
};
