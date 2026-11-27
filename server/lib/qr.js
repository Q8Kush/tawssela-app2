// QR code → SVG data URL (used to show the authenticator-app enrolment code). Encoder: vendored Kazuhiko Arase QRCode (MIT).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const QRCode = require('../vendor/QRCode/index.js');
const Level = require('../vendor/QRCode/QRErrorCorrectLevel.js');

export function qrSvgDataUrl(text, { scale = 6, margin = 4 } = {}) {
  const qr = new QRCode(-1, Level.M);
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), size = (n + margin * 2) * scale;
  let path = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += `M${(c + margin) * scale} ${(r + margin) * scale}h${scale}v${scale}h-${scale}z`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#0F0F11"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}
