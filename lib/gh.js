import fs from 'node:fs';
import path from 'node:path';
import { findExecutable, runCommand, redact } from './util.js';

/**
 * Thin wrapper around the GitHub CLI. It never reads or stores gh's token:
 * authentication stays in gh's own keyring and every call is argv-safe.
 */
export class GhClient {
  constructor(options = {}) {
    this.configuredPath = options.ghPath || null;
    this.defaultTimeoutMs = options.timeoutMs || 90000;
    this._exe = undefined;
  }

  executable() {
    if (this._exe !== undefined) return this._exe;
    const candidates = [];
    if (this.configuredPath) candidates.push(this.configuredPath);
    if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'gh', 'bin', 'gh.exe'));
    if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, 'GitHub CLI', 'gh.exe'));
    if (process.env['ProgramFiles(x86)']) candidates.push(path.join(process.env['ProgramFiles(x86)'], 'GitHub CLI', 'gh.exe'));
    for (const candidate of candidates) { try { if (fs.statSync(candidate).isFile()) { this._exe = candidate; return candidate; } } catch {} }
    this._exe = findExecutable('gh', candidates) || null;
    return this._exe;
  }

  async command(args, options = {}) {
    const exe = this.executable();
    if (!exe) throw new Error('未找到 GitHub CLI（gh）。请安装 gh 并执行 gh auth login，或设置 ghPath 配置。');
    const result = await runCommand(exe, args, {
      timeoutMs: options.timeoutMs ?? this.defaultTimeoutMs,
      maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
      env: { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', CLICOLOR: '0', ...options.env },
      cwd: options.cwd,
      input: options.input,
    });
    return result;
  }

  async ok(args, options = {}) {
    const r = await this.command(args, options);
    if (r.timedOut) throw new Error(`GitHub CLI 操作超时：${args.slice(0, 2).join(' ')}`);
    if (r.limitExceeded) throw new Error('GitHub CLI 输出超过大小限制');
    if (r.code !== 0) throw new Error(`GitHub CLI 操作失败：${redact(r.stderr || r.stdout.toString('utf8')).slice(0, 1200)}`);
    return r;
  }

  async apiJson(endpoint, options = {}) {
    const r = await this.ok(['api', '-H', 'Accept: application/vnd.github+json', endpoint], options);
    const text = r.stdout.toString('utf8').trim();
    if (!text) return null;
    try { return JSON.parse(text); } catch { throw new Error(`GitHub API 返回了非 JSON 内容（${endpoint}）`); }
  }

  async apiJsonInput(method, endpoint, body, options = {}) {
    const r = await this.ok(['api', '--method', method, '-H', 'Accept: application/vnd.github+json', '--input', '-', endpoint], {
      ...options,
      input: Buffer.from(JSON.stringify(body), 'utf8'),
    });
    const text = r.stdout.toString('utf8').trim();
    if (!text) return null;
    try { return JSON.parse(text); } catch { throw new Error(`GitHub API 返回了非 JSON 内容（${endpoint}）`); }
  }

  async apiBuffer(endpoint, options = {}) {
    const accept = options.accept || 'application/vnd.github+json';
    const r = await this.ok(['api', '-H', `Accept: ${accept}`, endpoint], {
      ...options,
      maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
    });
    return r.stdout;
  }

  async login() {
    const r = await this.ok(['api', 'user', '--jq', '.login']);
    const login = r.stdout.toString('utf8').trim();
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) throw new Error('无法识别当前 GitHub 登录账号');
    return login;
  }

  async status() {
    const exe = this.executable();
    if (!exe) return { available: false, authenticated: false };
    const r = await this.command(['auth', 'status'], { timeoutMs: 15000 });
    return { available: true, authenticated: r.code === 0 };
  }
}
