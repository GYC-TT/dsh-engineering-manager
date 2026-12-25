import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  APP_NAME, PROJECT_MARKER, nowIso, ensureDir, exists, safeJsonRead, writeFileAtomic, writeJsonAtomic,
  sha256, samePath, isWithin, slugify, asciiSlug, toPosix, errorMessage, isDirectory, canonicalPath,
  safeRelPath,
} from './util.js';
import { defaultGitignore } from './git.js';
import { renderArtifacts } from './render.js';
import { shortSessionId } from './session-manager.js';

const STATE_VERSION = 1;
const DISCOVERY_SKIP = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'release', 'artifacts', 'screenshots', '.qa', 'coverage', '__pycache__', '.venv', 'venv', '.next', '.nuxt', '.cache', 'target', 'vendor', '.dsh-downloads', 'downloads', 'logs']);
const SIMPLE_MANIFESTS = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml', 'composer.json', 'deno.json', 'deno.jsonc'];
const EXPLICIT_MARKERS = [PROJECT_MARKER, 'dsh-game.json'];
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9._-]{1,70}$/i;

function normalizeProjectOutcomes(raw) {
  if (!Array.isArray(raw)) throw new Error('outcomes 必须是数组');
  if (raw.length > 8) throw new Error('outcomes 最多 8 项');
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`outcomes[${index}] 必须是对象`);
    const label = String(item.label ?? '').trim().slice(0, 120);
    if (!label) throw new Error(`outcomes[${index}].label 不能为空`);
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    const rawPath = typeof item.path === 'string' ? item.path.trim() : '';
    if (Boolean(url) === Boolean(rawPath)) throw new Error(`outcomes[${index}] 必须且只能提供 path 或 url 之一`);
    if (url) {
      if (!/^https?:\/\//i.test(url) || url.length > 2000) throw new Error(`outcomes[${index}].url 必须是 http(s) URL`);
      return { label, url };
    }
    return { label, path: safeRelPath(rawPath, `outcomes[${index}].path`) };
  });
}

function newState(cfg) {
  const now = nowIso();
  return {
    schemaVersion: STATE_VERSION,
    createdAt: now,
    updatedAt: now,
    root: cfg.root,
    workspacesDir: cfg.workspacesDir,
    registryDir: cfg.registryDir,
    workspaces: [],
    projects: [],
    gitAssessments: [],
    needAssessments: [],
    downloads: [],
  };
}

function normalizeLoaded(raw, cfg) {
  const base = newState(cfg);
  if (!raw || typeof raw !== 'object') return base;
  return {
    ...base, ...raw,
    schemaVersion: STATE_VERSION,
    root: cfg.root, workspacesDir: cfg.workspacesDir, registryDir: cfg.registryDir,
    workspaces: Array.isArray(raw.workspaces) ? raw.workspaces : [],
    projects: Array.isArray(raw.projects) ? raw.projects : [],
    gitAssessments: Array.isArray(raw.gitAssessments) ? raw.gitAssessments : [],
    needAssessments: Array.isArray(raw.needAssessments) ? raw.needAssessments : [],
    downloads: Array.isArray(raw.downloads) ? raw.downloads : [],
  };
}

function pad(n, width = 2) { return String(n).padStart(width, '0'); }
function localStamp(date = new Date()) {
  return { y: date.getFullYear(), stamp: `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`, label: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}` };
}

function hasExplicitMarker(dir) {
  for (const name of EXPLICIT_MARKERS) if (exists(path.join(dir, name))) return true;
  if (exists(path.join(dir, '.git'))) return true;
  return false;
}

function hasAnyMarker(dir) {
  if (hasExplicitMarker(dir)) return true;
  for (const name of SIMPLE_MANIFESTS) if (exists(path.join(dir, name))) return true;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.some(e => e.isFile() && /\.(?:sln|csproj|fsproj)$/i.test(e.name));
  } catch { return false; }
}

function discoverProjectDirs(workspacesDir) {
  const found = [];
  function walk(dir, insideProject, depth) {
    if (depth > 8) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (DISCOVERY_SKIP.has(entry.name) || entry.name.startsWith('.')) continue;
      const child = path.join(dir, entry.name);
      const explicit = hasExplicitMarker(child);
      const candidate = insideProject ? explicit : hasAnyMarker(child);
      if (candidate) found.push(child);
      walk(child, insideProject || candidate, depth + 1);
    }
  }
  if (!exists(workspacesDir)) return found;
  walk(workspacesDir, false, 0);
  return found;
}

function fileExistsAny(dir, names) { return names.some(name => exists(path.join(dir, name))); }

export class EngineeringRegistry {
  constructor(options = {}) {
    this.root = canonicalPath(options.root);
    this.workspacesDir = canonicalPath(options.workspacesDir || path.join(this.root, 'workspaces'));
    this.registryDir = canonicalPath(options.registryDir || path.join(this.root, 'engineering-registry'));
    this.stateFile = path.join(this.registryDir, 'registry.json');
    this.git = options.git || null;
    this.workspaceSource = options.workspaceSource || (() => []);
    this.logger = options.logger || console;
    this.autoProvision = options.autoProvision !== false;
    this._afterPersist = null;
    this._chain = Promise.resolve();
    let loaded = null;
    try { loaded = safeJsonRead(this.stateFile, null); } catch (error) { this.logger.warn?.(`engineering-manager: ${errorMessage(error)}`); }
    this.state = normalizeLoaded(loaded, this);
    this._lastSnapshot = this._stableSnapshot();
    this.ready = null;
  }

  _stableSnapshot() { const { updatedAt, ...rest } = this.state; return JSON.stringify(rest); }
  _canonical(input) { try { return fs.realpathSync.native(input); } catch { try { return fs.realpathSync(input); } catch { return path.resolve(input); } } }
  _idExists(id, ignoreProject) { return this.state.projects.some(p => p.id === id && p !== ignoreProject); }
  _serialized(task) {
    const run = this._chain.then(task, task);
    this._chain = run.then(() => undefined, () => undefined);
    return run;
  }

  setAfterPersist(fn) { this._afterPersist = fn; }

  async init() {
    ensureDir(this.workspacesDir);
    ensureDir(this.registryDir);
    this.root = this._canonical(this.root);
    this.workspacesDir = this._canonical(this.workspacesDir);
    this.registryDir = this._canonical(this.registryDir);
    this.stateFile = path.join(this.registryDir, 'registry.json');
    this.state.root = this.root; this.state.workspacesDir = this.workspacesDir; this.state.registryDir = this.registryDir;
    const ignoreFile = path.join(this.registryDir, '.gitignore');
    if (!exists(ignoreFile)) writeFileAtomic(ignoreFile, 'downloads/\n*.tmp\n.DS_Store\nThumbs.db\n');
    if (!this.ready) this.ready = this.sync('startup');
    return this.ready;
  }

  sync(reason = 'manual') {
    return this._serialized(async () => {
      try {
        let workspaces = [];
        try { workspaces = (await this.workspaceSource()) || []; } catch (error) { this.logger.warn?.(`engineering-manager: 无法读取 DSH 工作区：${errorMessage(error)}`); }
        const wsRecords = [];
        for (const ws of workspaces) {
          if (!ws || typeof ws.path !== 'string') continue;
          const canonical = this._canonical(ws.path);
          if (!isWithin(this.workspacesDir, canonical)) continue;
          wsRecords.push({ id: String(ws.id ?? ws.path), title: String(ws.title ?? path.basename(canonical)), path: canonical });
        }
        this.state.workspaces = wsRecords;

        const discovered = discoverProjectDirs(this.workspacesDir);
        const before = this.state.projects.length;
        for (const dir of discovered) {
          const canonical = this._canonical(dir);
          if (this.state.projects.some(p => samePath(p.path, canonical))) continue;
          // A directory nested inside another project is only a separate project
          // when it carries its own explicit marker (dsh-game.json, .dsh-project.json
          // or .git). This includes the standalone iron-front-tank game and ignores
          // package.json-only subpackages such as its desktop/ Electron shell.
          if (this._findProjectContaining(canonical) && !hasExplicitMarker(canonical)) continue;
          this.state.projects.push(this._makeDiscoveredRecord(canonical));
        }
        for (const project of this.state.projects) {
          if (!project.sessionIds) project.sessionIds = [];
          project.missing = !isDirectory(project.path);
        }
        for (const ws of this.state.workspaces) {
          const p = this.state.projects.find(item => samePath(item.path, ws.path));
          ws.kind = p ? 'project' : 'container';
          ws.projectId = p?.id ?? null;
        }
        this._updateWorkspaceInfo();
        for (const project of this.state.projects) {
          if (!project.missing) await this._refreshGitFor(project);
          else project.git = { initialized: false, missing: true };
        }
        await this._refreshManagementRepository();
        await this._persist(`sync:${reason}`);
        return {
          ok: true, reason, workspaceCount: this.state.workspaces.length,
          projectCount: this.state.projects.length, newProjects: this.state.projects.length - before,
          updatedAt: this.state.updatedAt, registryDir: this.registryDir,
        };
      } catch (error) {
        this.logger.warn?.(`engineering-manager: sync 失败：${errorMessage(error)}`);
        throw error;
      }
    });
  }

  _makeDiscoveredRecord(dir) {
    let marker = null, game = null, pkg = null;
    try { marker = safeJsonRead(path.join(dir, PROJECT_MARKER), null); } catch {}
    try { game = safeJsonRead(path.join(dir, 'dsh-game.json'), null); } catch {}
    try { pkg = safeJsonRead(path.join(dir, 'package.json'), null); } catch {}
    let base = marker?.id || game?.id || (typeof pkg?.name === 'string' ? pkg.name.split('/').pop() : null) || path.basename(dir);
    let id = slugify(base, 'project', 48);
    if (!/^[a-z0-9]/.test(id)) id = `prj-${id}`;
    if (this._idExists(id)) id = `${id}-${sha256(path.resolve(dir).toLowerCase()).slice(0, 6)}`;
    if (this._idExists(id)) id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
    const kind = marker?.kind || (game ? 'game' : pkg?.dsh?.bundle ? 'plugin' : 'software');
    const title = String(marker?.title || game?.title || pkg?.displayName || pkg?.title || (pkg?.description?.length <= 70 ? pkg.description : null) || pkg?.name || path.basename(dir)).slice(0, 160);
    const description = String(marker?.description || game?.tagline || pkg?.description || '').slice(0, 2000);
    const tags = Array.isArray(marker?.tags) ? marker.tags : (Array.isArray(game?.tags) ? game.tags : []);
    const now = nowIso();
    return {
      id, title, path: this._canonical(dir), kind, description, tags: tags.map(String).filter(Boolean).slice(0, 20),
      origin: 'discovered', status: 'active', missing: false, workspaceId: null, workspaceName: null, workspacePath: null,
      primarySessionId: null, sessionIds: [], createdAt: now, updatedAt: now, git: { initialized: false },
      lastAssessmentId: null, gitRecommendation: null, lastNeedAssessmentId: null,
    };
  }

  _makeProjectRecord({ dir, id, title, kind = 'software', description = '', detail = '', outcomes = [], tags = [], origin = 'registered', sessionId = null }) {
    const now = nowIso();
    return {
      id, title: String(title).slice(0, 160), path: this._canonical(dir), kind, description: String(description || '').slice(0, 2000), tags: (Array.isArray(tags) ? tags : []).map(String).filter(Boolean).slice(0, 20),
      detail: String(detail || '').slice(0, 4000), outcomes: normalizeProjectOutcomes(outcomes),
      origin, status: 'active', missing: false, workspaceId: null, workspaceName: null, workspacePath: null,
      primarySessionId: sessionId, sessionIds: sessionId ? [sessionId] : [], createdAt: now, updatedAt: now,
      git: { initialized: false }, lastAssessmentId: null, gitRecommendation: null, lastNeedAssessmentId: null,
    };
  }

  _workspaceFor(dir) {
    let best = null;
    for (const ws of this.state.workspaces) if (isWithin(ws.path, dir) && (!best || ws.path.length > best.path.length)) best = ws;
    return best;
  }
  _updateWorkspaceInfo() {
    for (const project of this.state.projects) {
      const ws = this._workspaceFor(project.path);
      project.workspaceId = ws?.id ?? null;
      project.workspaceName = ws?.title ?? null;
      project.workspacePath = ws?.path ?? null;
    }
  }
  _findProjectContaining(candidate) {
    let best = null;
    for (const project of this.state.projects) {
      if (!isWithin(project.path, candidate)) continue;
      if (!best || project.path.length > best.path.length) best = project;
    }
    return best;
  }
  _findProjectByPath(target) { return this.state.projects.find(p => samePath(p.path, target)) || null; }
  _findProjectBySession(sessionId) { return this.state.projects.find(p => Array.isArray(p.sessionIds) && p.sessionIds.includes(sessionId)) || null; }

  async _refreshManagementRepository() {
    if (!this.git) return;
    try {
      const status = await this.git.gitStatus(this.registryDir);
      if (!status.initialized || !status.remoteUrl) return;
      const next = {
        repositoryUrl: String(status.remoteUrl).replace(/\.git$/i, ''),
        branch: status.branch || 'main',
        visibility: this.state.managementRepository?.visibility || 'private',
      };
      const prev = this.state.managementRepository || {};
      if (prev.repositoryUrl !== next.repositoryUrl || prev.branch !== next.branch || prev.visibility !== next.visibility) this.state.managementRepository = next;
    } catch {}
  }

  async _refreshGitFor(project) {
    if (this.git && typeof this.git.gitStatus === 'function') {
      try { project.git = await this.git.gitStatus(project.path); }
      catch (error) { project.git = { initialized: false, error: errorMessage(error) }; }
    } else project.git = { initialized: false };
    project.git = { ...project.git, checkedAt: nowIso() };
  }

  async _persist(reason) {
    const snapshot = this._stableSnapshot();
    const changed = snapshot !== this._lastSnapshot;
    if (changed) {
      this.state.updatedAt = nowIso();
      writeJsonAtomic(this.stateFile, this.state);
      this._lastSnapshot = snapshot;
    }
    let renderedChanged = false;
    const artifacts = renderArtifacts(this.state);
    for (const [name, content] of artifacts) {
      const file = path.join(this.registryDir, name);
      let previous = null;
      try { previous = fs.readFileSync(file, 'utf8'); } catch {}
      if (previous !== content) { writeFileAtomic(file, content); renderedChanged = true; }
    }
    if ((changed || renderedChanged) && this._afterPersist) {
      try { await this._afterPersist({ reason, registryDir: this.registryDir }); }
      catch (error) { this.logger.warn?.(`engineering-manager: 登记库写入后处理失败（不影响数据）：${errorMessage(error)}`); }
    }
    return changed;
  }

  async provisionSession(agent, { source, workingDirectory, signal } = {}) {
    if (!this.autoProvision) return { status: 'skipped', reason: 'auto-provision-disabled' };
    return this._serialized(async () => {
      try {
        if (source !== 'startup') return { status: 'skipped', reason: 'not-a-new-session' };
        const session = agent?.session;
        if (!session) return { status: 'skipped', reason: 'no-session' };
        const header = session.header || {};
        if (header.parentSession || header.origin || header.isSeeded || Number(session.inheritedEventCount || 0) > 0) {
          return { status: 'skipped', reason: 'derived-session' };
        }
        const sessionId = String(agent.id ?? session.id);
        const existing = this._findProjectBySession(sessionId);
        if (existing) return { status: 'already-linked', projectId: existing.id, path: existing.path };
        const originalRaw = workingDirectory?.get ? workingDirectory.get(session) : (header.cwd || process.cwd());
        const original = this._canonical(originalRaw || process.cwd());
        if (!isDirectory(original)) return { status: 'skipped', reason: 'original-directory-missing', path: original };
        let baseDir, workspaceLabel;
        if (isWithin(this.workspacesDir, original) && !samePath(original, this.workspacesDir)) {
          const ws = this._workspaceFor(original);
          baseDir = path.join(ws?.path || original, 'projects');
          workspaceLabel = ws?.title || path.basename(original);
        } else {
          baseDir = path.join(this.workspacesDir, '_inbox');
          workspaceLabel = '未归类';
        }
        if (!isWithin(this.workspacesDir, baseDir)) return { status: 'skipped', reason: 'outside-workspaces-root' };
        const short = shortSessionId(sessionId);
        let id = `s-${sessionId.replace(/^session-/, '')}`;
        if (this._idExists(id)) id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
        const title = `未命名会话 · ${short}`;
        let dir = null;
        for (let attempt = 0; attempt < 10; attempt++) {
          const folderName = attempt === 0 ? `未命名会话-${short}` : `未命名会话-${short}-${crypto.randomBytes(1).toString('hex')}`;
          const candidate = path.join(baseDir, folderName);
          if (exists(candidate)) continue;
          try { fs.mkdirSync(candidate, { recursive: true }); dir = candidate; break; } catch (error) { if (error.code !== 'EEXIST') throw error; }
        }
        if (!dir || !exists(dir)) throw new Error('无法为新工程分配唯一目录');
        const marker = { schemaVersion: 1, id, title, createdAt: nowIso(), sessionId, managedBy: APP_NAME };
        try {
          writeJsonAtomic(path.join(dir, PROJECT_MARKER), marker);
          writeFileAtomic(path.join(dir, 'README.md'), `# ${title}\n\n> 此目录由 DSH 工程管理器为新顶层会话自动创建的独立文件夹。\n\n- 工程 ID：\`${id}\`\n- 入站会话：\`${sessionId}\`\n- 所属 DSH 工作区：${workspaceLabel}\n\nDSH 生成该会话的内容标题后，文件夹和登记名称会自动同步为标题。\n\n## 开始工作\n\n1. 在会话中直接描述目标；当前工作目录已经是本目录，本会话的文件与资料请全部保存在这里。\n2. 让助理调用 \`engineering_git\` 的 \`assess\`，根据实际目标判断是否需要 Git 管理。\n3. 如确需外部 GitHub 资源，先调用 \`engineering_resource\` 的 \`assess\`，再由安全下载/应用流程引入。\n\n不要在本目录保存 API Key、密码、令牌等密钥；它们不应进入版本库。\n`);
          writeFileAtomic(path.join(dir, '.gitignore'), defaultGitignore());
          const rec = this._makeProjectRecord({ dir, id, title, kind: 'unclassified', description: '每个顶层会话独享的工程目录；命名将跟随 DSH 会话内容标题。', tags: ['session'], origin: 'auto', sessionId });
          rec.workspaceId = this._workspaceFor(original)?.id ?? null;
          rec.workspaceName = this._workspaceFor(original)?.title ?? workspaceLabel;
          rec.workspacePath = this._workspaceFor(original)?.path ?? null;
          await workingDirectory.set(agent, dir, signal);
          this.state.projects.push(rec);
          await this._persist('auto-provision');
          return { status: 'created', projectId: id, path: dir, title };
        } catch (error) {
          try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
          throw error;
        }
      } catch (error) {
        this.logger.warn?.(`engineering-manager: 自动工程建档失败（不阻断会话）：${errorMessage(error)}`);
        return { status: 'error', error: errorMessage(error) };
      }
    });
  }

  _newAutoId() { return `p-${localStamp().stamp}-${crypto.randomBytes(3).toString('hex')}`; }

  _looksLikeExistingProject(dir) {
    if (exists(path.join(dir, '.git'))) return true;
    return projectHasManifest(dir);
  }

  _titleForExisting(dir) {
    try {
      const marker = safeJsonRead(path.join(dir, PROJECT_MARKER), null);
      const game = safeJsonRead(path.join(dir, 'dsh-game.json'), null);
      const pkg = safeJsonRead(path.join(dir, 'package.json'), null);
      return String(marker?.title || game?.title || pkg?.displayName || pkg?.title || pkg?.description || pkg?.name || path.basename(dir)).slice(0, 160);
    } catch { return path.basename(dir); }
  }

  _linkSessionInternal(project, sessionId) {
    if (!Array.isArray(project.sessionIds)) project.sessionIds = [];
    if (!project.sessionIds.includes(sessionId)) project.sessionIds.push(sessionId);
    if (!project.primarySessionId) project.primarySessionId = sessionId;
    project.updatedAt = nowIso();
  }

  async registerExisting(input = {}) {
    return this._serialized(async () => {
      if (!input.path || typeof input.path !== 'string') throw new Error('register 需要现有工程目录 path');
      if (!isDirectory(input.path)) throw new Error(`工程目录不存在或不是目录：${input.path}`);
      const target = this._canonical(input.path);
      if (!isWithin(this.workspacesDir, target) || samePath(target, this.workspacesDir)) throw new Error(`只能登记位于工作区存储根内的目录：${this.workspacesDir}`);
      const found = this._findProjectByPath(target);
      if (found) return { ok: true, alreadyRegistered: true, project: found };
      const parent = this._findProjectContaining(target);
      if (parent) throw new Error(`该目录位于已登记工程 ${parent.id} 内，不能重复登记为独立工程。`);
      let id = input.id && PROJECT_ID_RE.test(input.id) ? input.id : null;
      if (id && this._idExists(id)) throw new Error(`工程 ID 已存在：${id}`);
      if (!id) {
        const base = slugify(input.title || path.basename(target), 'project', 48);
        id = base;
        if (this._idExists(id)) id = `${id}-${sha256(target.toLowerCase()).slice(0, 6)}`;
        if (this._idExists(id)) id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
      }
      const rec = this._makeProjectRecord({
        dir: target, id, title: input.title || this._titleForExisting(target), kind: input.kind || 'software',
        description: input.description || '', detail: input.detail || '', outcomes: input.outcomes || [], tags: input.tags || [], origin: 'registered',
      });
      this._updateWorkspaceInfo();
      await this._refreshGitFor(rec);
      this.state.projects.push(rec);
      await this._persist('register');
      return { ok: true, alreadyRegistered: false, project: rec };
    });
  }

  async updateProject(ref, patch = {}, agent = null) {
    return this._serialized(async () => {
      const project = this.resolveProjectRef(ref, agent);
      let changed = false;
      if (patch.title !== undefined) {
        const title = String(patch.title).trim();
        if (!title || title.length > 160) throw new Error('title 必须为 1–160 字符');
        project.title = title; changed = true;
      }
      if (patch.description !== undefined) { project.description = String(patch.description).slice(0, 2000); changed = true; }
      if (patch.detail !== undefined) { project.detail = String(patch.detail).slice(0, 4000); changed = true; }
      if (patch.outcomes !== undefined) { project.outcomes = normalizeProjectOutcomes(patch.outcomes); changed = true; }
      if (patch.titleCuration !== undefined) {
        const value = patch.titleCuration;
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('titleCuration 必须是对象');
        project.titleCuration = JSON.parse(JSON.stringify(value)); changed = true;
      }
      if (patch.kind !== undefined) { project.kind = String(patch.kind).slice(0, 40) || 'other'; changed = true; }
      if (patch.tags !== undefined) { project.tags = (Array.isArray(patch.tags) ? patch.tags : []).map(String).filter(Boolean).slice(0, 20); changed = true; }
      if (changed) {
        project.updatedAt = nowIso();
        await this._persist('update-project');
      }
      return { ok: true, changed, project: this.details(project) };
    });
  }

  async linkCurrent(ref, sessionId) {
    return this._serialized(async () => {
      if (!sessionId) throw new Error('缺少当前会话 ID');
      const project = this.resolveProjectRef(ref);
      const previous = this._findProjectBySession(sessionId);
      if (previous && previous !== project) {
        previous.sessionIds = previous.sessionIds.filter(id => id !== sessionId);
        if (previous.primarySessionId === sessionId) previous.primarySessionId = previous.sessionIds[0] ?? null;
        previous.updatedAt = nowIso();
      }
      this._linkSessionInternal(project, sessionId);
      project.updatedAt = nowIso();
      await this._persist('link-session');
      return { ok: true, projectId: project.id, path: project.path, title: project.title };
    });
  }

  resolveProjectRef(ref, agent = null) {
    if (ref && typeof ref === 'object') ref = ref.id;
    if (ref === undefined || ref === null || ref === '' || ref === 'current') {
      const sessionId = agent?.id ? String(agent.id) : null;
      if (sessionId) {
        const bySession = this._findProjectBySession(sessionId);
        if (bySession) return bySession;
      }
      throw new Error('当前会话尚未关联已登记工程。请先调用 engineering_projects 的 list/search 找到工程并 link_current，或在新会话中让系统自动建档。');
    }
    const text = String(ref).trim();
    let p = this.state.projects.find(item => item.id === text);
    if (p) return p;
    p = this.state.projects.find(item => samePath(item.path, text));
    if (p) return p;
    p = this.state.projects.find(item => item.primarySessionId === text || item.sessionIds?.includes(text));
    if (p) return p;
    const lower = text.toLowerCase();
    const titleMatches = this.state.projects.filter(item => item.title.toLowerCase() === lower);
    if (titleMatches.length === 1) return titleMatches[0];
    if (isDirectory(text)) {
      const canonical = this._canonical(text);
      p = this._findProjectContaining(canonical);
      if (p) return p;
    }
    if (titleMatches.length > 1) throw new Error(`存在多个同名工程，请使用工程 ID：${titleMatches.map(x => x.id).join('、')}`);
    throw new Error(`未找到工程：${ref}。可先用 engineering_projects 的 list/search 查询。`);
  }

  summary(project) {
    const git = project.git || {};
    return {
      id: project.id, title: project.title, path: project.path, kind: project.kind, origin: project.origin,
      workspaceName: project.workspaceName, workspaceId: project.workspaceId, description: project.description,
      tags: project.tags || [], sessionIds: project.sessionIds || [], primarySessionId: project.primarySessionId || null,
      missing: Boolean(project.missing), updatedAt: project.updatedAt, createdAt: project.createdAt,
      git: {
        initialized: Boolean(git.initialized), branch: git.branch || null, clean: git.clean ?? null,
        head: git.head || null, commitCount: git.commitCount ?? 0, remoteUrl: git.remoteUrl || null,
        ahead: git.ahead ?? 0, behind: git.behind ?? 0, upstream: git.upstream || null,
        staged: git.staged ?? 0, unstaged: git.unstaged ?? 0, untracked: git.untracked ?? 0,
      },
      lastAssessmentId: project.lastAssessmentId || null,
      gitRecommendation: project.gitRecommendation || null,
    };
  }

  details(project) {
    const assessment = project.lastAssessmentId ? this.state.gitAssessments.find(a => a.id === project.lastAssessmentId) : null;
    const needAssessment = project.lastNeedAssessmentId ? this.state.needAssessments.find(a => a.id === project.lastNeedAssessmentId) : null;
    return { ...this.summary(project), detail: project.detail || '', outcomes: Array.isArray(project.outcomes) ? project.outcomes : [], titleCuration: project.titleCuration || null, fullGit: project.git || {}, assessment: assessment || null, needAssessment: needAssessment || null, registryFile: this.stateFile, boardFile: path.join(this.registryDir, 'index.html') };
  }

  listProjects(filter = {}) {
    let items = this.state.projects.map(p => this.summary(p));
    if (filter.workspace) items = items.filter(p => (p.workspaceName || '未归类').toLowerCase() === String(filter.workspace).toLowerCase());
    if (filter.git === 'initialized') items = items.filter(p => p.git.initialized);
    else if (filter.git === 'none') items = items.filter(p => !p.git.initialized);
    else if (filter.git === 'remote') items = items.filter(p => p.git.remoteUrl);
    if (filter.query) items = items.filter(p => this._matchSummary(p, filter.query));
    const total = items.length;
    const offset = Math.max(0, Math.floor(Number(filter.offset) || 0));
    const limit = Math.min(100, Math.max(1, Math.floor(Number(filter.limit) || 50)));
    return { total, offset, limit, projects: items.slice(offset, offset + limit) };
  }

  _matchSummary(p, query) {
    const q = String(query).toLowerCase();
    return [p.id, p.title, p.path, p.kind, p.description, p.workspaceName, (p.tags || []).join(' '), (p.sessionIds || []).join(' '), p.git?.remoteUrl].filter(Boolean).join(' ').toLowerCase().includes(q);
  }

  searchProjects(query, filter = {}) {
    if (!query || !String(query).trim()) return this.listProjects(filter);
    return this.listProjects({ ...filter, query: String(query).trim() });
  }

  async recordGitAssessment(project, assessment) {
    return this._serialized(async () => {
      const id = `git-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      const record = { id, ...assessment };
      this.state.gitAssessments.unshift(record);
      if (this.state.gitAssessments.length > 200) this.state.gitAssessments.length = 200;
      project.lastAssessmentId = id;
      project.gitRecommendation = { verdict: record.git.verdict, score: record.git.score, label: record.git.label, github: record.github.verdict, assessedAt: record.createdAt };
      project.updatedAt = nowIso();
      await this._persist('git-assessment');
      return record;
    });
  }

  async recordNeedAssessment(project, assessment) {
    return this._serialized(async () => {
      const id = `need-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      const record = { id, ...assessment };
      this.state.needAssessments.unshift(record);
      if (this.state.needAssessments.length > 200) this.state.needAssessments.length = 200;
      project.lastNeedAssessmentId = id;
      project.updatedAt = nowIso();
      await this._persist('resource-assessment');
      return record;
    });
  }

  async addDownloadRecord(record) {
    return this._serialized(async () => {
      this.state.downloads.push(record);
      if (this.state.downloads.length > 500) this.state.downloads.splice(0, this.state.downloads.length - 500);
      await this._persist('download-fetched');
      return record;
    });
  }

  async updateDownloadRecord(id, patch) {
    return this._serialized(async () => {
      const record = this.state.downloads.find(d => d.id === id);
      if (!record) throw new Error(`下载记录不存在：${id}`);
      Object.assign(record, patch, { updatedAt: nowIso() });
      await this._persist('download-updated');
      return record;
    });
  }

  getDownloadRecord(id) { return this.state.downloads.find(d => d.id === id) || null; }
  listDownloadRecords(projectId = null) { return this.state.downloads.filter(d => !projectId || d.projectId === projectId); }
  getGitAssessment(id) { return this.state.gitAssessments.find(a => a.id === id) || null; }
  getNeedAssessment(id) { return this.state.needAssessments.find(a => a.id === id) || null; }
}

function projectHasManifest(dir) {
  for (const name of [...SIMPLE_MANIFESTS, 'dsh-game.json', PROJECT_MARKER]) if (exists(path.join(dir, name))) return true;
  return false;
}
