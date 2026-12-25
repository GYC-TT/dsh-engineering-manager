import os from 'node:os';
import path from 'node:path';
import { EngineeringRegistry } from './lib/registry.js';
import { createGitService } from './lib/git.js';
import { GhClient } from './lib/gh.js';
import { GitHubResourceManager } from './lib/resources.js';
import { createEngineeringTools } from './lib/tools.js';
import { SessionFolderManager } from './lib/session-manager.js';
import { ProjectTitleCurator } from './lib/title-curator.js';
import { DASHBOARD_RPC_CHANNEL, handleDashboardRpc } from './lib/dashboard.js';
import { errorMessage } from './lib/util.js';

export const name = 'dsh-engineering-manager';
export const inject = ['tools', 'agents', 'workingDirectory', 'workspaceRegistry', 'sessionPersistence'];

function defaultRoot() {
  if (process.env.DSH_ENGINEERING_MANAGER_ROOT) return path.resolve(process.env.DSH_ENGINEERING_MANAGER_ROOT);
  if (process.env.DSH_HOME) return path.dirname(path.resolve(process.env.DSH_HOME));
  return path.join(os.homedir(), 'DeepSeek Harness');
}

function defaultProfileDir() {
  if (process.env.DSH_PROFILE_DIR) return path.resolve(process.env.DSH_PROFILE_DIR);
  if (process.env.DSH_HOME && process.env.DSH_PROFILE) return path.join(process.env.DSH_HOME, 'profiles', process.env.DSH_PROFILE);
  return null;
}

export function apply(ctx, config = {}) {
  const root = path.resolve(config.root || defaultRoot());
  const workspacesDir = path.resolve(config.workspacesDir || path.join(root, 'workspaces'));
  const registryDir = path.resolve(config.registryDir || path.join(root, 'engineering-registry'));
  const logger = ctx.logger || console;
  const git = createGitService({ gitPath: config.gitPath, maxFileBytes: config.maxCommitFileBytes, maxCommitBytes: config.maxCommitTotalBytes });
  const gh = new GhClient({ ghPath: config.ghPath });
  const registry = new EngineeringRegistry({
    root, workspacesDir, registryDir, git, logger,
    workspaceSource: () => ctx.workspaceRegistry.list(),
    autoProvision: config.autoProvision !== false,
  });
  const resources = new GitHubResourceManager({
    registry, gh,
    options: { maxDownloadBytes: config.maxDownloadBytes, maxArchiveBytes: config.maxArchiveBytes, maxExtractedBytes: config.maxExtractedBytes, maxArchiveFiles: config.maxArchiveFiles },
  });
  const getService = (name) => {
    try { return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]; }
    catch { return undefined; }
  };
  const sessions = new SessionFolderManager({
    registry, agents: ctx.agents, workingDirectory: ctx.workingDirectory,
    getSessionTitle: () => getService('sessionTitle'),
    sessionPersistence: typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : ctx.sessionPersistence,
    workspaceRegistry: ctx.workspaceRegistry, logger,
    protectedProjectIds: config.protectedProjectIds,
    // Read the live profile's link:/file: dependencies so a local plugin
    // folder is protected from title-driven renames without a hand list.
    // The host does not export DSH_PROFILE_DIR to itself (that is a shell-only
    // variable); profileContext.dir is the live Host's own profile directory.
    profileDir: config.profileDir
      || (typeof ctx.get === 'function' ? ctx.get('profileContext')?.dir : ctx.profileContext?.dir)
      || defaultProfileDir(),
  });
  const titleCurator = new ProjectTitleCurator({
    registry, agents: ctx.agents, logger,
    getSessions: () => getService('sessions'),
    getSessionTitle: () => getService('sessionTitle'),
    getLlm: () => getService('llm'),
    enabled: config.autoName !== false,
    delayMs: config.nameDelayMs ?? 2500,
    timeoutMs: config.nameTimeoutMs ?? 90000,
    maxTokens: config.nameMaxTokens ?? 8192,
    provider: config.nameProvider || null,
    model: config.nameModel || null,
    reasoningEffort: config.nameReasoningEffort || null,
    maxTitleCodePoints: config.nameMaxChars ?? 28,
    afterRename: async (sessionId) => { await sessions.reconcile({ only: [sessionId], reason: 'title-curation' }); },
  });

  const ready = registry.init();
  ready.catch((error) => { logger.error?.(`engineering-manager: 初始化失败：${errorMessage(error)}`); });
  ready.then(async () => {
    if (registry.state.sessionFolderLayout !== 'v2') return;
    try { await sessions.reconcile({ reason: 'startup' }); }
    catch (error) { logger.warn?.(`engineering-manager: 启动时会话目录校准失败：${errorMessage(error)}`); }
  }).catch(() => {});

  registry.setAfterPersist(async ({ reason }) => {
    if (config.autoCommitRegistry === false) return;
    const status = await git.gitStatus(registryDir);
    if (!status.initialized || !status.head) return;
    await git.addAndCommitPaths(registryDir, ['registry.json', 'PROJECTS.md', 'index.html', 'README.md', '.gitignore'], `registry: ${reason}`);
  });

  const tools = createEngineeringTools({ registry, git, resources, gh, sessions, titleCurator, getForge: () => getService('forge') });
  ctx.effect(() => {
    const disposers = tools.map(tool => ctx.tools.register(tool));
    return () => { for (const dispose of disposers) { try { dispose?.(); } catch {} } };
  }, 'engineering-manager: tools');

  // The left-sidebar dashboard is a Client plugin in ./client.js. Its data is
  // served over the authenticated DSH connection instead of a public HTTP
  // route, so no registry data leaves the current user's Harness session.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection', 'webServer'], (scope) => {
      try {
        scope.connection.rpc.handle(DASHBOARD_RPC_CHANNEL, async (endpoint) => {
          await ready;
          return handleDashboardRpc(registry, endpoint);
        });
      } catch (error) {
        logger.warn?.(`engineering-manager: 管理台 RPC 注册失败：${errorMessage(error)}`);
      }
    });
  }

  ctx.on('agent/created', async ({ agent, source, signal }) => {
    try {
      await ready;
      const result = await registry.provisionSession(agent, { source, workingDirectory: ctx.workingDirectory, signal });
      if (result.status === 'created') logger.info?.(`engineering-manager: 新会话已建立独立工程目录 ${result.path}`);
    } catch (error) {
      logger.warn?.(`engineering-manager: 新会话工程建档跳过：${errorMessage(error)}`);
    }
  });

  // Mirror DSH-generated session titles to project folders. The DSH session
  // title in the UI is the source of truth; we never invent a content title.
  const pendingTitleSessions = new Set();
  const retryTitleSessions = new Set();
  let titleTimer = null;
  const titleTimerMaybeUnref = (t) => { if (t && typeof t.unref === 'function') t.unref(); return t; };
  const flushPendingTitles = () => {
    if (registry.state.sessionFolderLayout !== 'v2') return;
    const readyIds = [];
    for (const id of [...pendingTitleSessions]) {
      const live = ctx.agents.get?.(id);
      if (!live || live.status === 'idle') { pendingTitleSessions.delete(id); readyIds.push(id); }
    }
    if (readyIds.length) {
      sessions.reconcile({ only: readyIds, reason: 'title' }).then((result) => {
        // A folder locked by another process (Windows busy rename) is retried
        // when its own agent next becomes idle; a healthy reconcile clears it.
        for (const item of result?.results || []) {
          const id = String(item.sessionId || '');
          if (!id) continue;
          if (item.action === 'rename-blocked' || item.action === 'failed') retryTitleSessions.add(id);
          else retryTitleSessions.delete(id);
        }
      }).catch((error) => {
        logger.warn?.(`engineering-manager: 标题驱动重命名失败：${errorMessage(error)}`);
      });
    }
    if (pendingTitleSessions.size) scheduleTitleFlush();
  };
  function scheduleTitleFlush() {
    if (titleTimer || registry.state.sessionFolderLayout !== 'v2') return;
    titleTimer = titleTimerMaybeUnref(setTimeout(() => { titleTimer = null; flushPendingTitles(); }, 1500));
  }
  ctx.on('session/event', (session, event) => {
    try { titleCurator.noteSessionEvent(session, event); }
    catch (error) { logger.warn?.(`engineering-manager: 工程命名润色安排失败：${errorMessage(error)}`); }
    if (registry.state.sessionFolderLayout !== 'v2') return;
    if (event?.type === 'session/title' && session?.id) {
      pendingTitleSessions.add(String(session.id));
      scheduleTitleFlush();
    }
  });
  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return;
    const id = String(agent.id);
    if (pendingTitleSessions.has(id)) scheduleTitleFlush();
    else if (retryTitleSessions.has(id)) { pendingTitleSessions.add(id); scheduleTitleFlush(); }
  });
  ctx.effect(() => () => {
    pendingTitleSessions.clear();
    retryTitleSessions.clear();
    if (titleTimer) { clearTimeout(titleTimer); titleTimer = null; }
    titleCurator.dispose();
  }, 'engineering-manager: title folder timers');

  logger.info?.(`engineering-manager: 已加载；登记库 ${registryDir}`);
  return { registry, git, gh, resources, sessions, titleCurator };
}
