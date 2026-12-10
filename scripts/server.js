const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec } = require('child_process');

const PORT = 8080;
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/manifest+json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const WEB_ROOT = path.join(__dirname, '..', 'web');
const ENV_PATH = path.join(__dirname, '..', '.env');

function readLocalEnv() {
  if (!fs.existsSync(ENV_PATH)) return {};
  const out = {};
  for (const raw of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim().toUpperCase();
    const v = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    const allowed = new Set([
      'AI_PROVIDER', 'GROQ_API_KEY', 'GROQ_MODEL',
      'GEMINI_API_KEY', 'GEMINI_MODEL',
      'OPENAI_API_KEY', 'OPENAI_MODEL',
      'CLAUDE_API_KEY', 'CLAUDE_MODEL',
      'DOCUMENT_AI_ENDPOINT', 'DOCUMENT_AI_TOKEN', 'PADDLE_OCR_URL'
    ]);
    if (allowed.has(k) && v) out[k] = v;
  }
  return out;
}

const server = http.createServer((req, res) => {
  let reqPath = req.url.split('?')[0];
  if (reqPath === '/__ocr/env') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(readLocalEnv()));
    return;
  }
  if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

  const safePath = path.normalize(reqPath).replace(/^(\.\.[\/\\])+/, '');
  const filePath = path.join(WEB_ROOT, safePath);

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*'
    });

    fs.createReadStream(filePath).pipe(res);
  });
});

// Find Local WiFi IP address
function getLocalIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return 'localhost';
}

server.listen(PORT, () => {
  const localIp = getLocalIp();
  console.log('=====================================================');
  console.log('   INVOICE MANAGEMENT & CLIENT CRM ENTERPRISE SUITE   ');
  console.log('=====================================================');
  console.log(`\n> Local PC App URL:   http://localhost:${PORT}`);
  console.log(`> Mobile / Phone URL:  http://${localIp}:${PORT}\n`);
  console.log('-----------------------------------------------------');
  console.log('Open the Mobile URL in Chrome on your phone to see');
  console.log('the native "Install App" button in Chrome!');
  console.log('Press Ctrl+C to stop the server anytime.');
  console.log('=====================================================\n');

  // Open Chrome in app mode or default browser
  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  if (fs.existsSync(chromePath)) {
    exec(`"${chromePath}" --app=http://localhost:${PORT}`);
  } else {
    exec(`start http://localhost:${PORT}`);
  }
});

