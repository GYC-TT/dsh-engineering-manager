import path from 'node:path';
import { assessGit } from './assessment.js';
import { asciiSlug, errorMessage } from './util.js';
import { mirrorHeadViaApi, parseGithubRemote } from './github-api.js';
import { isUnnamedTitle } from './title-curator.js';

const output = {
  schema: { type: 'object', additionalProperties: true },
  render(_args, value) { return [{ type: 'text', text: JSON.stringify(value, null, 2) }]; },
};

function asObject(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
function requireString(args, key, nonEmpty = true) {
  const value = args[key];
  if (value === undefined || value === null) throw new Error(`缺少参数 ${key}`);
  if (typeof value !== 'string') throw new Error(`参数 ${key} 必须是字符串`);
  if (nonEmpty && value.trim() === '') throw new Error(`参数 ${key} 不能为空`);
  return value;
}
function optionalString(args, key) { const v = args[key]; if (v === undefined || v === null) return undefined; if (typeof v !== 'string') throw new Error(`参数 ${key} 必须是字符串`); return v; }
function optionalBool(args, key) { const v = args[key]; if (v === undefined) return undefined; if (typeof v !== 'boolean') throw new Error(`参数 ${key} 必须是布尔值`); return v; }
function optionalInt(args, key) { const v = args[key]; if (v === undefined) return undefined; if (!Number.isInteger(v) || v < 0) throw new Error(`参数 ${key} 必须是非负整数`); return v; }
function optionalTags(args) { const v = args.tags; if (v === undefined) return undefined; if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) throw new Error('tags 必须是字符串数组'); return v; }
function optionalOutcomes(args) { const v = args.outcomes; if (v === undefined) return undefined; if (!Array.isArray(v)) throw new Error('outcomes 必须是数组'); return v; }
function optionalStringArray(args, key) { const v = args[key]; if (v === undefined) return []; if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !x.trim())) throw new Error(`${key} 必须是非空字符串数组`); return v; }

const projectAction = ['list', 'search', 'get', 'current', 'register', 'update', 'link_current', 'sync', 'push_registry', 'sessions', 'reconcile_sessions', 'curate_title'];
const projectSchema = {
  type: 'object', additionalProperties: false, required: ['action'],
  properties: {
    action: { type: 'string', enum: projectAction, description: 'list=分页浏览；search=关键词搜索；get=查看详情；current=当前会话关联工程；register=登记现有目录；update=改标题/说明/标签；link_current=把当前会话关联到工程；sync=重新扫描工作区、刷新 Git 快照并重写看板；push_registry=把登记库自身的未同步提交推送到其 GitHub origin；sessions=查看每个会话的标题、独立文件夹、有效工作目录与 workspaceMember；reconcile_sessions=按 DSH 内容标题创建/重命名会话文件夹、修复会话工作目录，并（全量时）把未分组会话按原 cwd 重新挂回工作区；单个会话失败/被占用不会打断其余会话；curate_title=按信达雅从实际内容润色会话/工程名（支持 project、all、dryRun、force、title），默认尊重手动命名与已润色记录。' },
    project: { type: 'string', description: '工程 ID、标题、绝对路径或会话 ID；get/update/link_current 省略时使用当前会话关联工程；register 不使用该参数；其余按动作要求。' },
    query: { type: 'string', description: 'search 的搜索词，匹配名称、ID、路径、标签、会话与远程地址。' },
    workspace: { type: 'string', description: '按 DSH 工作区名称筛选。' },
    git: { type: 'string', enum: ['all', 'initialized', 'none', 'remote'], description: 'list/search 的 Git 状态筛选。' },
    limit: { type: 'integer', minimum: 1, maximum: 100, description: '每页数量，默认 50。' },
    offset: { type: 'integer', minimum: 0, description: '分页偏移，默认 0。' },
    path: { type: 'string', description: 'register 的现有目录，必须在工作区存储根（workspaces）内。' },
    title: { type: 'string', description: 'register/update 的显示标题。curate_title 单工程模式可选：直接指定并应用最终会话标题，跳过模型生成。' },
    kind: { type: 'string', description: 'register/update 的工程类型，例如 software、game、plugin、documents、research、data。' },
    description: { type: 'string', description: 'register/update 的工程说明。' },
    detail: { type: 'string', description: 'register/update 的工程核心内容与成果简述，显示在工程详情页。' },
    outcomes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['label'], properties: { label: { type: 'string' }, path: { type: 'string' }, url: { type: 'string' } } }, description: 'register/update 的核心成果链接，每项包含 label，以及工程内相对路径 path 或 http(s) URL 二者之一，最多 8 项。' },
    tags: { type: 'array', items: { type: 'string' }, description: 'register/update 的标签列表。' },
    only: { type: 'array', items: { type: 'string' }, description: 'reconcile_sessions 可选：只处理这些会话 ID。' },
    assignments: { type: 'array', items: { type: 'object' }, description: 'reconcile_sessions 可选的一次性迁移映射（对象数组，每项含 sessionId 和已有 project ID）。普通使用不要传。' },
    pathOverrides: { type: 'object', additionalProperties: { type: 'string' }, description: 'reconcile_sessions 可选的一次性迁移映射（project ID 到已存在的新路径）。普通使用不要传。' },
    all: { type: 'boolean', description: 'curate_title 可选：润色所有已命名工程的标题；与 project 二选一。' },
    force: { type: 'boolean', description: 'curate_title 可选：即使已记录过自动润色或用户手动命名，也重新生成并应用标题，默认 false。' },
    dryRun: { type: 'boolean', description: 'curate_title 可选：只返回拟定的新标题，不改会话、文件夹或登记库，默认 false。' },
  },
};

const gitAction = ['assess', 'status', 'init', 'commit', 'github_publish', 'push', 'review_status', 'open_pull_request'];
const gitSchema = {
  type: 'object', additionalProperties: false, required: ['action'],
  properties: {
    action: { type: 'string', enum: gitAction, description: 'assess=Git/GitHub 专业评判并记录；status=读取当前状态；init=安全初始化本地仓库；commit=检查并提交；github_publish=创建私有/显式公开的新 GitHub 仓库并推送；push=推送已有 origin；review_status=读取 DSH 代码评审使用的 GitHub Forge 就绪状态与当前 GitHub 评审列表（不修改 PR）；open_pull_request=把当前功能分支安全推送到 GitHub 并创建真实 Pull Request，让 DSH 代码评审页可读取与评审。' },
    project: { type: 'string', description: '工程 ID、标题、绝对路径或会话 ID；省略时使用当前会话关联工程。' },
    message: { type: 'string', description: 'init/commit 的提交说明；init 时未提供则不自动提交。' },
    deliverable: { type: 'string', enum: ['auto', 'software', 'game', 'plugin', 'automation', 'documents', 'research', 'design', 'data', 'temporary', 'other'], description: 'assess 的交付物类型；auto 或省略时按文件推断。' },
    horizon: { type: 'string', enum: ['long', 'short', 'one_off'], description: 'assess 的预计迭代周期：长期、短期或一次性。' },
    collaboration: { type: 'boolean', description: 'assess：是否需要多人协作或交接。' },
    versionHistory: { type: 'boolean', description: 'assess：是否需要版本历史/回滚。' },
    externalDelivery: { type: 'boolean', description: 'assess：是否需要对外交付、发布或审查。' },
    publicOpenSource: { type: 'boolean', description: 'assess：是否计划开源；公开推送仍需显式 visibility/confirmPublic 调用参数与负责人授权，不会自动发生。' },
    isScratch: { type: 'boolean', description: 'assess：是否明确是临时草稿/一次性工作。' },
    plan: { type: 'string', description: 'assess：后续推进计划或背景，用于判断周期与治理需求（最多约 1000 字）。' },
    writeGitignore: { type: 'boolean', description: 'init：.gitignore 不存在时写入安全默认规则，默认 true。' },
    extraIgnore: { type: 'array', items: { type: 'string' }, description: 'init：额外的 .gitignore 忽略模式（仅在 .gitignore 不存在时写入）；例如在父工程中忽略已单独管理的嵌套工程目录。' },
    allowNested: { type: 'boolean', description: 'init：父目录已有 .git 时是否仍允许创建嵌套仓库，默认 false。' },
    confirm: { type: 'boolean', description: 'github_publish 必须由调用方显式传 true 才会创建远程仓库，默认拒绝。这是工具调用参数保护，不是独立的用户确认弹窗。' },
    name: { type: 'string', description: 'github_publish 的仓库名，默认由工程 ID 生成 ASCII 名称。' },
    owner: { type: 'string', description: 'github_publish 的 GitHub 账号或组织；默认使用 gh 当前登录账号。' },
    visibility: { type: 'string', enum: ['private', 'public', 'internal'], description: 'github_publish 的可见性，默认 private。public 需要调用方同时显式传 confirmPublic=true。' },
    confirmPublic: { type: 'boolean', description: '选择 visibility=public 时必须显式传 true；这是调用参数保护，不是独立的用户确认弹窗，对外公开前仍应取得负责人的流程授权。' },
    description: { type: 'string', description: 'github_publish 的远程仓库描述。' },
    title: { type: 'string', description: 'open_pull_request：Pull Request 标题。' },
    body: { type: 'string', description: 'open_pull_request：Pull Request 正文/评审说明。' },
    base: { type: 'string', description: 'open_pull_request：目标分支名，默认远程默认分支（通常 main）。当前分支不能与 base 相同。' },
    draft: { type: 'boolean', description: 'open_pull_request：是否创建草稿 PR，默认 false。' },
  },
};

const resourceAction = ['assess', 'fetch', 'apply', 'records'];
const resourceSchema = {
  type: 'object', additionalProperties: false, required: ['action'],
  properties: {
    action: { type: 'string', enum: resourceAction, description: 'assess=判断是否需要连接 GitHub 下载；fetch=按仓库白名单安全下载到隔离区；apply=把隔离区中已校验的文件复制进工程；records=查看下载记录。' },
    project: { type: 'string', description: '工程 ID、标题、绝对路径或会话 ID；省略时使用当前会话关联工程。' },
    need: { type: 'string', description: '要判断的需求或任务背景，例如“实现 OCR，需要 Tesseract 模型，是否需要从 GitHub 下载？”' },
    offline: { type: 'boolean', description: '存在离线/禁止联网约束时设为 true。' },
    localAlternative: { type: 'boolean', description: '已有本地副本或可用替代方案时设为 true。' },
    explicitResource: { type: 'boolean', description: '调用方已明确决定获取某个具体 GitHub 资源时可设为 true；仅提问时不要设置。' },
    repo: { type: 'string', description: 'GitHub 仓库 owner/name，只接受这一种形式（不接受任意 URL）。assess 时可作为待核实候选；fetch 时必填。' },
    kind: { type: 'string', enum: ['raw', 'archive', 'release'], description: 'fetch：raw=单文件，archive=固定 commit 的 tar.gz 源码归档，release=指定 Release 资产。' },
    ref: { type: 'string', description: '分支、tag 或 commit SHA；fetch 会解析为具体 commit SHA 后记录。' },
    path: { type: 'string', description: 'raw 的仓库内相对文件路径。' },
    tag: { type: 'string', description: 'release 的 tag，省略或 latest 取最新 Release。' },
    asset: { type: 'string', description: 'release 的精确资产文件名。' },
    assessmentId: { type: 'string', description: 'fetch 必填：先调用 assess 得到 shouldConnectGithub=true 的评审记录 ID。缺失、属于其他工程或结论为 blocked/uncertain/not_needed 等非正向结论时，fetch 会拒绝下载并给出下一步。' },
    downloadId: { type: 'string', description: 'apply 的隔离下载 ID。' },
    source: { type: 'string', description: 'apply：下载清单中要复制的相对路径（在 fetch 返回的 filesPreview 或 manifest.json 中）；单文件下载可省略。' },
    target: { type: 'string', description: 'apply：工程内目标相对路径，必须留在工程目录内。' },
    overwrite: { type: 'boolean', description: 'apply：目标已存在时是否允许覆盖，默认 false（拒绝）。' },
  },
};

export function createEngineeringTools({ registry, git, resources, gh, getForge, sessions, titleCurator }) {
  const ready = registry.ready;

  /**
   * Push with normal git HTTPS first. Only if that transport fails, try the
   * GitHub Git Data API through the already-authenticated gh CLI. The API path
   * refuses diverged histories and never force-updates a branch; for a brand
   * new empty repo it bootstraps with Contents API and clearly reports the
   * no-content-change root adoption in its result.
   */
  async function pushWithFallback(projectPath) {
    let directError = null;
    try {
      const direct = await git.pushGit(projectPath);
      return { ...direct, transport: 'git', pushed: true };
    } catch (error) { directError = error; }
    const status = await git.gitStatus(projectPath);
    if (!status.remoteUrl || !parseGithubRemote(status.remoteUrl)) {
      throw new Error(`git push 失败：${errorMessage(directError)}`);
    }
    try {
      const mirrored = await mirrorHeadViaApi({ git, gh, projectPath, remoteUrl: status.remoteUrl });
      const finalStatus = await git.gitStatus(projectPath);
      return { ...mirrored, pushed: mirrored.pushed === true, status: finalStatus, transport: 'github-api', directPushError: errorMessage(directError) };
    } catch (apiError) {
      throw new Error(`git push 失败：${errorMessage(directError)}；GitHub API 传输回退也失败：${errorMessage(apiError)}`);
    }
  }

  const projectsTool = {
    name: 'engineering_projects',
    description: '查询、定位和维护 DSH 工程登记库。登记库位于工程存储根之外的独立目录，含 registry.json、PROJECTS.md、离线 index.html 看板。list/search/get/current 只读；register/update/link_current 修改登记；sync 重新扫描 workspaces 并刷新 Git 快照；sessions 查看 workspaceMember（false 表示该会话在 DSH 的「未分组」中）；reconcile_sessions 全量校准会顺带把未分组会话按 header.cwd 重新 attach 回所属工作区。push_registry 把登记库本地的自动提交同步到 GitHub（登记库清单不自动推送）。curate_title 调用模型按「信、达、雅」从实际核心内容润色会话/工程名，再用 DSH 的 sessionTitle 写回并同步目录；支持 project、all:true、dryRun、force。自动范围仅限新顶层会话独立建档、会话空闲后的标题同步、首次完整回合后的命名润色（不覆盖用户手动名，不重复润色，失败保留原标题），以及登记库本地自动提交；Git 评判需显式 assess，Git 操作与 GitHub 推送需显式调用。工程目录始终位于 workspaces 下。',
    parameters: projectSchema, output, timeoutMs: 600000,
    isConcurrencySafe(args) { return ['list', 'search', 'get', 'current', 'sessions'].includes(asObject(args).action); },
    async execute(rawArgs, exec) {
      await ready;
      const a = asObject(rawArgs); const action = a.action;
      if (!projectAction.includes(action)) throw new Error(`未知 action：${action}`);
      if (action === 'list' || action === 'search') {
        const query = action === 'search' ? requireString(a, 'query') : undefined;
        const filter = { workspace: optionalString(a, 'workspace'), git: optionalString(a, 'git') || 'all', limit: optionalInt(a, 'limit') ?? 50, offset: optionalInt(a, 'offset') ?? 0 };
        const r = action === 'search' ? registry.searchProjects(query, filter) : registry.listProjects(filter);
        return { ok: true, action, query: query || null, ...r, workspaceCount: registry.state.workspaces.length, registryDir: registry.registryDir, registryFile: registry.stateFile, boardFile: path.join(registry.registryDir, 'index.html'), projectsFile: path.join(registry.registryDir, 'PROJECTS.md'), hint: '用 get 查看完整路径、Git 状态、评审与建议；用 engineering_git assess 获取 Git/GitHub 专业评判。' };
      }
      if (action === 'get') {
        const project = registry.resolveProjectRef(a.project, exec.agent);
        return { ok: true, action, project: registry.details(project) };
      }
      if (action === 'current') {
        const sessionId = exec.agent?.id ? String(exec.agent.id) : null;
        const linked = sessionId ? registry.searchProjects(sessionId, { limit: 2 }).projects.find(p => p.sessionIds.includes(sessionId)) : null;
        if (!linked) return { ok: true, action, linked: false, sessionId, message: '当前会话尚未关联登记工程。新顶层会话会在启动时自动建档；历史会话可用 link_current 关联已有工程。' };
        const project = registry.resolveProjectRef(linked.id);
        return { ok: true, action, linked: true, sessionId, project: registry.details(project) };
      }
      if (action === 'register') {
        const p = requireString(a, 'path');
        const result = await registry.registerExisting({ path: p, title: optionalString(a, 'title'), kind: optionalString(a, 'kind'), description: optionalString(a, 'description'), detail: optionalString(a, 'detail'), outcomes: optionalOutcomes(a), tags: optionalTags(a) });
        return { ok: true, action, ...result, project: registry.details(result.project) };
      }
      if (action === 'update') {
        if (a.project === undefined) throw new Error('update 需要 project');
        const patch = {};
        for (const key of ['title', 'description', 'detail', 'kind']) { const v = optionalString(a, key); if (v !== undefined) patch[key] = v; }
        const outcomes = optionalOutcomes(a); if (outcomes !== undefined) patch.outcomes = outcomes;
        const tags = optionalTags(a); if (tags !== undefined) patch.tags = tags;
        if (!Object.keys(patch).length) throw new Error('update 没有可修改字段（title/description/detail/outcomes/kind/tags）');
        return { ok: true, action, ...(await registry.updateProject(a.project, patch, exec.agent)) };
      }
      if (action === 'link_current') {
        requireString(a, 'project');
        const sessionId = exec.agent?.id ? String(exec.agent.id) : null;
        if (!sessionId) throw new Error('当前工具调用没有可用的会话身份，无法 link_current');
        return { ok: true, action, ...(await registry.linkCurrent(a.project, sessionId)) };
      }
      if (action === 'sync') return { ok: true, action, ...(await registry.sync('tool')) };
      if (action === 'push_registry') {
        const result = await pushWithFallback(registry.registryDir);
        return { ok: true, action, registryDir: registry.registryDir, ...result };
      }
      if (action === 'sessions') {
        if (!sessions) throw new Error('会话目录服务不可用');
        return { ok: true, action, ...(await sessions.status()) };
      }
      if (action === 'reconcile_sessions') {
        if (!sessions) throw new Error('会话目录服务不可用');
        const options = {};
        if (a.only !== undefined) { if (!Array.isArray(a.only) || a.only.some(x => typeof x !== 'string')) throw new Error('only 必须是字符串数组'); options.only = a.only; }
        if (a.assignments !== undefined) {
          if (!Array.isArray(a.assignments) || a.assignments.some(x => !x || typeof x.sessionId !== 'string' || typeof x.project !== 'string')) throw new Error('assignments 必须是 {sessionId, project} 对象数组');
          options.assignments = a.assignments;
        }
        if (a.pathOverrides !== undefined) {
          if (!a.pathOverrides || typeof a.pathOverrides !== 'object' || Array.isArray(a.pathOverrides) || Object.values(a.pathOverrides).some(x => typeof x !== 'string')) throw new Error('pathOverrides 必须是 projectId→路径 的对象');
          options.pathOverrides = a.pathOverrides;
        }
        return { ok: true, action, ...(await sessions.reconcile(options)) };
      }
      if (action === 'curate_title') {
        if (!titleCurator) throw new Error('工程命名服务不可用');
        const dryRun = optionalBool(a, 'dryRun') === true;
        const force = optionalBool(a, 'force') === true;
        const requestedTitle = optionalString(a, 'title');
        if (requestedTitle !== undefined && optionalBool(a, 'all') === true) throw new Error('curate_title 的 title 只能与单个 project 一起使用');
        if (optionalBool(a, 'all') === true) {
          const results = [];
          const currentProject = exec.agent?.id
            ? registry.state.projects.find((p) => (p.sessionIds || []).includes(String(exec.agent.id)))
            : null;
          for (const p of registry.state.projects) {
            if (p.missing || isUnnamedTitle(p.title)) continue;
            // Never rename the working directory of the session that is
            // currently executing this explicit batch; it will be curated
            // automatically after its own completed turn.
            if (p === currentProject) { results.push({ projectId: p.id, status: 'current-session-deferred' }); continue; }
            const sid = p.primarySessionId || (p.sessionIds || [])[0];
            if (!sid) { results.push({ projectId: p.id, status: 'no-session-linked' }); continue; }
            try { results.push({ projectId: p.id, ...(await titleCurator.curateSession(sid, { force, dryRun, reason: 'manual-all' })) }); }
            catch (error) { results.push({ projectId: p.id, status: 'error', error: errorMessage(error) }); }
          }
          return { ok: true, action, all: true, dryRun, total: results.length, changed: results.filter((r) => r.changed).length, results };
        }
        const project = registry.resolveProjectRef(a.project, exec.agent);
        const sid = project.primarySessionId || (project.sessionIds || [])[0];
        if (!sid) throw new Error('该工程没有关联的会话，无法润色会话标题。');
        return { ok: true, action, ...(await titleCurator.curateSession(sid, { force, dryRun, reason: 'manual', requestedTitle })) };
      }
      throw new Error(`未处理的 action：${action}`);
    },
  };

  const gitTool = {
    name: 'engineering_git',
    description: '对已登记工程给出可解释的 Git/GitHub 管理评判并执行受保护的操作。先 assess：按源码/文档规模、依赖清单、测试自动化、结构复杂度、迭代周期、协作/回滚/交付治理评分（0–100），给出是否需要 Git 与 GitHub 的结论、风险与下一步，并写入登记库。系统不会自动 init、commit 或 push，须按里程碑显式调用。commit 前自动阻止疑似密钥与超大文件；init 默认拒绝嵌套仓库；github_publish 默认创建私有仓库，公开需显式 visibility=public 且 confirmPublic=true（这些是调用参数保护，并非独立用户确认弹窗）；不 force push、不删除仓库。review_status 读取 DSH 代码评审所用的 GitHub Forge 状态，open_pull_request 从功能分支创建真实 GitHub PR 以接入 DSH 代码评审。',
    parameters: gitSchema, output, timeoutMs: 600000,
    isConcurrencySafe(args) { return ['assess', 'status'].includes(asObject(args).action); },
    async execute(rawArgs, exec) {
      await ready;
      const a = asObject(rawArgs); const action = a.action;
      if (!gitAction.includes(action)) throw new Error(`未知 action：${action}`);
      if (action === 'review_status') {
        const forge = getForge?.();
        if (!forge) throw new Error('DSH forge 服务不可用，代码评审尚未挂载。');
        const providers = forge.viewerSources().map(s => ({ forge: s.forge, hosts: [...s.hosts], filters: [...s.filters], maxItems: s.maxItems }));
        const signal = AbortSignal.timeout(30000);
        let readiness;
        try { readiness = await forge.readiness({ forge: 'github', host: 'github.com' }, signal); }
        catch (error) { readiness = { state: 'unavailable', message: errorMessage(error), signIn: null }; }
        const lists = {};
        if (readiness.state === 'ready') {
          for (const filter of ['review-requested', 'authored', 'involved']) {
            try {
              const result = await forge.listForViewer('github', { host: 'github.com', filter, repository: null, limit: 10, state: 'open', order: 'updated', author: null }, AbortSignal.timeout(60000));
              lists[filter] = result;
            } catch (error) { lists[filter] = { code: 'error', message: errorMessage(error) }; }
          }
        }
        return { ok: true, action, forgeAvailable: true, providers, readiness, openChangeRequests: lists, hint: '若 readiness 非 ready，按其 signIn.command 或 message 修复 gh 认证/安装；若 ready 但列表为空，表示 GitHub 已连通但没有符合条件的 open PR。' };
      }
      const project = registry.resolveProjectRef(a.project, exec.agent);
      if (action === 'assess') {
        const assessment = assessGit(project, { deliverable: optionalString(a, 'deliverable') || 'auto', horizon: optionalString(a, 'horizon'), collaboration: optionalBool(a, 'collaboration'), versionHistory: optionalBool(a, 'versionHistory'), externalDelivery: optionalBool(a, 'externalDelivery'), publicOpenSource: optionalBool(a, 'publicOpenSource'), isScratch: optionalBool(a, 'isScratch'), plan: optionalString(a, 'plan') });
        const saved = await registry.recordGitAssessment(project, assessment);
        return { ok: true, action, projectId: project.id, projectPath: project.path, assessment: saved, savedTo: registry.stateFile, hint: '这是初评。若建议 Git，可用 init；引用/合规问题仍应由工程负责人复核。' };
      }
      if (action === 'status') {
        const status = await git.gitStatus(project.path);
        return { ok: true, action, projectId: project.id, projectPath: project.path, status, registryCache: project.git || null };
      }
      if (action === 'init') {
        let assessment = registry.getGitAssessment(project.lastAssessmentId);
        if (!assessment) {
          assessment = await registry.recordGitAssessment(project, assessGit(project, { deliverable: optionalString(a, 'deliverable') || 'auto', horizon: optionalString(a, 'horizon'), collaboration: optionalBool(a, 'collaboration'), versionHistory: optionalBool(a, 'versionHistory'), externalDelivery: optionalBool(a, 'externalDelivery'), plan: optionalString(a, 'plan') }));
        }
        const extraIgnore = [...(assessment.suggestions?.gitignore || []), ...optionalStringArray(a, 'extraIgnore')];
        const result = await git.initGit(project.path, { writeGitignore: optionalBool(a, 'writeGitignore') !== false, extraIgnore, allowNested: optionalBool(a, 'allowNested') === true });
        let commitResult = null;
        const message = optionalString(a, 'message');
        if (message !== undefined) commitResult = await git.commitGit(project.path, message);
        await registry.sync('git-init');
        return { ok: true, action, projectId: project.id, projectPath: project.path, assessment: { id: assessment.id, verdict: assessment.git.verdict, label: assessment.git.label, score: assessment.git.score, github: assessment.github }, ...result, ...(commitResult ? { commitResult } : {}), nextSteps: result.alreadyInitialized ? '仓库已存在。' : ['检查 .gitignore 与初始文件。', '使用 commit 建立首个基线提交。', '需要远程备份/协作时再使用 github_publish（默认私有）。'] };
      }
      if (action === 'commit') {
        const message = requireString(a, 'message');
        const result = await git.commitGit(project.path, message);
        if (result.committed) await registry.sync('git-commit');
        return { ok: true, action, projectId: project.id, ...result };
      }
      if (action === 'push') {
        const result = await pushWithFallback(project.path);
        await registry.sync('git-push');
        return { ok: true, action, projectId: project.id, ...result };
      }
      if (action === 'open_pull_request') {
        const title = requireString(a, 'title');
        const body = optionalString(a, 'body') || '';
        const draft = optionalBool(a, 'draft') === true;
        const before = await git.gitStatus(project.path);
        if (!before.initialized || !before.head) throw new Error('工程尚未初始化 Git 或还没有提交，不能创建 GitHub 代码评审。');
        if (!before.branch || before.branch === 'HEAD') throw new Error('当前处于 detached HEAD，请先切到一个功能分支。');
        if (!before.clean) throw new Error('工作区有尚未提交的改动。请先用 engineering_git commit 提交，再创建 Pull Request。');
        const remote = parseGithubRemote(before.remoteUrl);
        if (!remote) throw new Error('当前工程的 origin 不是 GitHub 远程仓库，请先 github_publish 或设置 origin。');
        let repoInfo = null;
        try { repoInfo = await gh.apiJson(`repos/${encodeURIComponent(remote.owner)}/${encodeURIComponent(remote.repo)}`); } catch (error) { throw new Error(`读取 GitHub 仓库失败：${errorMessage(error)}`); }
        const base = optionalString(a, 'base') || repoInfo?.default_branch || 'main';
        if (base === before.branch) throw new Error(`当前分支 ${before.branch} 与目标 base 相同；请先创建并切换到功能分支，再提交让代码评审审查的改动。`);
        let baseRef = null;
        try { baseRef = await gh.apiJson(`repos/${encodeURIComponent(remote.owner)}/${encodeURIComponent(remote.repo)}/git/ref/heads/${base.split('/').map(encodeURIComponent).join('/')}`); }
        catch (error) { throw new Error(`读取目标分支 ${base} 失败：${errorMessage(error)}`); }
        const baseSha = baseRef?.object?.sha;
        if (baseSha) {
          const ancestor = await git.raw(project.path, ['merge-base', '--is-ancestor', baseSha, 'HEAD']);
          if (ancestor.code !== 0) throw new Error(`本地分支 ${before.branch} 不包含 GitHub 目标分支 ${base} 的当前提交 ${baseSha.slice(0, 10)}；请先同步/合并 base 后再创建 PR。`);
        }
        const pushed = await pushWithFallback(project.path);
        let pr = null; let createError = null;
        try {
          pr = await gh.apiJsonInput('POST', `repos/${encodeURIComponent(remote.owner)}/${encodeURIComponent(remote.repo)}/pulls`, {
            title, body, head: `${remote.owner}:${before.branch}`, base, draft,
          }, { timeoutMs: 60000 });
        } catch (error) {
          createError = error;
          try {
            const existing = await gh.apiJson(`repos/${encodeURIComponent(remote.owner)}/${encodeURIComponent(remote.repo)}/pulls?state=open&head=${encodeURIComponent(`${remote.owner}:${before.branch}`)}`);
            if (Array.isArray(existing) && existing.length) pr = existing[0];
          } catch {}
          if (!pr) throw new Error(`创建 GitHub Pull Request 失败：${errorMessage(createError)}`);
        }
        await registry.sync('review-open');
        return {
          ok: true, action, projectId: project.id, pushed: pushed.pushed === true, transport: pushed.transport || 'git',
          createdBranch: pushed.createdBranch === true, pullRequest: pr ? {
            number: pr.number, title: pr.title, url: pr.html_url, state: pr.state, draft: Boolean(pr.draft),
            head: pr.head?.ref || before.branch, base: pr.base?.ref || base, headSha: pr.head?.sha || before.head.hash,
          } : null,
          codeReviewHint: '现在可在 DSH 左侧「代码评审」查看该 GitHub PR；review_status 动作可核对 Forge 就绪与列表。',
        };
      }
      if (action === 'github_publish') {
        if (a.confirm !== true) throw new Error('github_publish 需要显式 confirm=true；本操作会在 GitHub 创建仓库。');
        const status = await git.gitStatus(project.path);
        if (status.remoteUrl) {
          const pushed = await pushWithFallback(project.path);
          await registry.sync('github-push');
          return { ok: true, action, projectId: project.id, alreadyHasRemote: true, repoUrl: status.remoteUrl.replace(/\.git$/i, ''), ...pushed, note: '已有 origin，未创建新仓库，仅执行安全推送。' };
        }
        if (!status.initialized) throw new Error('请先初始化 Git 并至少完成一次提交，再发布到 GitHub。');
        if (!status.head) throw new Error('工程还没有提交，不能发布到 GitHub。');
        const visibility = optionalString(a, 'visibility') || 'private';
        if (!['private', 'public', 'internal'].includes(visibility)) throw new Error('visibility 必须为 private、public 或 internal');
        if (visibility === 'public' && a.confirmPublic !== true) throw new Error('公开仓库需要显式 confirmPublic=true，且确认 README/许可证/敏感信息已审阅。');
        const owner = optionalString(a, 'owner') || await gh.login();
        if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) throw new Error('owner 名称非法');
        const repoName = optionalString(a, 'name') || asciiSlug(project.id || path.basename(project.path), 'project', 60);
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(repoName)) throw new Error('仓库名必须由 ASCII 字母、数字、点、下划线、连字符组成，且以字母或数字开头');
        const description = (optionalString(a, 'description') || `${project.title} — managed with DSH engineering manager`).slice(0, 300);
        const target = `${owner}/${repoName}`;
        const flag = visibility === 'private' ? '--private' : visibility === 'public' ? '--public' : '--internal';
        const create = await gh.command(['repo', 'create', target, flag, '--source', project.path, '--remote', 'origin', '--description', description], { timeoutMs: 180000 });
        if (create.timedOut) throw new Error(`创建 GitHub 仓库超时，请先用 gh repo view ${target} 检查是否已创建，再决定重试。`);
        if (create.code !== 0) throw new Error(`创建 GitHub 仓库失败：${(create.stderr || create.stdout.toString('utf8')).slice(0, 1200)}`);
        let pushed;
        try { pushed = await pushWithFallback(project.path); }
        catch (error) {
          await registry.sync('github-publish-partial').catch(() => {});
          throw new Error(`GitHub 仓库 ${target} 已创建，但首次推送失败：${errorMessage(error)}。本地已添加 origin 时可在修正网络/权限后调用 push。`);
        }
        await registry.sync('github-publish');
        let repo = null;
        try { repo = await gh.apiJson(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`); } catch {}
        return { ok: true, action, projectId: project.id, created: true, repo: repo ? { fullName: repo.full_name, url: repo.html_url, visibility: repo.visibility, private: repo.private, defaultBranch: repo.default_branch } : { fullName: target }, pushed: pushed.pushed, transport: pushed.transport, commit: pushed.status?.head || null, remoteSha: pushed.remoteSha || pushed.status?.head || null, status: pushed.status, ...(pushed.bootstrap ? { bootstrap: pushed.bootstrap } : {}), ...(pushed.directPushError ? { directPushError: pushed.directPushError } : {}), note: visibility === 'public' ? '已创建公开仓库。' : '已创建仓库并推送；认证沿用 gh 的 keyring，插件未读取或保存 token。' };
      }
      throw new Error(`未处理的 action：${action}`);
    },
  };

  const resourceTool = {
    name: 'engineering_resource',
    description: '判断工程推进是否需要连接 GitHub 下载外部资源，并在需要时安全获取。必须先 assess：综合依赖清单、README/文档、需求文字，区分不需要、优先包管理器、信息不足、需要 GitHub 或禁止联网。只有当评审为 shouldConnectGithub=true 且把其 assessment.id 传给 fetch 时，才接受 owner/name GitHub 仓库下载（raw 单文件 / 固定 commit 的 tar.gz 归档 / Release 资产）；解析 commit、校验哈希、限制大小与文件数、阻止路径穿越和链接，先存到登记库隔离区；apply 再把校验通过的单文件复制到工程相对路径。永不自动执行下载内容或安装脚本，不接受任意 URL。',
    parameters: resourceSchema, output, timeoutMs: 600000,
    isConcurrencySafe(args) { return ['assess', 'records'].includes(asObject(args).action); },
    async execute(rawArgs, exec) {
      await ready;
      const a = asObject(rawArgs); const action = a.action;
      if (!resourceAction.includes(action)) throw new Error(`未知 action：${action}`);
      if (action === 'records') {
        let project = null;
        try { project = registry.resolveProjectRef(a.project, exec.agent); } catch (error) { if (a.project !== undefined) throw error; }
        const all = resources.records(project?.id ?? null);
        return { ok: true, action, projectId: project?.id ?? null, ...all };
      }
      const project = registry.resolveProjectRef(a.project, exec.agent);
      if (action === 'assess') {
        if (!a.need && !a.repo) throw new Error('assess 需要 need（需求/任务背景），也可同时给出 repo 待核实');
        const result = await resources.assess(project, { need: optionalString(a, 'need') || '', offline: optionalBool(a, 'offline'), localAlternative: optionalBool(a, 'localAlternative'), explicitResource: optionalBool(a, 'explicitResource'), repo: optionalString(a, 'repo') });
        return { ok: true, action, projectId: project.id, ...result, savedTo: registry.stateFile };
      }
      if (action === 'fetch') {
        requireString(a, 'repo');
        const assessmentId = requireString(a, 'assessmentId');
        const kind = optionalString(a, 'kind');
        if (kind && !['raw', 'archive', 'release'].includes(kind)) throw new Error('kind 必须为 raw、archive 或 release');
        if ((kind === 'raw' || (!kind && a.path)) && !a.path) throw new Error('raw 下载需要 path');
        if (kind === 'release' && !a.asset) throw new Error('release 下载需要精确的 asset 名称');
        return { ok: true, action, projectId: project.id, ...(await resources.fetch(project, { repo: a.repo, kind, ref: optionalString(a, 'ref'), path: optionalString(a, 'path'), tag: optionalString(a, 'tag'), asset: optionalString(a, 'asset'), assessmentId })) };
      }
      if (action === 'apply') {
        requireString(a, 'downloadId'); requireString(a, 'target');
        return { ok: true, action, ...(await resources.apply(project, { downloadId: a.downloadId, source: optionalString(a, 'source'), target: a.target, overwrite: optionalBool(a, 'overwrite') === true })) };
      }
      throw new Error(`未处理的 action：${action}`);
    },
  };

  // Tool results pass through DSH's lossless-JSON validation. JSON.stringify
  // removes optional undefined properties; parse it back to guarantee the
  // returned canonical value contains only lossless JSON values.
  return [projectsTool, gitTool, resourceTool].map(tool => ({
    ...tool,
    async execute(args, exec) {
      const value = await tool.execute(args, exec);
      return JSON.parse(JSON.stringify(value));
    },
  }));
}
