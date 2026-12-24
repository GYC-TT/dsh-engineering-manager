import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

export const APP_NAME = 'dsh-engineering-manager';
export const PROJECT_MARKER = '.dsh-project.json';

export function nowIso() { return new Date().toISOString(); }

export function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); return dir; }

export function exists(p) { try { fs.accessSync(p); return true; } catch { return false; } }

export function safeJsonRead(file, fallback = undefined) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (error) {
    if (error?.code === 'ENOENT') return fallback;
    throw new Error(`无法读取 JSON 文件 ${file}: ${error.message}`);
  }
}

export function writeFileAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  try { fs.renameSync(tmp, file); }
  catch (error) { try { fs.unlinkSync(tmp); } catch {} throw error; }
}

export function writeJsonAtomic(file, value) {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

export function sha256(data) { return crypto.createHash('sha256').update(data).digest('hex'); }

export function gitBlobSha(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  return crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export function canonicalPath(p) {
  const resolved = path.resolve(String(p));
  try { return fs.realpathSync.native(resolved); } catch { return resolved; }
}

export function samePath(a, b) {
  if (!a || !b) return false;
  const x = path.resolve(String(a));
  const y = path.resolve(String(b));
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

export function isWithin(parent, candidate) {
  if (!parent || !candidate) return false;
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function assertWithin(parent, candidate, label = '路径') {
  const resolved = path.resolve(candidate);
  if (!isWithin(parent, resolved)) {
    throw new Error(`${label}不在允许的目录内：${resolved}`);
  }
  return resolved;
}

export function toPosix(p) { return String(p).replace(/\\/g, '/'); }

export function fromPosixRel(p) {
  return String(p).replace(/\\/g, '/').split('/').filter(Boolean).join(path.sep);
}

export function safeRelPath(raw, label = '相对路径') {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error(`${label}不能为空`);
  const value = raw.replace(/\\/g, '/').trim();
  if (value.includes('\0') || value.includes('\n') || value.includes('\r')) throw new Error(`${label}含非法控制字符`);
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value) || value.startsWith('~')) throw new Error(`${label}必须为相对路径`);
  const segments = value.split('/');
  if (segments.some(s => s === '' || s === '.' || s === '..')) throw new Error(`${label}含非法片段：${raw}`);
  for (const segment of segments) validateWindowsSegment(segment, label);
  return segments.join('/');
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export function validateWindowsSegment(segment, label = '名称') {
  if (typeof segment !== 'string' || segment.length === 0 || segment.length > 160) throw new Error(`${label}片段长度非法`);
  if (/[<>:"|?*\u0000-\u001f]/.test(segment)) throw new Error(`${label}含 Windows 不允许的字符`);
  if (/[. ]$/.test(segment)) throw new Error(`${label}不能以空格或句点结尾`);
  if (WINDOWS_RESERVED.test(segment)) throw new Error(`${label}使用了 Windows 保留名称：${segment}`);
  return segment;
}

export function slugify(input, fallback = 'project', maxLength = 48) {
  let value = String(input ?? '').normalize('NFKC').trim().toLowerCase();
  value = value.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[._-]+|[._-]+$/g, '').replace(/-{2,}/g, '-');
  if (!value) value = fallback;
  if (value.length > maxLength) value = value.slice(0, maxLength).replace(/[-._]+$/g, '');
  if (!value) value = fallback;
  if (WINDOWS_RESERVED.test(value)) value = `${fallback}-${value}`;
  return value;
}

export function asciiSlug(input, fallback = 'project', maxLength = 64) {
  let value = String(input ?? '').normalize('NFKD').replace(/[^\x00-\x7F]/g, '').toLowerCase();
  value = value.replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+|[._-]+$/g, '').replace(/-{2,}/g, '-');
  if (!value) value = fallback;
  if (value.length > maxLength) value = value.slice(0, maxLength).replace(/[-._]+$/g, '');
  if (!value) value = fallback;
  if (WINDOWS_RESERVED.test(value)) value = `${fallback}-${value}`;
  return value;
}

export function redact(text) {
  return String(text ?? '')
    .replace(/gh[pousr]_[A-Za-z0-9_]{12,}/g, 'gh*_REDACTED')
    .replace(/github_pat_[A-Za-z0-9_]{12,}/g, 'github_pat_REDACTED')
    .replace(/(?:Bearer|token)\s+[A-Za-z0-9._~+/=-]{16,}/gi, '$1 REDACTED')
    .replace(/(https?:\/\/)[^/@\s]+@/g, '$1***@');
}

export function sanitizeRemoteUrl(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    if (u.username || u.password) { u.username = ''; u.password = ''; }
    return u.toString().replace(/\/$/, '.git') === u.toString() ? u.toString() : u.toString().replace(/\/+$/, '');
  } catch { return redact(url); }
}

/** Parse NUL-separated output from git into paths. */
export function splitNul(buffer) {
  return buffer.toString('utf8').split('\0').filter(Boolean);
}

export function findExecutable(name, extraCandidates = []) {
  const candidates = [...extraCandidates];
  if (process.env.PATH) {
    const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
    for (const dir of process.env.PATH.split(path.delimiter)) {
      if (!dir) continue;
      for (const ext of exts) candidates.push(path.join(dir, name + (name.toLowerCase().endsWith(ext.toLowerCase()) ? '' : ext)));
    }
  }
  for (const candidate of candidates) {
    try { if (candidate && fs.statSync(candidate).isFile()) return candidate; } catch {}
  }
  return null;
}

const MAX_FINAL_STDERR = 256 * 1024;

export function runCommand(command, args, options = {}) {
  const {
    cwd, timeoutMs = 60000, maxBuffer = 16 * 1024 * 1024, env = {}, input,
  } = options;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd, env: { ...process.env, ...env }, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: redact(error.message), limitExceeded: false, timedOut: false, signal: null });
      return;
    }
    let out = []; let outBytes = 0; let err = ''; let limitExceeded = false; let timedOut = false; let settled = false;
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; try { child.kill(); } catch {} }, timeoutMs) : null;
    function finish(code, signal) {
      if (settled) return; settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: redact(err.slice(-MAX_FINAL_STDERR)), limitExceeded, timedOut, signal });
    }
    child.on('error', (error) => { err += `\n${error.message}`; finish(-1, null); });
    child.on('close', (code, signal) => finish(code ?? -1, signal));
    child.stdout.on('data', chunk => {
      outBytes += chunk.length;
      if (outBytes > maxBuffer) { limitExceeded = true; try { child.kill(); } catch {} return; }
      out.push(chunk);
    });
    child.stderr.on('data', chunk => { if (err.length < MAX_FINAL_STDERR) err += chunk.toString('utf8'); });
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

export function errorMessage(error) { return redact(error?.message ?? error ?? 'unknown error'); }

export function isDirectory(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
export function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }

export function fileSize(p) { try { return fs.statSync(p).size; } catch { return 0; } }

export async function mapLimit(items, limit, fn) {
  const result = new Array(items.length);
  let index = 0;
  async function worker() {
    while (true) {
      const current = index++;
      if (current >= items.length) return;
      result[current] = await fn(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length || 1) }, () => worker()));
  return result;
}

export function normalizeText(value, max = 4000) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

export function truncateMiddle(text, max = 800) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return s.slice(0, max / 2) + '\n…\n' + s.slice(-max / 2);
}
