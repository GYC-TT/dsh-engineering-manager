import fs from 'node:fs';
import path from 'node:path';
import {
  APP_NAME, PROJECT_MARKER, nowIso, ensureDir, exists, isDirectory, isWithin, samePath,
  safeJsonRead, writeJsonAtomic, writeFileAtomic, errorMessage, canonicalPath, redact,
} from './util.js';
import { defaultGitignore } from './git.js';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export function shortSessionId(sessionId) {
  return String(sessionId || '').replace(/^session-/, '').replace(/-/g, '').slice(0, 8) || 'unknown';
}

export function safeFolderName(title, sessionId) {
  let name = String(title || '').normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '');
  if (!name) name = `未命名会话-${shortSessionId(sessionId)}`;
  if (name.length > 80) name = Array.from(name).slice(0, 80).join('').trim().replace(/[. ]+$/g, '');
  if (!name || name === '.' || name === '..') name = `未命名会话-${shortSessionId(sessionId)}`;
  if (WINDOWS_RESERVED.test(name)) name = `会话-${name}`;
  return name;
}

/**
 * Local plugin source folders linked into the current DSH profile must never
 * be renamed behind the profile's back: the `link:`/`file:` dependency and the
 * `node_modules` junction both point at the original absolute path, and Node's
 * loader/HMR keeps the directory busy on Windows.  Read those links from the
 * live profile so a newly installed local plugin is protected automatically,
 * without hand-maintaining `protectedProjectIds`.
 * @param {string|null|undefined} profileDir absolute path of the DSH profile
 * @returns {string[]} canonical link targets referenced by the profile
 */
export function linkedPluginPathsForProfile(profileDir) {
  if (!profileDir) return [];
  const found = new Set();
  let pkg = null;
  try { pkg = safeJsonRead(path.join(profileDir, 'package.json'), null); } catch { pkg = null; }
  if (!pkg || typeof pkg !== 'object') return [];
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const group = pkg[key];
    if (!group || typeof group !== 'object') continue;
    for (const [name, spec] of Object.entries(group)) {
      if (typeof spec !== 'string') continue;
      const link = /^(?:link|file):(.+)$/i.exec(spec.trim());
      if (link) {
        let raw = link[1].trim();
        try { raw = decodeURIComponent(raw); } catch {}
        found.add(canonicalPath(path.resolve(profileDir, raw)));
      }
      try {
        found.add(canonicalPath(path.join(profileDir, 'node_modules', ...name.split('/'))));
      } catch {}
    }
  }
  return [...found].filter(Boolean);
}

/** Windows keeps a directory busy while another process (or the loader's file
 * watcher) holds a handle inside it; a plain rename then fails with these
 * codes.  Such a lock is a transient per-session condition, never a reason to
 * abort reconciliation for every other session. */
function isDirectoryRenameBlocked(error) {
  return Boolean(error) && ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(error.code);
}

function projectIdForSession(sessionId) {
  const uuid = String(sessionId).replace(/^session-/, '').replace(/[^a-zA-Z0-9_-]/g, '');
  return `s-${uuid}`.slice(0, 70);
}

/**
 * A renamed session folder can still be used by already-published absolute
 * file links (chat references and DSH present cards are path-only).  Keep a
 * directory junction/symlink at every former path and point it at the new
 * folder.  Removing this kind of link never removes the target's contents.
 */
function ensureDirectoryAlias(alias, target) {
  const resolvedAlias = path.resolve(String(alias));
  const resolvedTarget = path.resolve(String(target));
  if (samePath(resolvedAlias, resolvedTarget)) return 'skipped-same';
  let currentStat = null;
  try { currentStat = fs.lstatSync(resolvedAlias); } catch {}
  if (currentStat) {
    if (!currentStat.isSymbolicLink()) throw new Error('兼容路径已被真实文件或目录占用');
    let currentTarget = '';
    try { currentTarget = canonicalPath(resolvedAlias); } catch {}
    if (currentTarget && samePath(currentTarget, resolvedTarget)) return 'unchanged';
    fs.unlinkSync(resolvedAlias);
  }
  ensureDir(path.dirname(resolvedAlias));
  fs.symlinkSync(resolvedTarget, resolvedAlias, process.platform === 'win32' ? 'junction' : 'dir');
  return 'created';
}

/**
 * One top-level DSH session owns one content-named folder under its workspace's
 * projects/ directory. DSH produces the session title (provider/user); this
 * manager only mirrors that title to the folder and the project registry.
 * It updates the session's Host working directory via the public service for
 * live sessions, or appends a standard workspace-root/change event to an
 * inactive session log through SessionPersistence.
 */
export class SessionFolderManager {
  constructor({ registry, agents, workingDirectory, getSessionTitle, sessionPersistence, workspaceRegistry, logger, protectedProjectIds = [], profileDir = null }) {
    this.registry = registry;
    this.agents = agents;
    this.workingDirectory = workingDirectory;
    this.getSessionTitle = getSessionTitle;
    this.sessionPersistence = sessionPersistence;
    this.workspaceRegistry = workspaceRegistry;
    this.logger = logger || console;
    this.cache = new Map();
    this.profileDir = profileDir || null;
    // Linked local plugins stay at their installed path even if the user later
    // changes that session's title; otherwise the profile junction would break.
    this.protectedProjectIds = new Set((Array.isArray(protectedProjectIds) ? protectedProjectIds : []).map(String));
  }

  async _workspaces() {
    const list = this.workspaceRegistry?.list?.() || [];
    return list.map(w => ({ id: String(w.id), title: w.title, path: canonicalPath(w.path) }));
  }

  async _listSessions() {
    if (!this.sessionPersistence) throw new Error('sessionPersistence 服务不可用，无法管理会话目录。');
    const workspaces = await this._workspaces();
    const snapshots = await this.sessionPersistence.list();
    const out = [];
    for (const snapshot of snapshots) {
      const header = snapshot.header || {};
      const id = String(header.id || '');
      if (!id.startsWith('session-')) continue;
      if (header.parentSession || header.origin || Number(header.delegationDepth || 0) > 0) continue;
      const original = canonicalPath(header.cwd || '');
      const ws = workspaces.filter(w => isWithin(w.path, original)).sort((a, b) => b.path.length - a.path.length)[0] || null;
      if (!ws && !this.registry.state.projects.some(p => Array.isArray(p.sessionIds) && p.sessionIds.includes(id))) continue;
      out.push({ snapshot, id, header, originalCwd: original, workspace: ws });
    }
    return out;
  }

  async _meta(entry) {
    const { snapshot, id, header, originalCwd } = entry;
    const live = this.agents?.get?.(id);
    if (live) {
      let title = '';
      try { title = String(this.getSessionTitle?.()?.get?.(live.session)?.title || ''); } catch {}
      let effectiveCwd = originalCwd;
      try { effectiveCwd = canonicalPath(this.workingDirectory.get(live.session)); } catch {}
      return { id, title, titleSource: title ? 'live' : '', originalCwd, effectiveCwd, nextSeq: header.eventCount || 0, live: true };
    }
    const cacheKey = snapshot.revision !== undefined ? String(snapshot.revision) : `${snapshot.eventCount ?? ''}:${snapshot.sizeBytes ?? ''}`;
    const cached = this.cache.get(id);
    if (cached && cached.key === cacheKey && cached.key !== ':') return { ...cached.meta, live: false };
    const handle = await this.sessionPersistence.open(id, 'read');
    let title = ''; let titleSource = ''; let effectiveCwd = originalCwd; let nextSeq = 0;
    try {
      let offset = 0; const chunk = 300;
      for (;;) {
        const result = await handle.read(offset, chunk);
        const events = result.events || [];
        if (!events.length) break;
        for (const event of events) {
          if (Number.isInteger(event.seq)) nextSeq = Math.max(nextSeq, event.seq + 1);
          if (event.type === 'session/title' && event.data && typeof event.data.title === 'string' && event.data.title.trim()) {
            title = event.data.title; titleSource = event.data.source?.kind || '';
          }
          if (event.type === 'workspace-root/change' && event.data && typeof event.data.cwd === 'string' && event.data.cwd.trim()) {
            effectiveCwd = canonicalPath(event.data.cwd);
          }
        }
        offset += events.length;
        if (events.length < chunk) break;
      }
    } finally { await handle.close().catch(() => {}); }
    const meta = { id, title, titleSource, originalCwd, effectiveCwd, nextSeq, live: false };
    if (cacheKey !== ':') this.cache.set(id, { key: cacheKey, meta });
    return { ...meta };
  }

  async _chooseTarget(baseDir, folderName, sessionId, currentPath, project) {
    const short = shortSessionId(sessionId);
    const occupied = new Set(this.registry.state.projects.filter(p => p !== project).map(p => canonicalPath(p.path).toLowerCase()));
    const variants = [folderName, `${folderName}-${short}`];
    for (let i = 2; i < 100; i++) variants.push(`${folderName}-${short}-${i}`);
    for (const base of variants) {
      const candidate = path.join(baseDir, base);
      if (currentPath && samePath(candidate, currentPath)) return candidate;
      if (exists(candidate) || occupied.has(candidate.toLowerCase())) {
        // An unowned, already existing folder with the exact content title is
        // adopted when this session has no project record yet (for example the
        // folder was prepared by a one-time migration).
        if (!project && exists(candidate) && !occupied.has(candidate.toLowerCase())) return candidate;
        continue;
      }
      return candidate;
    }
    throw new Error(`无法为会话 ${sessionId} 找到唯一文件夹名（${folderName}）`);
  }

  _seedFolder(dir, project) {
    ensureDir(dir);
    const markerFile = path.join(dir, PROJECT_MARKER);
    const marker = { schemaVersion: 1, id: project.id, title: project.title, createdAt: project.createdAt || nowIso(), sessionId: project.primarySessionId || project.sessionIds?.[0] || null, managedBy: APP_NAME };
    if (!exists(markerFile)) writeJsonAtomic(markerFile, marker);
    else {
      try {
        const current = safeJsonRead(markerFile, null);
        if (!current || current.title !== project.title) writeJsonAtomic(markerFile, { ...(current || marker), title: project.title });
      } catch {}
    }
    const readme = path.join(dir, 'README.md');
    if (!exists(readme)) {
      const title = project.title;
      writeFileAtomic(readme, `# ${title}\n\n> 此目录由 DSH 工程管理器为独立会话自动管理。\n\n- 工程 ID：\`${project.id}\`\n- 会话：\`${project.primarySessionId || project.sessionIds?.[0] || ''}\`\n- 更新时间：${nowIso()}\n\n本会话的文件、资料和产物应全部保存在此目录内。\n`);
    }
    const ignore = path.join(dir, '.gitignore');
    if (!exists(ignore)) writeFileAtomic(ignore, defaultGitignore());
  }

  _touchMarker(dir, project) {
    const markerFile = path.join(dir, PROJECT_MARKER);
    if (!exists(markerFile)) return;
    try {
      const current = safeJsonRead(markerFile, null);
      if (!current || current.title !== project.title) writeJsonAtomic(markerFile, { ...(current || {}), title: project.title });
    } catch {}
  }

  async _setCwd(entry, meta, target, force = false) {
    const live = this.agents?.get?.(entry.id);
    if (live) {
      let current = meta.effectiveCwd;
      try { current = canonicalPath(this.workingDirectory.get(live.session)); } catch {}
      // A compatibility junction canonicalizes to the new target; still move
      // the live session off the old alias after a rename so its cwd is the
      // canonical content-named folder.
      if (force || !samePath(current, target)) {
        await this.workingDirectory.set(live, target);
        meta.effectiveCwd = target;
        return 'live-set';
      }
      return 'unchanged';
    }
    if (!force && samePath(meta.effectiveCwd, target)) return 'unchanged';
    const handle = await this.sessionPersistence.open(entry.id, 'write');
    try {
      await handle.append([{ type: 'workspace-root/change', seq: meta.nextSeq, time: Date.now(), data: { cwd: target } }]);
      await handle.flush();
    } finally { await handle.close().catch(() => {}); }
    meta.effectiveCwd = target; meta.nextSeq += 1;
    this.cache.delete(entry.id);
    return 'log-appended';
  }

  async status() {
    const sessions = await this._listSessions();
    const liveWorkspaces = this.workspaceRegistry?.list?.() || [];
    const rows = [];
    for (const entry of sessions) {
      try {
        const meta = await this._meta(entry);
        const project = this.registry.state.projects.find(p => Array.isArray(p.sessionIds) && p.sessionIds.includes(entry.id)) || null;
        let workspaceMember = false;
        try {
          const entity = entry.workspace ? liveWorkspaces.find(w => String(w.id) === String(entry.workspace.id)) : null;
          workspaceMember = Boolean(entity && Array.isArray(entity.sessionIds) && entity.sessionIds.includes(entry.id));
        } catch {}
        rows.push({
          sessionId: entry.id, title: meta.title || null, titleSource: meta.titleSource || null, originalCwd: entry.originalCwd,
          effectiveCwd: meta.effectiveCwd, workspace: entry.workspace?.title || null, workspaceMember,
          projectId: project?.id || null, projectPath: project?.path || null, projectTitle: project?.title || null,
          pathAliases: project?.pathAliases || [],
          folderMatchesTitle: Boolean(project && meta.title && path.basename(project.path) === safeFolderName(meta.title, entry.id)),
        });
      } catch (error) { rows.push({ sessionId: entry.id, error: errorMessage(error) }); }
    }
    return { ok: true, layout: this.registry.state.sessionFolderLayout || 'legacy', sessionFolderLayout: this.registry.state.sessionFolderLayout || 'legacy', sessionCount: rows.length, sessions: rows };
  }

  async reconcile(options = {}) {
    const only = Array.isArray(options.only) && options.only.length ? new Set(options.only.map(String)) : null;
    const assignments = Array.isArray(options.assignments) ? options.assignments : [];
    const pathOverrides = options.pathOverrides && typeof options.pathOverrides === 'object' ? options.pathOverrides : {};
    return this.registry._serialized(async () => {
      const all = await this._listSessions();
      const byId = new Map(all.map(e => [e.id, e]));
      const warnings = []; const results = [];
      for (const [projectId, raw] of Object.entries(pathOverrides)) {
        const project = this.registry.state.projects.find(p => p.id === projectId);
        if (!project) { warnings.push(`pathOverrides 指向未知工程 ${projectId}`); continue; }
        if (!isDirectory(raw)) throw new Error(`pathOverrides 中的目录不存在：${raw}`);
        project.path = canonicalPath(raw);
      }
      const assigned = new Map();
      for (const item of assignments) {
        if (!item || typeof item.sessionId !== 'string' || typeof item.project !== 'string') { warnings.push('忽略非法 assignment'); continue; }
        const entry = byId.get(item.sessionId);
        if (!entry) { warnings.push(`assignment 指向未知会话 ${item.sessionId}`); continue; }
        const project = this.registry.state.projects.find(p => p.id === item.project);
        if (!project) throw new Error(`assignment 指向未知工程 ${item.project}`);
        if (assigned.has(item.sessionId) && assigned.get(item.sessionId) !== project) throw new Error(`会话 ${item.sessionId} 被分配给多个工程`);
        for (const other of this.registry.state.projects) {
          if (other === project) continue;
          if (Array.isArray(other.sessionIds) && other.sessionIds.includes(item.sessionId)) {
            other.sessionIds = other.sessionIds.filter(id => id !== item.sessionId);
            if (other.primarySessionId === item.sessionId) other.primarySessionId = other.sessionIds[0] || null;
            other.updatedAt = nowIso();
          }
        }
        project.sessionIds = [item.sessionId];
        project.primarySessionId = item.sessionId;
        assigned.set(item.sessionId, project);
      }
      const orderedIds = [...new Set([...assignments.map(a => a.sessionId), ...all.map(e => e.id)])].filter(id => byId.has(id));
      const targets = only ? orderedIds.filter(id => only.has(id)) : orderedIds;
      const linkedPaths = linkedPluginPathsForProfile(this.profileDir);
      for (const id of targets) {
        try {
        const entry = byId.get(id);
        const meta = await this._meta(entry);
        const short = shortSessionId(id);
        const rawTitle = String(meta.title || '').trim();
        const displayTitle = rawTitle || `未命名会话 · ${short}`;
        const folderBase = safeFolderName(rawTitle, id);
        const groupPath = entry.workspace?.path || null;
        if (!groupPath) { warnings.push(`会话 ${id} 没有可用的 DSH 工作区，已跳过`); continue; }
        let project = assigned.get(id) || this.registry.state.projects.find(p => Array.isArray(p.sessionIds) && p.sessionIds.includes(id)) || null;
        const currentPath = project ? canonicalPath(project.path) : null;
        const baseDir = path.join(groupPath, 'projects');
        ensureDir(baseDir);
        const linkedProtected = Boolean(currentPath && linkedPaths.some(linked => isWithin(currentPath, linked)));
        const configProtected = Boolean(project && currentPath && this.protectedProjectIds.has(String(project.id)) && isDirectory(currentPath));
        const pinned = configProtected || linkedProtected;
        const protection = linkedProtected ? 'linked-plugin' : (configProtected ? 'config' : null);
        let target = pinned ? currentPath : await this._chooseTarget(baseDir, folderBase, id, currentPath && isDirectory(currentPath) ? currentPath : null, project);
        let action = 'unchanged'; let oldPath = currentPath;
        if (!project) {
          const idCandidate = projectIdForSession(id);
          let projectId = idCandidate;
          if (this.registry.state.projects.some(p => p.id === projectId)) projectId = `${projectId}-${short}`;
          project = this.registry._makeProjectRecord({ dir: target, id: projectId, title: displayTitle, kind: 'unclassified', description: `独立会话 ${id} 的文件夹。`, tags: ['session'], origin: 'session', sessionId: id });
          this.registry.state.projects.push(project);
          this._seedFolder(target, project);
          action = 'created';
        } else {
          if (oldPath && isDirectory(oldPath) && !samePath(oldPath, target)) {
            try {
              ensureDir(path.dirname(target));
              fs.renameSync(oldPath, target);
              action = 'renamed';
            } catch (error) {
              if (!isDirectoryRenameBlocked(error)) throw error;
              // The folder is in use by another process (Windows file watcher,
              // loaded local plugin, terminal cwd...). Leave this session at
              // its current path and let the rest of the reconciliation run.
              target = oldPath;
              action = 'rename-blocked';
              warnings.push(`会话 ${id} 的目录改名被占用（${error.code || errorMessage(error)}），保留原目录 ${oldPath}；其余会话继续同步，下次校准再试`);
            }
          } else if (!isDirectory(target)) {
            this._seedFolder(target, project);
            action = 'folder-recreated';
          } else if (oldPath && !samePath(oldPath, target)) {
            action = 'path-adopted';
          }
          project.path = canonicalPath(target);
          project.title = displayTitle;
          if (!Array.isArray(project.sessionIds)) project.sessionIds = [];
          if (project.sessionIds.length !== 1 || project.sessionIds[0] !== id) {
            for (const other of this.registry.state.projects) {
              if (other === project) continue;
              if (other.sessionIds?.includes(id)) { other.sessionIds = other.sessionIds.filter(x => x !== id); if (other.primarySessionId === id) other.primarySessionId = other.sessionIds[0] || null; }
            }
            project.sessionIds = [id];
          }
          project.primarySessionId = id;
          project.updatedAt = nowIso();
          if (action === 'folder-recreated') this._seedFolder(target, project);
          else this._touchMarker(target, project);
          if (pinned) action = 'pinned';
        }

        // Keep former absolute paths valid after a title-driven rename.
        // Only one-session folders participate; manually registered or pinned
        // projects never gain compatibility links.
        const aliasable = Boolean(project && Array.isArray(project.sessionIds) && project.sessionIds.length === 1
          && Array.isArray(project.tags) && project.tags.includes('session') && !pinned);
        const aliasActions = [];
        if (aliasable && oldPath) {
          const aliases = Array.isArray(project.pathAliases) ? [...project.pathAliases] : [];
          if (action === 'renamed' && !aliases.some(p => samePath(p, oldPath))) aliases.push(path.resolve(oldPath));
          // Adopt an already-created compatibility junction for the original
          // placeholder path (used when this code is installed after a rename
          // has already happened).  Never adopt an unrelated real directory.
          const placeholderAlias = path.join(baseDir, `未命名会话-${short}`);
          if (!samePath(placeholderAlias, target) && !aliases.some(p => samePath(p, placeholderAlias))) {
            try {
              const aliasStat = fs.lstatSync(placeholderAlias);
              if (aliasStat.isSymbolicLink() && samePath(canonicalPath(placeholderAlias), target)) aliases.push(path.resolve(placeholderAlias));
            } catch {}
          }
          if (aliases.length) project.pathAliases = aliases;
          for (const alias of aliases) {
            try {
              const aliasAction = ensureDirectoryAlias(alias, target);
              aliasActions.push({ path: alias, target, action: aliasAction });
            } catch (error) {
              aliasActions.push({ path: alias, target, action: 'failed', error: errorMessage(error) });
              warnings.push(`会话兼容路径 ${alias} 未能指向 ${target}：${errorMessage(error)}`);
            }
          }
        }
        let cwdAction = 'unchanged';
        try { cwdAction = await this._setCwd(entry, meta, target, action === 'renamed'); }
        catch (error) { warnings.push(`会话 ${id} 的工作目录更新失败：${errorMessage(error)}`); cwdAction = 'failed'; }
        project.effectiveCwd = target;
        project.lastSessionTitle = rawTitle || null;
        project.sessionFolderUpdatedAt = nowIso();
        results.push({ sessionId: id, projectId: project.id, title: displayTitle, oldPath, path: target, action, cwdAction, aliasActions, workspace: entry.workspace.title, ...(protection ? { protection } : {}) });
        } catch (error) {
          warnings.push(`会话 ${id} 的目录同步失败，已跳过并继续处理其他会话：${errorMessage(error)}`);
          results.push({ sessionId: id, action: 'failed', error: errorMessage(error) });
        }
      }
      // A refresh can momentarily discover a just-copied/moved folder before
      // its existing project's path is updated. Such an alias has no session
      // and shares the canonical project's path; drop the alias record.
      const removedDuplicateProjects = [];
      for (let i = this.registry.state.projects.length - 1; i >= 0; i--) {
        const candidate = this.registry.state.projects[i];
        if (candidate.sessionIds?.length) continue;
        if (this.registry.state.projects.some(other => other !== candidate && samePath(other.path, candidate.path))) {
          removedDuplicateProjects.push(candidate.id);
          this.registry.state.projects.splice(i, 1);
        }
      }
      this.registry._updateWorkspaceInfo();
      // Creating a DSH workspace later does not backfill sessions that ran in
      // its directory before (DSH only bootstraps membership once).  Re-attach
      // them by their immutable header cwd so they leave the Ungrouped bucket.
      let workspaceMembership = { attached: [], warnings: [] };
      if (!only) {
        try { workspaceMembership = await this._repairWorkspaceMembership(all); }
        catch (error) { workspaceMembership = { attached: [], warnings: [`工作区成员关系校准失败：${errorMessage(error)}`] }; }
        warnings.push(...workspaceMembership.warnings);
      }
      if (!only) this.registry.state.sessionFolderLayout = 'v2';
      await this.registry._persist('reconcile-sessions');
      return { ok: true, sessionFolderLayout: this.registry.state.sessionFolderLayout, processed: results.length, results, warnings, ...(removedDuplicateProjects.length ? { removedDuplicateProjects } : {}), workspaceMembership };
    });
  }

  /**
   * DSH attaches a session to a workspace when the session is created (and
   * once, during the registry's first-ever bootstrap).  A workspace added
   * later never adopts sessions that already ran in its directory; those rows
   * stay in DSH's "未分组" bucket even though `header.cwd` is that workspace's
   * path.  Re-attach exactly those sessions via the public Workspace API.
   * `attachSession` validates the immutable header cwd, so unrelated sessions
   * are never moved.
   */
  async _repairWorkspaceMembership(entries) {
    const attached = []; const warnings = [];
    const workspaces = this.workspaceRegistry?.list?.() || [];
    for (const entry of entries) {
      const id = entry.id;
      const cwd = canonicalPath(entry.header?.cwd || '');
      if (!cwd) continue;
      const ws = workspaces.find(candidate => {
        try { return samePath(canonicalPath(candidate.path), cwd); } catch { return false; }
      });
      if (!ws) continue;
      let member = false;
      try { member = Array.isArray(ws.sessionIds) && ws.sessionIds.includes(id); } catch {}
      if (member) continue;
      if (typeof ws.attachSession !== 'function') continue;
      try {
        await ws.attachSession(id);
        let nowMember = false;
        try { nowMember = Array.isArray(ws.sessionIds) && ws.sessionIds.includes(id); } catch {}
        if (nowMember) attached.push({ sessionId: id, workspaceId: String(ws.id ?? ''), workspace: ws.title || null });
        else warnings.push(`会话 ${id} 已尝试重新关联工作区「${ws.title || ''}」，但 DSH 仍未把它计入该工作区`);
      } catch (error) {
        warnings.push(`会话 ${id} 未能重新关联工作区「${ws.title || ''}」：${errorMessage(error)}`);
      }
    }
    return { attached, warnings };
  }

  async reconcileQuiet(options = {}) {
    try { return await this.reconcile(options); }
    catch (error) { this.logger.warn?.(`engineering-manager: 会话目录同步失败：${errorMessage(error)}`); return { ok: false, error: errorMessage(error) }; }
  }
}
