import path from 'node:path';
import { EngineeringRegistry } from './lib/registry.js';
import { createGitService } from './lib/git.js';
import { GhClient } from './lib/gh.js';
import { GitHubResourceManager } from './lib/resources.js';
import { createEngineeringTools } from './lib/tools.js';
import { errorMessage } from './lib/util.js';

export const name = 'dsh-engineering-manager';
export const inject = ['tools', 'agents', 'workingDirectory', 'workspaceRegistry'];

export function apply(ctx, config = {}) {
  const root = path.resolve(config.root || 'G:\\Agent Workspace-G-2026\\Deepseek Harness');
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

  const ready = registry.init();
  ready.catch((error) => { logger.error?.(`engineering-manager: 初始化失败：${errorMessage(error)}`); });

  registry.setAfterPersist(async ({ reason }) => {
    if (config.autoCommitRegistry === false) return;
    const status = await git.gitStatus(registryDir);
    if (!status.initialized || !status.head) return;
    await git.addAndCommitPaths(registryDir, ['registry.json', 'PROJECTS.md', 'index.html', 'README.md', '.gitignore'], `registry: ${reason}`);
  });

  const tools = createEngineeringTools({ registry, git, resources, gh });
  ctx.effect(() => {
    const disposers = tools.map(tool => ctx.tools.register(tool));
    return () => { for (const dispose of disposers) { try { dispose?.(); } catch {} } };
  }, 'engineering-manager: tools');

  ctx.on('agent/created', async ({ agent, source, signal }) => {
    try {
      await ready;
      const result = await registry.provisionSession(agent, { source, workingDirectory: ctx.workingDirectory, signal });
      if (result.status === 'created') logger.info?.(`engineering-manager: 新会话已建立独立工程目录 ${result.path}`);
    } catch (error) {
      logger.warn?.(`engineering-manager: 新会话工程建档跳过：${errorMessage(error)}`);
    }
  });

  logger.info?.(`engineering-manager: 已加载；登记库 ${registryDir}`);
  return { registry, git, gh, resources };
}
