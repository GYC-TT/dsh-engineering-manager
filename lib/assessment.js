import fs from 'node:fs';
import path from 'node:path';
import { exists } from './util.js';
import { secretFileReason } from './git.js';

export const ASSESSMENT_EXCLUDED_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', '.pnpm-store', 'dist', 'build', 'out', 'release', 'artifacts',
  'screenshots', '.qa', 'coverage', '.nyc_output', '__pycache__', '.venv', 'venv', 'env', '.next', '.nuxt',
  '.cache', 'target', 'vendor', '.idea', '.vscode', '.dsh-downloads', 'downloads', 'logs',
]);

const CODE_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rs', '.java', '.kt', '.kts', '.c', '.cc', '.cpp',
  '.cxx', '.h', '.hpp', '.cs', '.rb', '.php', '.swift', '.sh', '.ps1', '.sql', '.html', '.htm', '.css', '.scss',
  '.less', '.vue', '.svelte', '.lua', '.r', '.dart', '.ex', '.exs', '.fs', '.fsx', '.clj', '.sol',
]);
const DOC_EXT = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc', '.tex']);
const DATA_EXT = new Set(['.json', '.jsonl', '.csv', '.tsv', '.yaml', '.yml', '.toml', '.xml', '.xlsx', '.parquet']);
const ASSET_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico', '.bmp', '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.wav', '.ogg', '.mp4', '.webm', '.mov', '.zip', '.gz', '.tgz', '.7z', '.rar', '.exe', '.msi', '.dll', '.so', '.dylib', '.pdf']);
const MANIFEST_NAMES = new Set(['package.json', 'pyproject.toml', 'cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'requirements.txt', 'pipfile', 'composer.json', 'gemfile', 'mix.exs', 'pubspec.yaml', 'package.swift', 'dockerfile', 'makefile', 'cmakelists.txt']);
const CONFIG_PATTERNS = [/^tsconfig.*\.json$/i, /^jsconfig.*\.json$/i, /^vite\.config\./i, /^webpack\.config\./i, /^rollup\.config\./i, /^next\.config\./i, /^eslint\.config\./i, /^\.eslintrc/i, /^prettier/i, /^babel\.config\./i, /^docker-compose/i, /^dsh-game\.json$/i, /^\.dsh-project\.json$/i];
const TEST_DIR_RE = /(^|\/)(?:tests?|specs?|__tests__|qa)(\/)/i;
const TEST_FILE_RE = /(?:^|[._-])(?:test|spec)\.[^/]+$/i;
const HEAVY_HINTS = [
  ['node_modules', 'node_modules/'], ['dist', 'dist/'], ['build', 'build/'], ['out', 'out/'], ['release', 'release/'],
  ['artifacts', 'artifacts/'], ['screenshots', 'screenshots/'], ['.qa', '.qa/'], ['coverage', 'coverage/'],
  ['.next', '.next/'], ['.venv', '.venv/'], ['venv', 'venv/'], ['__pycache__', '__pycache__/'], ['target', 'target/'],
];

const GIT_LONG_RE = /(长期|持续|迭代|多阶段|长期维护|产品化|平台|roadmap|ongoing|long[- ]term|multi[- ]stage)/i;
const GIT_SHORT_RE = /(短期|演示|原型|demo|prototype|short[- ]term)/i;
const GIT_ONEOFF_RE = /(一次性|临时|用完即弃|随手|one[- ]off|throwaway|scratch only)/i;

function extOf(name) { return path.extname(name).toLowerCase(); }
function isCode(rel) { return CODE_EXT.has(extOf(rel)) || /(^|\/)(?:Dockerfile|Makefile)$/i.test(rel); }
function isDoc(rel) {
  if (DOC_EXT.has(extOf(rel))) return true;
  return /(^|\/)(?:README|CHANGELOG|LICENSE|NOTICE|CONTRIBUTING|AUTHORS)(?:\.[^/]+)?$/i.test(rel);
}
function isTest(rel) { return TEST_DIR_RE.test(rel) || TEST_FILE_RE.test(rel); }
function readHead(file, maxBytes = 96 * 1024) {
  try {
    const st = fs.statSync(file);
    if (st.size > maxBytes * 8) return '';
    const data = fs.readFileSync(file);
    return data.subarray(0, maxBytes).toString('utf8');
  } catch { return ''; }
}

export function scanProject(projectPath, options = {}) {
  const root = path.resolve(projectPath);
  const maxFiles = options.maxFiles ?? 6000;
  const maxDepth = options.maxDepth ?? 10;
  const contentBudget = { used: 0, limit: options.maxContentBytes ?? 12 * 1024 * 1024 };
  const ev = {
    root, exists: exists(root), fileCount: 0, totalBytes: 0, codeFiles: 0, codeLines: 0, testFiles: 0, docFiles: 0,
    dataFiles: 0, assetFiles: 0, configFiles: 0, manifests: [], sourceDirs: new Set(), testsDetected: false,
    ciDetected: false, secretLikeFiles: [], largeFiles: [], nestedProjects: [], nestedManifests: [], excludedPresent: [],
    truncated: false, symlinksSkipped: 0, packageName: null, packageDescription: null, packageScripts: {},
    dependencies: [], devDependencies: [], testScripts: [], hasReadme: false, readmeText: '', workflowFiles: 0,
  };
  if (!ev.exists) return finalizeEvidence(ev);
  for (const [name, pattern] of HEAVY_HINTS) {
    if (exists(path.join(root, name))) ev.excludedPresent.push(pattern);
  }
  if (exists(path.join(root, 'desktop', 'build'))) ev.excludedPresent.push('desktop/build/');
  if (exists(path.join(root, 'desktop', 'release'))) ev.excludedPresent.push('desktop/release/');

  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8').replace(/^\uFEFF/, '')); } catch {}
  if (pkg && typeof pkg === 'object') {
    ev.packageName = typeof pkg.name === 'string' ? pkg.name : null;
    ev.packageDescription = typeof pkg.description === 'string' ? pkg.description : null;
    ev.packageScripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    ev.dependencies = pkg.dependencies && typeof pkg.dependencies === 'object' ? Object.keys(pkg.dependencies) : [];
    ev.devDependencies = pkg.devDependencies && typeof pkg.devDependencies === 'object' ? Object.keys(pkg.devDependencies) : [];
    for (const key of Object.keys(ev.packageScripts)) if (/^(test|check|lint|build|typecheck|test:)/i.test(key)) ev.testScripts.push(key);
  }
  const stack = [{ dir: root, rel: '', depth: 0 }];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try { entries = fs.readdirSync(current.dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (ev.fileCount >= maxFiles) { ev.truncated = true; break; }
      if (entry.isSymbolicLink()) { ev.symlinksSkipped++; continue; }
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (current.depth > 0 && (entry.name === 'dsh-game.json' || entry.name === '.dsh-project.json')) ev.nestedProjects.push(rel);
      if (current.depth > 0 && entry.name.toLowerCase() === 'package.json' && ev.nestedManifests.length < 30) ev.nestedManifests.push(rel);
      const abs = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.git') { if (current.depth > 0) ev.nestedProjects.push(`${rel}`); continue; }
        if (current.depth > 0 && (entry.name === 'node_modules' || entry.name.startsWith('.venv') || entry.name === '__pycache__')) continue;
        if (ASSESSMENT_EXCLUDED_DIRS.has(entry.name)) continue;
        if (current.depth + 1 > maxDepth) { ev.truncated = true; continue; }
        ev.sourceDirs.add(rel);
        stack.push({ dir: abs, rel, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      let st; try { st = fs.statSync(abs); } catch { continue; }
      ev.fileCount++; ev.totalBytes += st.size;
      if (entry.name === '.gitignore') ev.configFiles++;
      if (secretFileReason(rel)) { if (ev.secretLikeFiles.length < 30) ev.secretLikeFiles.push(rel); }
      if (st.size > 5 * 1024 * 1024) { if (ev.largeFiles.length < 30) ev.largeFiles.push({ path: rel, size: st.size }); }
      if (entry.name.toLowerCase().startsWith('readme')) { ev.hasReadme = true; if (!ev.readmeText) ev.readmeText = readHead(abs, 16 * 1024); }
      if (MANIFEST_NAMES.has(entry.name.toLowerCase())) {
        ev.manifests.push(rel);
        if (ev.manifests.length > 30) ev.manifests.length = 30;
      } else if (CONFIG_PATTERNS.some(re => re.test(entry.name))) ev.configFiles++;
      const n = entry.name.toLowerCase();
      const code = isCode(rel) || (current.depth > 0 && /\.[cm]?js$/.test(n));
      if (code) {
        ev.codeFiles++;
        if (st.size <= 1024 * 1024 && contentBudget.used < contentBudget.limit) {
          const text = readHead(abs, 1024 * 1024);
          contentBudget.used += Buffer.byteLength(text);
          ev.codeLines += text ? text.split('\n').length : 0;
        }
      }
      if (isTest(rel) && (code || /\.[a-z0-9]+$/i.test(n))) { ev.testFiles++; ev.testsDetected = true; }
      if (isDoc(rel)) ev.docFiles++;
      else if (CODE_EXT.has(extOf(rel)) || (ev.manifests.includes(rel))) { /* accounted above */ }
      if (DATA_EXT.has(extOf(rel)) && !ev.manifests.includes(rel)) ev.dataFiles++;
      if (ASSET_EXT.has(extOf(rel))) ev.assetFiles++;
      if (/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(rel)) { ev.workflowFiles++; ev.ciDetected = true; }
    }
    if (ev.fileCount >= maxFiles) { ev.truncated = true; break; }
  }
  return finalizeEvidence(ev);
}

function finalizeEvidence(ev) {
  ev.sourceDirs = ev.sourceDirs instanceof Set ? [...ev.sourceDirs] : (ev.sourceDirs || []);
  ev.hasGit = ev.exists ? exists(path.join(ev.root, '.git')) : false;
  ev.hasGitignore = ev.exists ? exists(path.join(ev.root, '.gitignore')) : false;
  delete ev.readmeText;
  return ev;
}

export function inferDeliverable(projectKind, evidence) {
  if (projectKind === 'game') return 'game';
  if (projectKind === 'plugin') return 'plugin';
  if (evidence.manifests.some(m => m.endsWith('dsh-game.json'))) return 'game';
  if (evidence.codeFiles > 0 || evidence.manifests.length > 0) return 'software';
  if (evidence.docFiles >= Math.max(1, evidence.dataFiles)) return evidence.docFiles > 0 ? 'documents' : 'other';
  if (evidence.dataFiles > 0) return 'data';
  if (evidence.assetFiles > 0) return 'design';
  return 'other';
}

function resolveHorizon(context, evidence) {
  if (['long', 'short', 'one_off'].includes(context.horizon)) return context.horizon;
  const text = `${context.plan || ''}\n${context.notes || ''}`;
  if (GIT_ONEOFF_RE.test(text)) return 'one_off';
  if (GIT_LONG_RE.test(text)) return 'long';
  if (GIT_SHORT_RE.test(text)) return 'short';
  if (evidence.codeFiles > 0 || evidence.manifests.length > 0 || evidence.docFiles >= 3) return 'short';
  return 'unspecified';
}

function addFactor(breakdown, key, label, points, max, evidence) {
  breakdown.push({ key, label, points: Math.round(points * 10) / 10, max, evidence });
}

export function assessGit(project, context = {}) {
  const evidence = scanProject(project.path);
  const deliverable = context.deliverable && context.deliverable !== 'auto' ? context.deliverable : inferDeliverable(project.kind, evidence);
  const horizon = resolveHorizon(context, evidence);
  const isTemporary = deliverable === 'temporary' || context.isScratch === true;
  const isOneOff = horizon === 'one_off';
  const docLike = ['documents', 'research', 'design', 'data'].includes(deliverable);
  const breakdown = [];

  if (isTemporary && isOneOff) {
    addFactor(breakdown, 'substance', '工程实质与持续维护需要', 0, 25, '明确为一次性临时工作，不进入版本管理');
    return buildAssessment({ project, context, evidence, deliverable, horizon, breakdown, verdict: 'not_needed', score: 0, forceNotNeeded: true });
  }

  let substance, substanceEvidence;
  if (docLike) {
    const substantialDocs = evidence.docFiles;
    substance = substantialDocs >= 8 ? 22 : substantialDocs >= 3 ? 16 : substantialDocs >= 1 ? 7 : 0;
    substanceEvidence = `文档/资料 ${substantialDocs} 个，源码 ${evidence.codeFiles} 个`;
  } else if (deliverable === 'design' || deliverable === 'data') {
    const n = evidence.codeFiles + evidence.dataFiles + evidence.assetFiles;
    substance = n >= 15 ? 22 : n >= 5 ? 16 : n >= 1 ? 8 : 0;
    substanceEvidence = `数据/设计/素材文件 ${n} 个`;
  } else {
    const c = evidence.codeFiles;
    substance = c >= 10 ? 25 : c >= 3 ? 20 : c >= 1 ? 14 : 0;
    substanceEvidence = `源码文件 ${c} 个${evidence.codeLines ? `，约 ${evidence.codeLines} 行` : ''}`;
  }
  addFactor(breakdown, 'substance', '工程实质（源码/文档/数据规模）', substance, 25, substanceEvidence);

  const hasManifest = evidence.manifests.length > 0;
  const hasAutomation = evidence.testFiles > 0 || evidence.testScripts.length > 0 || evidence.ciDetected;
  const scaffold = hasManifest ? (hasAutomation ? 20 : 15) : (evidence.configFiles > 0 ? 6 : 0);
  addFactor(breakdown, 'scaffold', '依赖清单与工程化配置', scaffold, 20,
    hasManifest ? `发现 ${evidence.manifests.slice(0, 5).join('、')}${evidence.testScripts.length ? `；自动化脚本 ${evidence.testScripts.slice(0, 4).join('、')}` : ''}` : (evidence.configFiles ? `配置文件 ${evidence.configFiles} 个` : '未发现标准依赖清单'));

  const automation = hasAutomation ? 10 : 0;
  addFactor(breakdown, 'automation', '测试、检查与持续集成', automation, 10,
    hasAutomation ? `测试文件 ${evidence.testFiles} 个；自动化脚本 ${evidence.testScripts.length} 个${evidence.ciDetected ? '；含 CI 配置' : ''}` : '未发现测试或自动化脚本');

  let structure;
  if (docLike) structure = evidence.docFiles >= 8 ? 12 : evidence.docFiles >= 3 ? 8 : evidence.docFiles >= 1 ? 4 : 0;
  else {
    const dirs = evidence.sourceDirs.length;
    structure = (evidence.codeFiles >= 20 || evidence.codeLines >= 1500 || dirs >= 5) ? 15
      : (evidence.codeFiles >= 5 || evidence.codeLines >= 300 || dirs >= 2) ? 10 : evidence.codeFiles >= 1 ? 5 : 0;
  }
  addFactor(breakdown, 'structure', '结构与变更复杂度', structure, 15,
    `源码约 ${evidence.codeLines} 行，内容目录 ${evidence.sourceDirs.length} 个`);

  let longevity = horizon === 'long' ? 15 : horizon === 'short' ? 8 : horizon === 'one_off' ? 0 : (evidence.codeFiles || evidence.docFiles >= 3 ? 3 : 0);
  addFactor(breakdown, 'longevity', '预计迭代周期', longevity, 15,
    horizon === 'long' ? '长期持续迭代或维护' : horizon === 'short' ? '短期但会多次修改' : horizon === 'one_off' ? '一次性工作' : '未说明周期，按当前文件规模保守估计');

  let governance = 0; const gov = [];
  if (context.collaboration === true) { governance += 6; gov.push('多人协作/交接'); }
  if (context.versionHistory === true) { governance += 6; gov.push('需要版本历史与回滚'); }
  if (context.externalDelivery === true) { governance += 3; gov.push('需要交付、发布或外部审查'); }
  addFactor(breakdown, 'governance', '协作、回滚与交付治理', governance, 15, gov.length ? gov.join('；') : '未声明协作或交付要求');

  let score = Math.round(breakdown.reduce((n, f) => n + f.points, 0));
  if ((isTemporary || isOneOff) && score > 25) score = 25;
  let verdict = score >= 60 ? 'strongly_recommended' : score >= 35 ? 'recommended' : score >= 18 ? 'optional' : 'not_needed';
  if (isTemporary && !isOneOff) verdict = score >= 18 ? 'optional' : 'not_needed';
  return buildAssessment({ project, context, evidence, deliverable, horizon, breakdown, verdict, score, forceNotNeeded: false });
}

function buildAssessment({ project, context, evidence, deliverable, horizon, breakdown, verdict, score, forceNotNeeded }) {
  const cautions = [];
  const heavy = evidence.excludedPresent;
  if (heavy.length && !evidence.hasGitignore) cautions.push(`工程内存在 ${heavy.join('、')}，初始化 Git 前必须忽略，否则会把依赖或大体积产物纳入版本库。`);
  if (evidence.largeFiles.length) cautions.push(`检测到 ${evidence.largeFiles.length} 个大于 5 MB 且未在排除目录内的文件；大二进制不适合直接进入 Git，应改用 Release/对象存储。`);
  if (evidence.secretLikeFiles.length) cautions.push(`检测到疑似凭据或密钥文件（${evidence.secretLikeFiles.slice(0, 5).join('、')}）。禁止提交；如曾泄露请立即轮换凭据。`);
  if (evidence.nestedProjects.length) cautions.push(`检测到嵌套工程：${evidence.nestedProjects.slice(0, 5).join('、')}。建议分别管理，或在父仓库明确忽略子工程目录。`);
  if (evidence.symlinksSkipped) cautions.push(`扫描时跳过 ${evidence.symlinksSkipped} 个符号链接，未跟随到工程外。`);
  if (evidence.truncated) cautions.push('工程文件数量较多，扫描已截断；结论基于已扫描部分和工程配置。');
  if (!evidence.hasReadme && evidence.codeFiles > 0) cautions.push('缺少 README，后续维护和交接成本偏高。');
  if (evidence.testFiles === 0 && evidence.codeFiles >= 5) cautions.push('尚未发现自动化测试；若会长期迭代，建议补充最小回归测试。');
  if (verdict === 'strongly_recommended' || verdict === 'recommended') {
    if (!evidence.hasGit) cautions.push('尚未初始化 Git；建议在下一轮实质修改之前建立第一个基线提交。');
  }

  const labels = {
    strongly_recommended: '强烈建议纳入 Git 管理', recommended: '建议纳入 Git 管理', optional: '可选：视迭代情况决定', not_needed: '暂不需要 Git 管理',
  };
  const reasons = [];
  if (forceNotNeeded) reasons.push('已明确为一次性临时工作，使用 Git 的初始化、提交和长期维护成本高于收益。');
  else {
    reasons.push(`综合评分 ${score}/100：${labels[verdict]}。`);
    for (const f of breakdown.filter(x => x.points > 0).sort((a, b) => b.points - a.points).slice(0, 3)) reasons.push(`${f.label}：+${f.points}/${f.max}（${f.evidence}）。`);
    if (score < 35) reasons.push('当前证据更接近轻量笔记、一次性资料或早期草稿，待形成可持续迭代的代码/文档集合后再纳入 Git 更合适。');
  }
  const hasRemote = Boolean(project.git?.remoteUrl);
  const advice = verdict === 'strongly_recommended' || verdict === 'recommended'
    ? evidence.hasGit
      ? [hasRemote ? '工程已初始化 Git 并连接远程仓库，继续按功能/里程碑提交即可。' : '工程已初始化 Git；需要备份或协作时再发布到默认私有的 GitHub 仓库。', '提交前仍由 engineering_git 扫描疑似密钥与超大文件；不要绕过。', hasRemote ? '普通 push 失败时插件会尝试 GitHub API 安全回退；不 force push。' : '保持 .gitignore 生效，避免把依赖/产物/凭据纳入仓库。']
      : ['先补全或确认 .gitignore 与 README，再初始化本地 Git。', '建立首个可回滚基线；之后按功能/里程碑提交，提交说明说明“为什么”。', '默认先使用私有 GitHub 仓库；无需联网协作时本地 Git 已足够。']
    : verdict === 'optional'
      ? ['若接下来会多次修改、需要回滚或多人协作，再升级为 Git 管理。', '若开始写正式代码或长期维护，请重新评估。']
      : ['保留为普通文件即可；如任务升级为长期工程，请重新评估。'];

  const suggestions = {
    gitignore: suggestedGitignore(evidence),
    nextSteps: advice,
  };

  const gh = buildGithubAdvice({ project, context, evidence, deliverable, horizon, verdict, cautions });
  return {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    projectId: project.id,
    projectPath: project.path,
    title: project.title,
    inputs: { deliverable, horizon, collaboration: context.collaboration === true, versionHistory: context.versionHistory === true, externalDelivery: context.externalDelivery === true, plan: String(context.plan || '').slice(0, 1000) || undefined },
    evidence: {
      fileCount: evidence.fileCount, totalBytes: evidence.totalBytes, codeFiles: evidence.codeFiles, codeLines: evidence.codeLines,
      testFiles: evidence.testFiles, docFiles: evidence.docFiles, dataFiles: evidence.dataFiles, assetFiles: evidence.assetFiles,
      manifests: evidence.manifests.slice(0, 15), testsDetected: evidence.testsDetected, ciDetected: evidence.ciDetected,
      hasGit: evidence.hasGit, hasGitignore: evidence.hasGitignore, hasReadme: evidence.hasReadme, heavyPaths: evidence.excludedPresent,
      largeFiles: evidence.largeFiles.slice(0, 15), secretLikeFiles: evidence.secretLikeFiles.slice(0, 15), nestedProjects: evidence.nestedProjects.slice(0, 15),
      nestedManifests: evidence.nestedManifests.slice(0, 30), truncated: evidence.truncated,
    },
    git: { verdict, label: labels[verdict], score, stronglyRecommended: verdict === 'strongly_recommended' || verdict === 'recommended', breakdown, reasons, cautions },
    github: gh,
    suggestions,
    disclaimer: '这是基于项目结构、配置与所提供上下文的规则化初评，供工程决策使用；涉及合规、知识产权或敏感数据时应由负责人复核。',
  };
}

function buildGithubAdvice({ project, context, evidence, deliverable, horizon, verdict, cautions }) {
  const remote = project.git?.remoteUrl || null;
  if (remote) {
    return { verdict: 'connected', label: '已连接 GitHub/远程仓库', recommended: true, reasons: [`已配置 origin：${remote}`], suggestedVisibility: 'private' };
  }
  if (!(verdict === 'strongly_recommended' || verdict === 'recommended')) {
    return { verdict: 'not_needed', label: '暂不需要 GitHub 托管', recommended: false, reasons: ['本地 Git 的必要性尚不高，暂不引入远程协作与发布成本。'], suggestedVisibility: 'private' };
  }
  if (evidence.secretLikeFiles.length) {
    return { verdict: 'hold', label: '先清理疑似敏感文件，再考虑 GitHub', recommended: false, reasons: ['工程含疑似凭据文件；在清理并确认历史未泄露之前不要推送到任何远程，包括私有仓库。'], suggestedVisibility: 'private' };
  }
  const codeish = !['documents', 'research', 'design', 'data', 'temporary'].includes(deliverable);
  const strong = verdict === 'strongly_recommended';
  if (context.collaboration === true || context.externalDelivery === true) {
    return { verdict: 'recommended', label: '建议私有 GitHub 仓库', recommended: true, reasons: ['存在协作、交接、交付或外部审查需求，远程仓库能提供备份、评审和可追溯发布。', '默认使用私有仓库；对外开源前确认许可证、README、敏感信息与依赖合规。'], suggestedVisibility: context.publicOpenSource === true ? 'public-candidate' : 'private' };
  }
  if (strong && codeish && evidence.codeFiles >= 5) {
    return { verdict: 'recommended', label: '建议私有 GitHub 备份', recommended: true, reasons: ['工程已具备持续迭代的代码、依赖与自动化基础，私有远程可提供异地备份、问题跟踪和发布载体。', '个人短期实验可只保留本地 Git；不把私有代码设为公开仓库。'], suggestedVisibility: context.publicOpenSource === true ? 'public-candidate' : 'private' };
  }
  if (horizon === 'long') {
    return { verdict: 'optional', label: '可选：需要备份或协作时再托管 GitHub', recommended: false, reasons: ['长期工程可受益于远程备份，但当前未发现明确的协作/发布要求，本地 Git 已能满足版本回滚。'], suggestedVisibility: context.publicOpenSource === true ? 'public-candidate' : 'private' };
  }
  return { verdict: 'optional', label: '可选：本地 Git 优先，GitHub 非必需', recommended: false, reasons: ['当前以个人本地迭代为主，未发现必须使用远程仓库的证据。'], suggestedVisibility: 'private' };
}

function suggestedGitignore(evidence) {
  const patterns = new Set([
    'node_modules/', '.env', '.env.*', '!.env.example', '!.env.sample', '!.env.template', '*.log', '*.tmp', '*.pem', '*.key',
    '*.p12', '*.pfx', '.dsh-downloads/', '.DS_Store', 'Thumbs.db',
  ]);
  for (const p of evidence.excludedPresent || []) patterns.add(p);
  if (evidence.codeFiles) {
    patterns.add('dist/'); patterns.add('build/'); patterns.add('coverage/'); patterns.add('__pycache__/'); patterns.add('.venv/'); patterns.add('.next/');
  }
  for (const p of evidence.largeFiles || []) if (p.size >= 20 * 1024 * 1024) patterns.add(`# 大文件请勿直接提交：${p.path}`);
  return [...patterns];
}

export function listGitAssessmentsForProject(project) {
  return [];
}
