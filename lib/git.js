import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ensureDir, exists, findExecutable, runCommand, redact, samePath, splitNul, sanitizeRemoteUrl,
  toPosix, asciiSlug, isWithin, fileSize, writeFileAtomic, canonicalPath,
} from './util.js';

export class GitSafetyError extends Error {
  constructor(message, code, issues = []) {
    super(message);
    this.name = 'GitSafetyError';
    this.code = code;
    this.issues = issues;
  }
}

export function defaultGitignore(extraPatterns = []) {
  const base = [
    '# dsh-engineering-manager: 安全忽略规则（可按工程需要调整）',
    'node_modules/',
    '.env',
    '.env.*',
    '!.env.example',
    '!.env.sample',
    '!.env.template',
    '*.log',
    '*.tmp',
    '*.pem',
    '*.key',
    '*.p12',
    '*.pfx',
    '.dsh-downloads/',
    '.DS_Store',
    'Thumbs.db',
  ];
  return [...new Set([...base, ...extraPatterns.filter(p => typeof p === 'string' && p.trim() && !p.includes('\n') && !p.includes('\r')).map(p => p.trim())])].join('\n') + '\n';
}

export function prepareGitignore(projectPath, extraPatterns = []) {
  const file = path.join(projectPath, '.gitignore');
  if (exists(file)) return { path: file, created: false, updated: false };
  writeFileAtomic(file, defaultGitignore(extraPatterns));
  return { path: file, created: true, updated: false };
}

const SECRET_RULES = [
  { id: 'private-key-block', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/ },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { id: 'openai-style-key', re: /\bsk-[A-Za-z0-9_-]{24,}\b/ },
  { id: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  {
    id: 'credential-assignment',
    re: new RegExp("\\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|password|secret)\\b\\s*[:=]\\s*['\"][A-Za-z0-9_\\-./+=]{24,}['\"]", 'i'),
    ignore: /example|placeholder|your[_-]|change[_-]?me|redacted|fake|dummy|<[^>]+>|\$\{/i,
  },
];

export function secretFileReason(relPath) {
  const base = path.basename(relPath).toLowerCase();
  const normalized = toPosix(relPath).toLowerCase();
  if (base === '.env' || (base.startsWith('.env.') && !/^\.env\.(?:example|sample|template)$/i.test(base))) return 'env-file';
  if (/\.(?:pem|key|p12|pfx|jks|kdbx|ppk)$/i.test(base)) return 'secret-key-file';
  if (/^(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.pub)?$/.test(base) && !base.endsWith('.pub')) return 'ssh-private-key';
  if (['.npmrc', '.netrc', '.yarnrc.yml', '.credentials.yaml', '.credentials.yml', 'credentials.json', 'service-account.json'].includes(base)) return 'credential-file';
  if (/^(?:secrets?|credentials?)(?:[._-].*)?$/i.test(base) && /\.(?:json|ya?ml|txt|env|ini|conf|toml)$/i.test(base)) return 'credential-file';
  if (/(?:^|[._-])api[ _-]?key[._-].*\.txt$/i.test(base)) return 'api-key-file';
  if (normalized.includes('/.aws/credentials') || normalized.includes('/.ssh/id_')) return 'credential-file';
  return null;
}

export function findSecretInText(text) {
  for (const rule of SECRET_RULES) {
    const match = rule.re.exec(text);
    if (match && (!rule.ignore || !rule.ignore.test(match[0]))) return rule.id;
  }
  return null;
}

export function createGitService(options = {}) {
  const gitCandidates = [
    options.gitPath,
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git', 'cmd', 'git.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'cmd', 'git.exe'),
  ].filter(Boolean);
  let executable = gitCandidates.find(c => { try { return fs.statSync(c).isFile(); } catch { return false; } });
  if (!executable) executable = findExecutable('git', gitCandidates);
  const maxFileBytes = options.maxFileBytes ?? 10 * 1024 * 1024;
  const maxCommitBytes = options.maxCommitBytes ?? 50 * 1024 * 1024;
  const scanTextBytes = options.scanTextBytes ?? 2 * 1024 * 1024;

  async function raw(cwd, args, extra = {}) {
    if (!executable) return { code: -1, stdout: Buffer.alloc(0), stderr: '未找到 git 可执行文件', limitExceeded: false, timedOut: false };
    return runCommand(executable, ['-C', cwd, ...args], {
      timeoutMs: extra.timeoutMs ?? 60000,
      maxBuffer: extra.maxBuffer ?? 8 * 1024 * 1024,
      env: { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...(extra.env || {}) },
      input: extra.input,
    });
  }

  async function git(cwd, args, extra = {}) {
    const r = await raw(cwd, args, extra);
    if (r.timedOut) throw new Error(`Git 操作超时：git ${args[0]}`);
    if (r.limitExceeded) throw new Error(`Git 输出超过大小限制：git ${args[0]}`);
    if (r.code !== 0) {
      throw new Error(`git ${args.slice(0, 2).join(' ')} 失败：${redact(r.stderr || r.stdout.toString('utf8')).slice(0, 1200)}`);
    }
    return r;
  }

  function hasOwnRepo(projectPath) {
    return exists(path.join(projectPath, '.git'));
  }

  async function gitStatus(projectPath) {
    projectPath = canonicalPath(projectPath);
    if (!hasOwnRepo(projectPath)) {
      return { initialized: false, clean: null, branch: null, head: null, remoteUrl: null };
    }
    const top = await raw(projectPath, ['rev-parse', '--show-toplevel']);
    if (top.code !== 0 || !samePath(top.stdout.toString('utf8').trim(), projectPath)) {
      return { initialized: false, clean: null, branch: null, head: null, remoteUrl: null, parentRepo: top.code === 0 ? top.stdout.toString('utf8').trim() : null };
    }
    const state = { initialized: true, clean: true, branch: null, head: null, remoteUrl: null, ahead: 0, behind: 0 };
    const branch = await raw(projectPath, ['symbolic-ref', '--short', '-q', 'HEAD']);
    if (branch.code === 0) state.branch = branch.stdout.toString('utf8').trim();
    const log = await raw(projectPath, ['log', '-1', '--format=%H%x00%s%x00%cI']);
    if (log.code === 0 && log.stdout.length) {
      const [hash, subject, date] = log.stdout.toString('utf8').split('\0');
      state.head = { hash: hash?.trim(), shortHash: hash?.trim().slice(0, 7), subject: subject?.trim(), date: date?.trim() };
    }
    const count = await raw(projectPath, ['rev-list', '--count', 'HEAD']);
    state.commitCount = count.code === 0 ? Number(count.stdout.toString('utf8').trim()) || 0 : 0;
    const status = await raw(projectPath, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    let staged = 0, unstaged = 0, untracked = 0, conflicts = 0;
    if (status.code === 0) {
      const parts = splitNul(status.stdout);
      for (let i = 0; i < parts.length; i++) {
        const item = parts[i];
        if (item.length < 4) continue;
        const x = item[0], y = item[1];
        if (x === '?' && y === '?') untracked++;
        else if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) conflicts++;
        else {
          if (x !== ' ' && x !== '?') staged++;
          if (y !== ' ' && y !== '?') unstaged++;
        }
        if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++;
      }
      state.staged = staged; state.unstaged = unstaged; state.untracked = untracked; state.conflicts = conflicts;
      state.clean = staged + unstaged + untracked + conflicts === 0;
    } else {
      state.clean = null;
    }
    const remote = await raw(projectPath, ['remote', 'get-url', 'origin']);
    if (remote.code === 0) state.remoteUrl = sanitizeRemoteUrl(remote.stdout.toString('utf8').trim());
    const upstream = await raw(projectPath, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
    if (upstream.code === 0) {
      state.upstream = upstream.stdout.toString('utf8').trim();
      const ab = await raw(projectPath, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']);
      if (ab.code === 0) {
        const [ahead, behind] = ab.stdout.toString('utf8').trim().split(/\s+/).map(Number);
        state.ahead = Number.isFinite(ahead) ? ahead : 0;
        state.behind = Number.isFinite(behind) ? behind : 0;
      }
    }
    return state;
  }

  function checkNestedParent(projectPath) {
    let parent = path.dirname(path.resolve(projectPath));
    while (parent && parent !== path.dirname(parent)) {
      if (exists(path.join(parent, '.git'))) return parent;
      parent = path.dirname(parent);
    }
    return null;
  }

  async function initGit(projectPath, initOptions = {}) {
    projectPath = canonicalPath(projectPath);
    if (!executable) throw new Error('未找到 git，请先安装 Git 或配置 gitPath。');
    if (hasOwnRepo(projectPath)) return { alreadyInitialized: true, init: {}, gitignore: prepareGitignore(projectPath, initOptions.extraIgnore || []), status: await gitStatus(projectPath) };
    if (!initOptions.allowNested) {
      const parentRepo = checkNestedParent(projectPath);
      if (parentRepo) {
        throw new GitSafetyError(`该工程位于另一个 Git 仓库内（${parentRepo}），默认不创建嵌套仓库。请改用父仓库管理，或显式传入 allowNested=true 并确保父仓库忽略该子目录。`, 'NESTED_REPOSITORY', [{ kind: 'nested-parent', path: parentRepo }]);
      }
    }
    const init = await raw(projectPath, ['init', '-b', 'main']);
    if (init.code !== 0) {
      const fallback = await raw(projectPath, ['init']);
      if (fallback.code !== 0) throw new Error(`git init 失败：${redact(init.stderr || init.stdout.toString('utf8')).slice(0, 800)}`);
      await raw(projectPath, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    }
    const gitignore = initOptions.writeGitignore === false
      ? { path: path.join(projectPath, '.gitignore'), created: false, updated: false }
      : prepareGitignore(projectPath, initOptions.extraIgnore || []);
    await raw(projectPath, ['config', 'core.quotepath', 'false']);
    return { alreadyInitialized: false, gitignore, status: await gitStatus(projectPath) };
  }

  async function candidatePaths(projectPath) {
    const paths = new Set();
    for (const args of [
      ['diff', '--name-only', '-z'],
      ['diff', '--cached', '--name-only', '-z'],
      ['ls-files', '--others', '--exclude-standard', '-z'],
    ]) {
      const r = await raw(projectPath, args);
      if (r.code !== 0) throw new Error(`读取待提交文件失败：${redact(r.stderr).slice(0, 600)}`);
      for (const p of splitNul(r.stdout)) paths.add(p);
    }
    return [...paths].sort();
  }

  async function inspectForCommit(projectPath, extra = {}) {
    const paths = await candidatePaths(projectPath);
    const issues = [];
    let total = 0;
    const scanLimit = extra.scanTextBytes ?? scanTextBytes;
    const perFileLimit = extra.maxFileBytes ?? maxFileBytes;
    const commitLimit = extra.maxCommitBytes ?? maxCommitBytes;
    for (const rel of paths) {
      const abs = path.join(projectPath, rel);
      let st;
      try { st = fs.lstatSync(abs); } catch { continue; }
      if (!st.isFile()) continue;
      if (st.size > perFileLimit) issues.push({ code: 'LARGE_FILE', path: rel, size: st.size, limit: perFileLimit });
      total += st.size;
      const reason = secretFileReason(rel);
      if (reason) { issues.push({ code: 'SECRET_FILE', path: rel, rule: reason }); continue; }
      if (st.size <= scanLimit) {
        const data = fs.readFileSync(abs);
        if (!data.includes(0)) {
          const found = findSecretInText(data.toString('utf8'));
          if (found) issues.push({ code: 'SECRET_CONTENT', path: rel, rule: found });
        }
      }
    }
    if (total > commitLimit) issues.push({ code: 'COMMIT_TOO_LARGE', totalBytes: total, limit: commitLimit });
    return { paths, issues, totalBytes: total };
  }

  async function commitGit(projectPath, message, commitOptions = {}) {
    projectPath = canonicalPath(projectPath);
    if (typeof message !== 'string' || !message.trim()) throw new Error('提交说明不能为空');
    if (message.length > 4000) throw new Error('提交说明过长（最多 4000 字符）');
    if (!hasOwnRepo(projectPath)) throw new GitSafetyError('工程尚未初始化 Git。请先通过评审并执行 init。', 'NOT_A_REPO');
    const before = await gitStatus(projectPath);
    if (before.clean) return { committed: false, reason: 'clean', status: before };
    if (before.conflicts) throw new GitSafetyError('工作区存在未解决的合并冲突，拒绝自动提交。', 'CONFLICTS', [{ code: 'CONFLICTS', count: before.conflicts }]);
    const inspection = await inspectForCommit(projectPath, commitOptions);
    if (inspection.issues.length) {
      const summary = inspection.issues.slice(0, 12).map(i => {
        if (i.code === 'LARGE_FILE' || i.code === 'COMMIT_TOO_LARGE') return `${i.code}: ${i.path || 'total'} ${Math.round((i.size || i.totalBytes) / 1024 / 1024 * 10) / 10} MB`;
        return `${i.code}: ${i.path} [${i.rule}]`;
      }).join('; ');
      throw new GitSafetyError(`提交前安全检查未通过（未暂存任何文件）：${summary}`, 'UNSAFE_COMMIT', inspection.issues);
    }
    await git(projectPath, ['add', '-A', '--', '.']);
    // Keep the message byte-for-byte without an appended newline. This keeps
    // local commit hashes identical to commits created through GitHub's Git
    // Data API (used only as a transport fallback when github.com HTTPS is
    // unreachable), without altering what the user sees in the message.
    const messageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-commit-msg-'));
    const messageFile = path.join(messageDir, 'message.txt');
    let commit;
    try {
      fs.writeFileSync(messageFile, message.trim(), 'utf8');
      commit = await raw(projectPath, ['commit', '--cleanup=verbatim', '-F', messageFile], { timeoutMs: 120000 });
    } finally {
      try { fs.rmSync(messageDir, { recursive: true, force: true }); } catch {}
    }
    if (commit.code !== 0) {
      throw new Error(`git commit 失败：${redact(commit.stderr || commit.stdout.toString('utf8')).slice(0, 1200)}`);
    }
    const after = await gitStatus(projectPath);
    return { committed: true, filesChanged: inspection.paths.length, bytes: inspection.totalBytes, commit: after.head, status: after };
  }

  async function addAndCommitPaths(projectPath, relPaths, message) {
    projectPath = path.resolve(projectPath);
    const safePaths = relPaths.map(p => {
      const abs = path.resolve(projectPath, p);
      if (!isWithin(projectPath, abs)) throw new Error('提交路径超出仓库目录');
      return p;
    });
    const check = await raw(projectPath, ['status', '--porcelain=v1', '-z', '--', ...safePaths]);
    if (check.code !== 0) return { committed: false, reason: 'not-a-repo' };
    if (!check.stdout.length) return { committed: false, reason: 'clean' };
    await git(projectPath, ['add', '--', ...safePaths]);
    const diff = await raw(projectPath, ['diff', '--cached', '--quiet']);
    if (diff.code === 0) return { committed: false, reason: 'clean' };
    const messageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-registry-msg-'));
    const messageFile = path.join(messageDir, 'message.txt');
    let commit;
    try {
      fs.writeFileSync(messageFile, String(message).trim(), 'utf8');
      commit = await raw(projectPath, ['commit', '--cleanup=verbatim', '-F', messageFile], { timeoutMs: 120000 });
    } finally {
      try { fs.rmSync(messageDir, { recursive: true, force: true }); } catch {}
    }
    if (commit.code !== 0) throw new Error(`登记库自动提交失败：${redact(commit.stderr || commit.stdout.toString('utf8')).slice(0, 800)}`);
    const status = await gitStatus(projectPath);
    return { committed: true, commit: status.head };
  }

  async function pushGit(projectPath, pushOptions = {}) {
    projectPath = canonicalPath(projectPath);
    const status = await gitStatus(projectPath);
    if (!status.initialized) throw new Error('工程尚未初始化 Git。');
    if (!status.remoteUrl) throw new Error('工程尚未配置 origin 远程仓库。');
    if (!status.head) throw new Error('工程还没有可推送的提交。');
    const args = ['push', '-u', 'origin', 'HEAD'];
    const r = await raw(projectPath, args, { timeoutMs: pushOptions.timeoutMs ?? 180000 });
    if (r.timedOut) throw new Error('git push 超时，请检查网络或稍后重试。');
    if (r.code !== 0) throw new Error(`git push 失败：${redact(r.stderr || r.stdout.toString('utf8')).slice(0, 1500)}`);
    return { pushed: true, status: await gitStatus(projectPath), output: redact(r.stderr || r.stdout.toString('utf8')).slice(0, 1000) };
  }

  return {
    executable, raw, git, hasOwnRepo, gitStatus, initGit, inspectForCommit, commitGit,
    addAndCommitPaths, pushGit, checkNestedParent,
  };
}
