const http = require('node:http');
const crypto = require('node:crypto');

const PORT = Number(process.env.DEMO_PORT) || 4567;
// 64 MB sanal test verisi (bellek dostu deterministik blok)
const BLOCK_SIZE = 64 * 1024;
const BLOCK = crypto.randomBytes(BLOCK_SIZE);

const FILES = {
  '/ubuntu-demo.iso': { size: 64 * 1024 * 1024, range: true, throttleKbps: 4096, type: 'application/octet-stream' },
  '/sample-movie-4k.mp4': { size: 48 * 1024 * 1024, range: true, throttleKbps: 3072, type: 'video/mp4' },
  '/teknik-rapor.pdf': { size: 12 * 1024 * 1024, range: false, throttleKbps: 2048, type: 'application/pdf' },
  '/proje-arsivi.zip': { size: 32 * 1024 * 1024, range: true, throttleKbps: 5120, type: 'application/zip' },
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const fileSpec = FILES[url.pathname];

  if (!fileSpec) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(
      [
        'TurboIDM Yerel Test Sunucusu Aktif!',
        '',
        'Aşağıdaki test bağlantılarını kopyalayıp uygulamada "Yeni URL Ekle" penceresine yapıştırabilirsiniz:',
        ...Object.entries(FILES).map(
          ([route, meta]) =>
            `  http://localhost:${PORT}${route}  (${Math.round(meta.size / 1048576)} MB - ${
              meta.range ? 'Accept-Ranges: bytes (8 Parça)' : 'Tek Kanal'
            })`
        ),
      ].join('\n')
    );
    return;
  }

  const total = fileSpec.size;

  if (req.method === 'HEAD') {
    const headers = {
      'Content-Length': total,
      'Content-Type': fileSpec.type,
    };
    if (fileSpec.range) headers['Accept-Ranges'] = 'bytes';
    res.writeHead(200, headers);
    return res.end();
  }

  let start = 0;
  let end = total - 1;
  let status = 200;

  if (fileSpec.range && req.headers.range) {
    const match = req.headers.range.match(/bytes=(\d+)-(\d+)?/);
    if (match) {
      start = parseInt(match[1], 10);
      end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
      status = 206;
    }
  }

  const length = end - start + 1;
  const headers = {
    'Content-Length': length,
    'Content-Type': fileSpec.type,
  };
  if (fileSpec.range) {
    headers['Accept-Ranges'] = 'bytes';
    if (status === 206) {
      headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
    }
  }

  res.writeHead(status, headers);

  let sent = 0;
  const bytesPerTick = Math.max(8192, Math.floor((fileSpec.throttleKbps * 1024) / 20)); // 50ms tick
  const timer = setInterval(() => {
    if (res.destroyed || sent >= length) {
      clearInterval(timer);
      if (!res.destroyed) res.end();
      return;
    }
    const toSend = Math.min(BLOCK_SIZE, bytesPerTick, length - sent);
    res.write(BLOCK.subarray(0, toSend));
    sent += toSend;
  }, 50);

  req.on('close', () => clearInterval(timer));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n[Demo Sunucu] http://localhost:${PORT} adresinde çalışıyor.`);
  console.log('Test URL örnekleri:');
  for (const route of Object.keys(FILES)) {
    console.log(` -> http://localhost:${PORT}${route}`);
  }
});
