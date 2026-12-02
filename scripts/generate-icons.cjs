const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_ICO_SIZES,
  buildTrayPngBuffer,
  buildMultiLayerIcoBuffer,
  buildIcnsBuffer,
} = require('../electron/trayIcon.cjs');

function generateAppIcons(targetAssetsDir = path.join(__dirname, '..', 'assets')) {
  fs.mkdirSync(targetAssetsDir, { recursive: true });

  const icoBuffer = buildMultiLayerIcoBuffer(DEFAULT_ICO_SIZES);
  const icnsBuffer = buildIcnsBuffer();
  const png256Buffer = buildTrayPngBuffer(256);

  const icoPath = path.join(targetAssetsDir, 'icon.ico');
  const icnsPath = path.join(targetAssetsDir, 'icon.icns');
  const pngPath = path.join(targetAssetsDir, 'icon.png');

  fs.writeFileSync(icoPath, icoBuffer);
  fs.writeFileSync(icnsPath, icnsBuffer);
  fs.writeFileSync(pngPath, png256Buffer);

  return {
    icoPath,
    icnsPath,
    pngPath,
    icoBytes: icoBuffer.length,
    icnsBytes: icnsBuffer.length,
    pngBytes: png256Buffer.length,
  };
}

if (require.main === module) {
  const res = generateAppIcons();
  console.log('[Icons] Özel TurboIDM uygulama simgeleri üretildi:', JSON.stringify(res));
}

module.exports = { generateAppIcons };
