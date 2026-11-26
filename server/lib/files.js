// File uploads delivered as data URLs (JSON body). Public = product/banner images; private = KYC documents.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { bad } from './http.js';

const IMAGE = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const DOCS = { ...IMAGE, 'application/pdf': '.pdf' };

// Magic-byte check so the declared MIME type matches the content.
function sniff(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  return null;
}

/**
 * @param {string} dataUrl
 * @param {{ visibility: 'public'|'private', field: string }} opts
 * @returns {{ fileName: string, mime: string, url: string }}
 */
export function saveDataUrl(dataUrl, { visibility, field }) {
  const m = typeof dataUrl === 'string' && dataUrl.match(/^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw bad(`${field}: ملف غير صالح`);
  const allowed = visibility === 'public' ? IMAGE : DOCS;
  const buf = Buffer.from(m[2], 'base64');
  const mime = sniff(buf);
  if (!mime || !allowed[mime] || mime !== m[1]) throw bad(`${field}: نوع الملف غير مدعوم (${Object.keys(allowed).join(', ')})`);
  if (buf.length > config.maxUploadBytes) throw bad(`${field}: الحد الأقصى لحجم الملف ${config.maxUploadBytes / 1048576} ميجابايت`);
  const dir = visibility === 'public' ? config.publicUploads : config.privateUploads;
  fs.mkdirSync(dir, { recursive: true });
  const fileName = crypto.randomBytes(12).toString('hex') + allowed[mime];
  fs.writeFileSync(path.join(dir, fileName), buf);
  return { fileName, mime, url: visibility === 'public' ? `/uploads/${fileName}` : fileName };
}

export const privatePath = (name) => {
  if (!/^[a-f0-9]{24}\.(jpg|png|webp|pdf)$/.test(name)) return null;
  return path.join(config.privateUploads, name);
};
