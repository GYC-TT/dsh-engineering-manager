import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {
  ensureDir, exists, nowIso, sha256, gitBlobSha, safeRelPath, fromPosixRel, assertWithin, isWithin,
  validateWindowsSegment, errorMessage, writeJsonAtomic, writeFileAtomic, redact,
} from './util.js';

const GITHUB_RESERVED_OWNERS = new Set([
  'features', 'marketplace', 'topics', 'sponsors', 'settings', 'login', 'signup', 'orgs', 'enterprise', 'about',
  'pricing', 'security', 'customer-stories', 'readme', 'apps', 'explore', 'trending', 'collections', 'events',
  'notifications', 'new', 'organizations', 'site', 'pages', 'github', 'search', 'copilot',
]);
const REPO_PART_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const REF_RE = /^[A-Za-z0-9._\/-]{1,200}$/;

export function parseRepo(repo) {
  if (typeof repo !== 'string') throw new Error('repo 必须为 owner/name 形式');
  const trimmed = repo.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || trimmed.includes('@') || trimmed.includes('\\') || trimmed.includes('?') || trimmed.includes('#')) throw new Error('repo 只接受 owner/name 形式，不接受 URL、SSH 地址或查询串');
  const value = trimmed.replace(/\.git$/i, '').replace(/\/+$/, '');
  const parts = value.split('/');
  if (parts.length !== 2) throw new Error('repo 必须且只能为 owner/name 形式');
  const [owner, name] = parts;
  if (!REPO_PART_RE.test(owner) || !REPO_PART_RE.test(name) || name === '.' || name === '..' || owner === '.' || owner === '..') throw new Error('repo 的 owner/name 非法，必须为 owner/name 形式');
  return { owner, name, full: `${owner}/${name}` };
}

export function extractGitHubRefs(text, source = 'text') {
  const out = [];
  if (typeof text !== 'string' || !text) return out;
  const seen = new Set();
  const add = (ref) => {
    if (!ref || !ref.repo) return;
    const parts = ref.repo.split('/');
    if (parts.length !== 2) return;
    const owner = parts[0].toLowerCase();
    if (GITHUB_RESERVED_OWNERS.has(owner) || !REPO_PART_RE.test(parts[0]) || !REPO_PART_RE.test(parts[1])) return;
    if (parts[1] === '.' || parts[1] === '..') return;
    const key = [ref.repo.toLowerCase(), ref.kind || '', ref.ref || '', ref.path || '', ref.tag || '', ref.asset || ''].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...ref, source });
  };
  const scanUrl = (match) => {
    const owner = match[1]; const repo = match[2].replace(/\.git$/i, '');
    const rest = (match[3] || '').replace(/[.,;:]+$/, '');
    let ref = { repo: `${owner}/${repo}`, kind: 'repository' };
    const segs = rest.split('/').filter(Boolean);
    if (segs[0] === 'blob' || segs[0] === 'raw') { ref = { repo: ref.repo, kind: 'raw', ref: decodeURIComponent(segs[1] || ''), path: segs.slice(2).map(decodeURIComponent).join('/') }; }
    else if (segs[0] === 'tree') ref = { repo: ref.repo, kind: 'tree', ref: decodeURIComponent(segs[1] || ''), path: segs.slice(2).map(decodeURIComponent).join('/') };
    else if (segs[0] === 'releases' && segs[1] === 'tag') ref = { repo: ref.repo, kind: 'release', tag: decodeURIComponent(segs[2] || '') };
    else if (segs[0] === 'releases' && segs[1] === 'download') ref = { repo: ref.repo, kind: 'release', tag: decodeURIComponent(segs[2] || ''), asset: decodeURIComponent(segs.slice(3).join('/')) };
    add(ref);
  };
  const urlRe = /(?:git\+)?https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/([A-Za-z0-9_.-]{1,100})(?:\.git)?([^\s)\]"'<>]*)/gi;
  let m; while ((m = urlRe.exec(text))) scanUrl(m);
  const shortRe = /\bgithub:([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/([A-Za-z0-9_.-]{1,100})(?:#([A-Za-z0-9._\/-]{1,150}))?/gi;
  while ((m = shortRe.exec(text))) add({ repo: `${m[1]}/${m[2].replace(/\.git$/i, '')}`, kind: 'repository', ref: m[3] || undefined });
  const sshRe = /\bgit@github\.com:([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?(?=[\s"'<>]|$)/gi;
  while ((m = sshRe.exec(text))) add({ repo: `${m[1]}/${m[2]}`, kind: 'repository' });
  return out;
}

function readBounded(file, maxBytes = 512 * 1024) {
  try { const st = fs.statSync(file); if (!st.isFile() || st.size > maxBytes) return ''; return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

export function scanNeedSignals(projectPath) {
  const paths = [];
  const scanFile = (rel) => { const abs = path.join(projectPath, fromPosixRel(rel)); const text = readBounded(abs, 1024 * 1024); if (text) { paths.push(rel); return text; } return ''; };
  let pkg = null;
  const pkgText = scanFile('package.json');
  if (pkgText) { try { pkg = JSON.parse(pkgText.replace(/^\uFEFF/, '')); } catch {} }
  const manifestsScanned = paths.slice();
  const refs = [];
  const pushRefs = (text, source) => { for (const r of extractGitHubRefs(text, source)) refs.push({ ...r, strength: source === 'package.json' || source === 'pyproject.toml' || source.startsWith('requirements') ? 'manifest' : 'doc' }); };
  let dependencyCount = 0; const missingDependencies = [];
  if (pkg && typeof pkg === 'object') {
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) };
    dependencyCount = Object.keys(deps).length;
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec === 'string' && /(?:github:|git\+ssh:\/\/git@github\.com\/|git\+https:\/\/github\.com\/|^git:\/\/github\.com\/)/i.test(spec)) {
        for (const r of extractGitHubRefs(spec, 'package.json')) refs.push({ ...r, packageName: name, strength: 'manifest' });
      }
      if (!exists(path.join(projectPath, 'node_modules', ...name.split('/')))) missingDependencies.push(name);
    }
    if (pkg.resolutions || pkg.overrides) {
      const extra = JSON.stringify({ r: pkg.resolutions || {}, o: pkg.overrides || {} });
      for (const r of extractGitHubRefs(extra, 'package.json')) refs.push({ ...r, strength: 'manifest' });
    }
  }
  for (const rel of ['pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'environment.yml', 'conda.yml', 'Pipfile']) {
    const text = scanFile(rel); if (text) pushRefs(text, rel);
  }
  const docCandidates = ['README.md', 'README.zh.md', 'README.txt', 'CONTRIBUTING.md', 'docs/README.md'];
  if (exists(path.join(projectPath, 'docs')) && fs.statSync(path.join(projectPath, 'docs')).isDirectory()) {
    try { for (const e of fs.readdirSync(path.join(projectPath, 'docs'), { withFileTypes: true })) if (e.isFile() && /\.(?:md|txt)$/i.test(e.name)) docCandidates.push(`docs/${e.name}`); } catch {}
  }
  for (const rel of [...new Set(docCandidates)].slice(0, 25)) { const text = scanFile(rel); if (text) pushRefs(text, rel); }
  const dedup = new Map();
  for (const r of refs) {
    const key = [r.repo?.toLowerCase(), r.kind || '', r.ref || '', r.path || '', r.tag || '', r.asset || ''].join('|');
    if (!dedup.has(key)) dedup.set(key, r);
  }
  return { refs: [...dedup.values()].slice(0, 40), dependencyCount, missingDependencies, manifestsScanned: [...new Set([...manifestsScanned, ...paths.filter(p => /^(?:pyproject\.toml|requirements|Pipfile|environment\.yml|conda\.yml)/.test(p))])], packageName: pkg?.name || null };
}

const NEED_QUESTION_RE = /(?:是否|需不需要|要不要|有没有必要|是不是|能否|是否可以|判断|评估|有没有需要|whether|should\s+(?:we|i)|do\s+we\s+need|is\s+it\s+necessary)/i;
const NEED_VERB_RE = /(?:需要|需|必须|缺少|缺|要下载|导入|引入|集成|安装|拉取|克隆|依赖|使用.*(?:仓库|源码|release)|download|clone|fetch|install|require|need|depend\s+on|integrate|add\s+dependency)/i;
const NEED_NEGATION_RE = /(?:不需要|无需|不用|不必|不需要下载|无需下载|不用下载|已有本地|本地已有|已有本地副本|已经安装|已安装|本地实现|本地替代|离线|内网|断网|禁止联网|不要联网|no\s+need|not\s+needed|already\s+(?:have|installed)|local\s+(?:copy|alternative)|offline|air[- ]?gapped|avoid\s+github|don'?t\s+download)/i;
const NEED_GITHUB_RE = /(?:github|git\s*hub|开源仓库|上游仓库|release\s*资产|发布资产|源码仓库)/i;

export function assessNeed(project, input = {}) {
  const needText = String(input.need || '').trim().slice(0, 4000);
  const signals = scanNeedSignals(project.path);
  const needRefs = extractGitHubRefs(needText, 'need-text');
  const explicitRepo = input.repo ? (() => { try { return parseRepo(input.repo).full; } catch { return null; } })() : null;
  const refs = [...signals.refs, ...needRefs.map(r => ({ ...r, strength: 'need' }))];
  if (explicitRepo) refs.push({ repo: explicitRepo, kind: 'repository', source: input.explicitResource === true ? 'explicit' : 'candidate', strength: input.explicitResource === true ? 'explicit' : 'candidate' });
  const manifestRefs = refs.filter(r => r.strength === 'manifest' || r.strength === 'explicit');
  const docRefs = refs.filter(r => r.strength === 'doc');
  const candidateRefs = refs.filter(r => r.strength === 'candidate');
  const needRefsOnly = refs.filter(r => r.strength === 'need');
  const questionOnly = NEED_QUESTION_RE.test(needText) && !extractGitHubRefs(needText).length;
  // "需不需要" / "用不用" embed the characters of "不需要"/"不用". Strip question
  // forms before testing for a negative availability statement.
  const cleanedForNegation = needText.replace(/需不需要|要不要|用不用|是不是|是否|有没有必要|可不可以|能不能/g, '');
  const localAlternative = input.localAlternative === true || (NEED_NEGATION_RE.test(cleanedForNegation) && !input.explicitResource);
  const offline = input.offline === true || /(?:离线|断网|禁止联网|不要联网|无网络|offline|air[- ]?gapped|no internet)/i.test(needText);
  const explicit = input.explicitResource === true;
  const positiveNeed = explicit || (!questionOnly && !localAlternative && needText !== '' && NEED_VERB_RE.test(needText) && (NEED_GITHUB_RE.test(needText) || needRefs.length > 0));
  const relevantMissing = signals.missingDependencies.slice(0, 20);
  const reasons = [];
  const nextSteps = [];
  const safetyNotes = [
    '下载内容视为不可信数据；不执行其中的脚本、不自动安装依赖、不运行二进制。',
    '只允许 GitHub 官方域名的仓库、raw 文件、源码归档与 Release 资产；不接受任意 URL。',
  ];
  let verdict; let confidence; let shouldConnectGithub = false; let summary;
  if (offline) {
    verdict = 'blocked'; confidence = 'high'; summary = '当前要求离线/禁止联网，不能连接 GitHub 下载。';
    reasons.push('需求或上下文中包含离线、内网或禁止联网约束，因此不建立网络连接。');
    if (manifestRefs.length || positiveNeed) reasons.push('工程确实引用了外部 GitHub 资源；请在允许联网后重试，或由人工离线带入并校验哈希。');
    nextSteps.push('保持离线；若资源确实必需，请安排合规的离线介质与哈希清单。');
  } else if (localAlternative) {
    verdict = 'not_needed'; confidence = 'high'; summary = '已有本地实现/副本或明确无需下载，不需要连接 GitHub。';
    reasons.push('需求上下文表明已有可用本地资源或无需联网下载。');
    nextSteps.push('直接复用本地文件/已安装依赖；若本地资源过期，再重新评估。');
  } else if (manifestRefs.length > 0 || (explicit || (positiveNeed && (needRefsOnly.length > 0 || needRefs.length > 0)))) {
    verdict = 'github_required'; confidence = 'high'; shouldConnectGithub = true;
    summary = '存在明确的 GitHub 资源需求，可以在核验仓库、固定版本与大小后连接获取。';
    reasons.push(explicit ? '调用方明确指定了需要获取的 GitHub 资源。' : (manifestRefs.length ? '依赖清单中存在 GitHub 来源的依赖或显式 GitHub 资源引用。' : '需求文字明确要求 GitHub 资源，且给出了具体仓库/文件引用。'));
    if (manifestRefs[0]) reasons.push(`示例来源：${manifestRefs.slice(0, 3).map(r => `${r.repo}${r.source ? `（${r.source}）` : ''}`).join('、')}。`);
    nextSteps.push('先用 fetch 将资源下载到隔离区并校验；确认内容与许可证后再用 apply 引入工程。');
  } else if (positiveNeed && !docRefs.length) {
    verdict = 'uncertain'; confidence = 'medium'; summary = '有外部资源需求迹象，但还不能确认必须从 GitHub 下载；暂不联网。';
    reasons.push('需求文字表达了对某种外部资源的需要，但没有给出可验证的 GitHub 仓库/文件引用。');
    reasons.push('需先确认资源名称、官方仓库 owner/repo、版本与许可证；如果可由本地或已配置包管理器满足，则优先本地/包管理器。');
    nextSteps.push('向需求方确认具体 owner/repo 与版本，或先检查本地与包管理器是否已有可替代资源。');
  } else if (positiveNeed && docRefs.length > 0) {
    verdict = 'github_recommended'; confidence = 'medium'; shouldConnectGithub = true;
    summary = '文档给出了 GitHub 参考，且当前需求指向外部资源；建议先确认具体仓库与文件后再下载。';
    reasons.push('需求文字表明需要外部资源，项目的 README/文档也包含 GitHub 引用作为线索。');
    reasons.push('文档引用不等同于强制依赖；下载前请核实该仓库是否为官方来源、许可证是否允许使用。');
    nextSteps.push('从候选列表中确认目标仓库与路径，再执行 fetch 固定到具体 commit SHA。');
  } else if (candidateRefs.length > 0) {
    verdict = 'uncertain'; confidence = 'low'; summary = '仅提供了待核实的 GitHub 仓库候选，尚未确认当前工作必须下载它；暂不联网。';
    reasons.push(`候选仓库 ${candidateRefs.slice(0, 3).map(r => r.repo).join('、')} 未被依赖清单、文档引用或明确任务证明为必需。`);
    nextSteps.push('先确认该仓库是否官方来源、许可证是否适用、为什么本地/包管理器不能满足；确认确需下载后，再以 explicitResource=true 或直接调用 fetch 固定版本。');
  } else if (relevantMissing.length > 0) {
    verdict = 'package_registry_preferred'; confidence = 'medium'; summary = '当前缺少普通依赖，优先用项目配置的包管理器安装，不必直接连接 GitHub 下载源码。';
    reasons.push(`package.json 声明了 ${signals.dependencyCount} 个依赖，其中 ${relevantMissing.length} 个尚未出现在 node_modules 中（${relevantMissing.slice(0, 6).join('、')}${relevantMissing.length > 6 ? ' 等' : ''}）。`);
    reasons.push('这些依赖未声明为 GitHub 来源，应使用项目锁文件与已配置的 npm/pnpm/yarn 源；直接抓取 GitHub 源码不符合最小权限与可复现原则。');
    nextSteps.push('先按锁文件运行包管理器安装，再确认实际错误是否仍需要额外的 GitHub 资源。');
  } else if (docRefs.length > 0) {
    verdict = 'uncertain'; confidence = 'low'; summary = '文档提到 GitHub，但当前没有证据表明推进工作必须下载这些资源；暂不联网。';
    reasons.push(`README/文档中发现 ${docRefs.length} 个 GitHub 引用，但需求文字未说明当前需要外部资源，也没有依赖清单引用。`);
    nextSteps.push('先检查本地文件与依赖是否已满足需求；若确需某个引用，将其具体 owner/repo、路径与版本提供给 assess/fetch。');
  } else if (positiveNeed && NEED_GITHUB_RE.test(needText)) {
    verdict = 'uncertain'; confidence = 'low'; summary = '提到了 GitHub，但未提供具体资源信息且工程中没有依赖证据；暂不联网。';
    reasons.push('仅凭“可能需要”不能证明需要下载；需要明确缺失什么、为什么本地或包管理器不能解决，以及目标仓库与版本。');
    nextSteps.push('明确需求与候选官方仓库后再评估。');
  } else {
    verdict = 'not_needed'; confidence = 'high'; summary = '没有证据表明需要连接 GitHub 下载资源。';
    reasons.push('依赖清单未声明 GitHub 来源，需求文字没有表明缺失 GitHub 资源，项目文档中也没有需要立即下载的引用。');
    nextSteps.push('优先使用本地已有工具、代码与已配置的包管理器；出现真实缺失时再重新评估。');
  }
  if (questionOnly) reasons.push('“是否需要”属于评估性提问，未作为已确认的需求证据。');
  const labels = {
    not_needed: '不需要连接 GitHub 下载', package_registry_preferred: '优先使用包管理器，不必直接连 GitHub', uncertain: '信息不足，暂不联网',
    github_recommended: '建议核实后从 GitHub 获取', github_required: '需要从 GitHub 获取指定资源', blocked: '当前禁止联网，不能从 GitHub 下载',
  };
  const candidates = refs.slice(0, 20).map(r => ({ repo: r.repo, kind: r.kind || 'repository', ref: r.ref || undefined, path: r.path || undefined, tag: r.tag || undefined, asset: r.asset || undefined, source: r.source, strength: r.strength }));
  return {
    schemaVersion: 1, createdAt: nowIso(), projectId: project.id, projectPath: project.path, title: project.title,
    need: needText, verdict, label: labels[verdict], shouldConnectGithub, confidence, summary, reasons,
    candidates, evidence: {
      githubRefsFound: refs.length, manifestGitHubRefs: manifestRefs.length, documentationRefs: docRefs.length,
      dependencyCount: signals.dependencyCount, missingDependencies: relevantMissing, manifestsScanned: signals.manifestsScanned,
      questionOnly, localAlternative, offline, explicitResource: explicit,
    },
    nextSteps, safetyNotes,
  };
}

function paxRecords(buffer) {
  const result = {}; let offset = 0;
  while (offset < buffer.length) {
    let space = offset; while (space < buffer.length && buffer[space] !== 0x20) space++;
    if (space >= buffer.length) break;
    const lengthText = buffer.subarray(offset, space).toString('ascii');
    if (!/^\d+$/.test(lengthText)) throw new Error('tar 的 PAX 扩展头非法');
    const length = Number(lengthText); if (length <= 0 || offset + length > buffer.length) throw new Error('tar 的 PAX 扩展头越界');
    const record = buffer.subarray(space + 1, offset + length - 1).toString('utf8');
    const eq = record.indexOf('='); if (eq > 0) result[record.slice(0, eq)] = record.slice(eq + 1);
    offset += length;
  }
  return result;
}

function parseTarNumber(buf, offset, length) {
  const first = buf[offset];
  if (first & 0x80) {
    let value = 0;
    for (let i = 1; i < length; i++) value = value * 256 + buf[offset + i];
    if (!Number.isSafeInteger(value)) throw new Error('tar 大小字段超出安全整数范围');
    return value;
  }
  const text = buf.subarray(offset, offset + length).toString('ascii').replace(/\0.*$/, '').trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error('tar 数值字段不是合法八进制');
  return parseInt(text, 8);
}

function cString(buf, offset, length) { const slice = buf.subarray(offset, offset + length); const zero = slice.indexOf(0); return slice.subarray(0, zero === -1 ? slice.length : zero).toString('utf8'); }

export function extractTarGz(gzBuffer, destination, options = {}) {
  const maxExtractedBytes = options.maxExtractedBytes ?? 100 * 1024 * 1024;
  const maxFiles = options.maxFiles ?? 2000;
  let tar;
  try { tar = zlib.gunzipSync(gzBuffer, { maxOutputLength: maxExtractedBytes }); }
  catch (error) {
    if (error?.code === 'ERR_BUFFER_TOO_LARGE' || /larger than|maxOutputLength/i.test(String(error?.message))) throw new Error(`解压后大小超过限制（${maxExtractedBytes} 字节）`);
    throw new Error(`gzip 解压失败：${error.message}`);
  }
  const root = path.resolve(destination);
  fs.mkdirSync(root, { recursive: true });
  let offset = 0; let pendingPath = null; let gnuLongName = null; let totalFiles = 0; let totalBytes = 0;
  const files = [];
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (header.every(b => b === 0)) break;
    const storedChecksum = parseTarNumber(header, 148, 8);
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += (i >= 148 && i < 156) ? 0x20 : header[i];
    if (checksum !== storedChecksum) throw new Error('tar 头校验和错误，归档可能已损坏');
    const type = String.fromCharCode(header[156] || 0x30);
    const size = parseTarNumber(header, 124, 12);
    if (size > maxExtractedBytes || offset + size > tar.length) throw new Error('tar 条目大小超出限制或归档被截断');
    const data = tar.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (type === 'x' || type === 'g') {
      const pax = paxRecords(data);
      if (type === 'x' && pax.path) pendingPath = pax.path;
      continue;
    }
    if (type === 'L') { gnuLongName = data.toString('utf8').replace(/\0+$/, ''); continue; }
    if (type === 'K') continue;
    if (type === '1' || type === '2') throw new Error('归档包含符号链接或硬链接，已拒绝解压');
    if (type === '5') { pendingPath = null; gnuLongName = null; continue; }
    if (!['0', '\0', '7'].includes(type)) throw new Error(`归档包含不支持的条目标记（${JSON.stringify(type)}），已拒绝`);
    const magic = header.subarray(257, 263).toString('ascii');
    const prefix = magic.startsWith('ustar') ? cString(header, 345, 155) : '';
    const baseName = cString(header, 0, 100);
    const rawName = pendingPath || gnuLongName || (prefix ? `${prefix}/${baseName}` : baseName);
    pendingPath = null; gnuLongName = null;
    if (!rawName || /[\u0000-\u001f]/.test(rawName) || rawName.includes('\\') || rawName.startsWith('/') || /^[A-Za-z]:/.test(rawName)) throw new Error(`归档路径非法：${redact(rawName).slice(0, 160)}`);
    const rawSegments = rawName.split('/').filter(s => s !== '.' && s !== '');
    if (rawSegments.length < 2) throw new Error('归档路径缺少仓库顶层目录，已拒绝解压');
    if (rawSegments.some(s => s === '..')) throw new Error('归档路径包含上级目录引用，已拒绝解压');
    const rel = safeRelPath(rawSegments.slice(1).join('/'), '归档路径');
    if (maxFiles > 0 && totalFiles >= maxFiles) throw new Error(`归档文件数量超过限制（${maxFiles}）`);
    totalFiles++; totalBytes += data.length;
    if (totalBytes > maxExtractedBytes) throw new Error(`归档解压总大小超过限制（${maxExtractedBytes} 字节）`);
    const dest = assertWithin(root, path.join(root, fromPosixRel(rel)), '归档目标路径');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data, { flag: 'wx', mode: (parseTarNumber(header, 100, 8) & 0o111) ? 0o755 : 0o644 });
    files.push({ rel, size: data.length, sha256: sha256(data) });
  }
  return { files, totalFiles, totalBytes, decompressedBytes: tar.length };
}

function sanitizeRepoFilePath(p) {
  return safeRelPath(p, '仓库文件路径');
}

function entrySummary(record) {
  return {
    id: record.id, projectId: record.projectId, repo: record.repo, repoUrl: record.repoUrl, kind: record.kind,
    requestedRef: record.requestedRef, ref: record.ref, path: record.path || null, tag: record.tag || null, asset: record.asset || null,
    size: record.size, sha256: record.sha256, entryCount: record.entryCount, totalBytes: record.totalBytes,
    directory: record.directory, manifestFile: record.manifestFile, status: record.status,
    assessmentId: record.needAssessmentId || null,
    applied: record.applied || [], createdAt: record.createdAt,
  };
}

export class GitHubResourceManager {
  constructor({ registry, gh, options = {} }) {
    this.registry = registry;
    this.gh = gh;
    this.maxDownloadBytes = options.maxDownloadBytes ?? 20 * 1024 * 1024;
    this.maxArchiveBytes = options.maxArchiveBytes ?? 40 * 1024 * 1024;
    this.maxExtractedBytes = options.maxExtractedBytes ?? 100 * 1024 * 1024;
    this.maxArchiveFiles = options.maxArchiveFiles ?? 2000;
  }

  get downloadsRoot() { return path.join(this.registry.registryDir, 'downloads'); }

  async assess(project, input = {}) {
    // A repo passed to assess without explicitResource is a candidate to verify,
    // not by itself proof that a network download is required.
    const assessment = assessNeed(project, { ...input });
    const record = await this.registry.recordNeedAssessment(project, assessment);
    return { ok: true, assessment: record };
  }

  records(projectId = null) {
    return { ok: true, downloads: this.registry.listDownloadRecords(projectId).map(entrySummary) };
  }

  async fetch(project, params = {}) {
    const assessmentId = typeof params.assessmentId === 'string' ? params.assessmentId.trim() : '';
    if (!assessmentId) throw new Error('fetch 前必须先调用 engineering_resource 的 assess 动作，并把正向结论的 assessment.id 作为 assessmentId 传入；不会绕过需求判断直接下载。');
    const needAssessment = this.registry.getNeedAssessment(assessmentId);
    if (!needAssessment) throw new Error(`找不到资源评审记录：${assessmentId}。请先重新调用 assess，再使用新返回的 assessment.id。`);
    if (needAssessment.projectId !== project.id) throw new Error('该资源评审属于另一个工程，不能用于本工程下载。');
    if (needAssessment.shouldConnectGithub !== true || needAssessment.evidence?.offline === true || needAssessment.verdict === 'blocked') {
      const steps = Array.isArray(needAssessment.nextSteps) && needAssessment.nextSteps.length ? ` 建议：${needAssessment.nextSteps.join(' ')}` : '';
      throw new Error(`资源评审 ${assessmentId} 的结论是「${needAssessment.label}」（shouldConnectGithub=${Boolean(needAssessment.shouldConnectGithub)}），不允许下载。${steps}`);
    }
    const { owner, name, full } = parseRepo(params.repo);
    const kind = params.kind || (params.path ? 'raw' : params.asset ? 'release' : 'archive');
    if (!['raw', 'archive', 'release'].includes(kind)) throw new Error('kind 必须为 raw、archive 或 release');
    const repoMeta = await this.gh.apiJson(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`);
    if (!repoMeta || !repoMeta.full_name) throw new Error('无法读取 GitHub 仓库信息');
    const requestedRef = params.ref || repoMeta.default_branch || 'main';
    if (typeof requestedRef !== 'string' || !REF_RE.test(requestedRef) || requestedRef.includes('..') || requestedRef.startsWith('/') || requestedRef.endsWith('/')) throw new Error('ref 非法；请使用分支、tag 或 commit SHA，不要带空格或 ..');
    const commit = await this.gh.apiJson(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits/${encodeURIComponent(requestedRef)}`);
    const sha = commit?.sha;
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/i.test(sha)) throw new Error('无法将 ref 解析为 commit SHA，已停止下载');
    const stamp = localIdStamp();
    let id, dir;
    for (let attempt = 0; attempt < 5; attempt++) {
      id = `dl-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
      dir = path.join(this.downloadsRoot, project.id.replace(/[^A-Za-z0-9._-]/g, '_'), id);
      if (exists(dir) || this.registry.getDownloadRecord(id)) continue;
      try { fs.mkdirSync(dir, { recursive: true }); break; } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    if (!dir || !exists(dir)) throw new Error('无法创建隔离下载目录');
    try {
      const files = [];
      let manifest;
      if (kind === 'raw') {
        if (!params.path) throw new Error('raw 下载需要 path（仓库内文件相对路径）');
        const rel = sanitizeRepoFilePath(params.path);
        const endpointPath = rel.split('/').map(encodeURIComponent).join('/');
        const meta = await this.gh.apiJson(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${endpointPath}?ref=${encodeURIComponent(sha)}`);
        if (!meta || Array.isArray(meta)) throw new Error('path 指向目录或不存在；raw 仅接受单个文件');
        if (meta.type !== 'file') throw new Error(`不下载非普通文件（type=${meta.type}）`);
        if (!Number.isFinite(meta.size) || meta.size < 0 || meta.size > this.maxDownloadBytes) throw new Error(`文件大小 ${meta.size} 超过 raw 下载限制 ${this.maxDownloadBytes} 字节`);
        const data = await this.gh.apiBuffer(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${endpointPath}?ref=${encodeURIComponent(sha)}`, { accept: 'application/vnd.github.raw+json', maxBuffer: this.maxDownloadBytes + 1024 * 1024, timeoutMs: 120000 });
        if (data.length > this.maxDownloadBytes) throw new Error('下载内容超过大小限制');
        if (data.length !== meta.size) throw new Error('下载长度与 GitHub 元数据不一致');
        if (gitBlobSha(data) !== meta.sha) throw new Error('下载文件的 Git blob SHA-1 与 GitHub 元数据不一致，已拒绝使用');
        const storedRel = `files/${rel}`;
        const dest = assertWithin(dir, path.join(dir, fromPosixRel(storedRel)));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, data, { flag: 'wx' });
        const fileHash = sha256(data);
        files.push({ path: storedRel, size: data.length, sha256: fileHash, gitBlobSha: meta.sha, sourcePath: rel, mode: '0644' });
        manifest = { schemaVersion: 1, id, createdAt: nowIso(), projectId: project.id, repo: repoMeta.full_name, repoUrl: repoMeta.html_url, isPrivate: Boolean(repoMeta.private), kind, requestedRef, ref: sha, path: rel, files, artifact: { path: storedRel, size: data.length, sha256: fileHash }, entriesCount: 1 };
      } else if (kind === 'archive') {
        const archive = await this.gh.apiBuffer(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/tarball/${sha}`, { accept: 'application/vnd.github+json', maxBuffer: this.maxArchiveBytes + 1024 * 1024, timeoutMs: 180000 });
        if (!archive.length) throw new Error('GitHub 返回了空归档');
        if (archive.length > this.maxArchiveBytes) throw new Error(`归档压缩大小超过限制 ${this.maxArchiveBytes} 字节`);
        const archivePath = path.join(dir, 'archive.tar.gz');
        fs.writeFileSync(archivePath, archive, { flag: 'wx' });
        const extracted = extractTarGz(archive, path.join(dir, 'repo'), { maxExtractedBytes: this.maxExtractedBytes, maxFiles: this.maxArchiveFiles });
        for (const f of extracted.files) files.push({ path: `repo/${f.rel}`, size: f.size, sha256: f.sha256, sourcePath: f.rel });
        manifest = { schemaVersion: 1, id, createdAt: nowIso(), projectId: project.id, repo: repoMeta.full_name, repoUrl: repoMeta.html_url, isPrivate: Boolean(repoMeta.private), kind, requestedRef, ref: sha, archive: { path: 'archive.tar.gz', size: archive.length, sha256: sha256(archive) }, files, artifact: { path: 'repo', entryCount: extracted.totalFiles, totalBytes: extracted.totalBytes, archiveSha256: sha256(archive) }, entriesCount: files.length };
      } else {
        const tag = params.tag && params.tag !== 'latest' ? String(params.tag) : null;
        const release = await this.gh.apiJson(tag ? `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases/tags/${encodeURIComponent(tag)}` : `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases/latest`);
        if (!release || !Array.isArray(release.assets)) throw new Error('找不到对应的 GitHub Release 或它没有资产');
        if (!params.asset) throw new Error(`release 下载需要精确的 asset 名称。可用资产：${release.assets.map(a => a.name).slice(0, 20).join('、') || '（无）'}`);
        const assetName = String(params.asset);
        if (assetName.includes('/') || assetName.includes('\\') || assetName === '.' || assetName === '..') throw new Error('asset 名称非法');
        validateWindowsSegment(assetName, 'release asset 名称');
        const candidates = release.assets.filter(a => a.name === assetName);
        if (candidates.length !== 1) throw new Error(candidates.length === 0 ? `Release 中没有名为 ${assetName} 的资产。可用：${release.assets.map(a => a.name).slice(0, 20).join('、')}` : 'Release 中存在重名资产，已停止');
        const asset = candidates[0];
        if (!Number.isFinite(asset.size) || asset.size < 0 || asset.size > this.maxDownloadBytes) throw new Error(`资产大小 ${asset.size} 超过下载限制 ${this.maxDownloadBytes} 字节`);
        if (!Number.isFinite(asset.id)) throw new Error('Release 资产缺少 id');
        let data;
        try {
          data = await this.gh.apiBuffer(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases/assets/${asset.id}`, { accept: 'application/octet-stream', maxBuffer: this.maxDownloadBytes + 1024 * 1024, timeoutMs: 180000 });
        } catch (error) {
          if (/超时/.test(String(error?.message || ''))) throw new Error('下载 Release 资产超时：GitHub 会把资产重定向到 objects.githubusercontent.com，当前网络可能无法访问该域名；未写入工程文件，也未记录下载。');
          throw error;
        }
        if (data.length > this.maxDownloadBytes) throw new Error('下载资产超过大小限制');
        if (data.length !== asset.size) throw new Error('下载资产长度与 Release 元数据不一致');
        const hash = sha256(data);
        if (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')) {
          if (asset.digest.slice(7).toLowerCase() !== hash) throw new Error('Release 资产 SHA-256 与 GitHub 公布的 digest 不一致，已拒绝使用');
        }
        const dest = assertWithin(dir, path.join(dir, assetName));
        fs.writeFileSync(dest, data, { flag: 'wx' });
        files.push({ path: assetName, size: data.length, sha256: hash, assetId: asset.id, digestVerified: typeof asset.digest === 'string' && asset.digest.startsWith('sha256:') });
        manifest = { schemaVersion: 1, id, createdAt: nowIso(), projectId: project.id, repo: repoMeta.full_name, repoUrl: repoMeta.html_url, isPrivate: Boolean(repoMeta.private), kind, requestedRef, ref: sha, tag: release.tag_name || tag, asset: assetName, assetId: asset.id, assetDigest: asset.digest || null, assetContentType: asset.content_type || null, files, artifact: { path: assetName, size: data.length, sha256: hash }, entriesCount: 1 };
      }
      manifest.needAssessmentId = needAssessment?.id || null;
      manifest.repoHtmlUrl = repoMeta.html_url;
      const manifestFile = path.join(dir, 'manifest.json');
      writeJsonAtomic(manifestFile, manifest);
      let size = 0, totalBytes = 0;
      for (const f of files) { size += f.size || 0; totalBytes += f.size || 0; }
      const record = {
        id, projectId: project.id, repo: repoMeta.full_name, repoUrl: repoMeta.html_url, private: Boolean(repoMeta.private),
        kind, requestedRef, ref: sha, path: params.path || null, tag: manifest.tag || null, asset: manifest.asset || null,
        directory: dir, manifestFile, sha256: manifest.artifact?.sha256 || manifest.archive?.sha256 || null,
        size: manifest.artifact?.size || manifest.archive?.size || 0, entryCount: files.length, totalBytes,
        status: 'quarantined', applied: [], createdAt: nowIso(), updatedAt: nowIso(), needAssessmentId: needAssessment?.id || null,
      };
      await this.registry.addDownloadRecord(record);
      return { ok: true, assessmentId: needAssessment.id, download: entrySummary(record), filesPreview: files.slice(0, 25), filesTruncated: files.length > 25, manifestFile, safety: ['文件已进入隔离区，尚未写入工程目录。', '不会自动执行或安装；请审阅许可证与内容后再调用 apply。'] };
    } catch (error) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      throw new Error(`安全下载未完成：${errorMessage(error)}`);
    }
  }

  async apply(project, params = {}) {
    if (!params.downloadId) throw new Error('apply 需要 downloadId');
    const record = this.registry.getDownloadRecord(String(params.downloadId));
    if (!record) throw new Error(`未找到下载记录：${params.downloadId}`);
    if (record.projectId !== project.id) throw new Error('该下载记录属于另一个工程，不能跨工程应用');
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(record.manifestFile, 'utf8')); } catch { throw new Error('下载清单 manifest.json 缺失或损坏，已拒绝应用'); }
    const files = Array.isArray(manifest.files) ? manifest.files : [];
    if (!files.length) throw new Error('下载清单没有可应用的文件');
    let source = params.source ? safeRelPath(params.source, 'source') : null;
    let entries;
    if (source) entries = files.filter(f => f.path === source);
    else if (files.length === 1) entries = files;
    else throw new Error(`归档包含 ${files.length} 个文件，请用 source 指定要应用哪一个（例如 "${files[0].path}"）`);
    if (entries.length !== 1) throw new Error(source ? `source 不在该下载清单中：${source}` : '匹配到的文件不唯一');
    const entry = entries[0];
    if (!params.target) throw new Error('apply 需要工程内目标相对路径 target');
    const targetRel = safeRelPath(params.target, 'target');
    const targetNorm = targetRel.toLowerCase();
    if (targetNorm === '.git' || targetNorm.startsWith('.git/') || targetNorm.includes('/.git/')) throw new Error('拒绝写入 .git 目录');
    const src = assertWithin(record.directory, path.join(record.directory, fromPosixRel(entry.path)), '下载源文件');
    const dst = assertWithin(project.path, path.join(project.path, fromPosixRel(targetRel)), '工程目标文件');
    const stat = fs.statSync(src);
    if (!stat.isFile()) throw new Error('下载源不是普通文件');
    if (stat.size !== entry.size) throw new Error('下载源文件大小已变化，已拒绝应用');
    const hash = sha256(fs.readFileSync(src));
    if (hash !== entry.sha256) throw new Error('下载源文件哈希不匹配，可能已被改动，已拒绝应用');
    if (exists(dst)) {
      if (!params.overwrite) throw new Error(`目标文件已存在：${targetRel}。如确认覆盖请显式 overwrite=true。`);
      if (!fs.statSync(dst).isFile()) throw new Error('目标不是普通文件，拒绝覆盖');
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (params.overwrite === true) {
      const tmp = `${dst}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dst);
    } else {
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
    }
    const applied = Array.isArray(record.applied) ? record.applied.slice() : [];
    applied.push({ source: entry.path, target: targetRel, sha256: hash, appliedAt: nowIso() });
    const updated = await this.registry.updateDownloadRecord(record.id, { applied, status: 'applied' });
    return { ok: true, downloadId: record.id, projectId: project.id, source: entry.path, target: targetRel, targetPath: dst, sha256: hash, bytes: stat.size, status: updated.status, appliedCount: applied.length };
  }
}

function localIdStamp() {
  const d = new Date(); const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
