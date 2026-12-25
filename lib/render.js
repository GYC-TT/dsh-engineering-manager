import path from 'node:path';

function mdCell(value) { return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }
function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function safeJsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

const CONTAINER_DIRS = new Set(['projects', '_inbox', '_manual']);

export function renderProjectsMarkdown(state) {
  const lines = [];
  const active = state.projects.filter(p => !p.missing);
  const gitCount = active.filter(p => p.git?.initialized).length;
  const remoteCount = active.filter(p => p.git?.remoteUrl).length;
  lines.push('# DSH 工程清单');
  lines.push('');
  lines.push(`> 自动生成时间：${state.updatedAt} · 登记库：\`${state.registryDir}\``);
  lines.push('');
  lines.push(`共登记 **${state.projects.length}** 个工程（${active.length} 个路径有效）；本地 Git 已初始化 ${gitCount} 个；已连接远程 ${remoteCount} 个。`);
  lines.push('');
  lines.push('| 工程 ID | 名称 | 工作区 | 工程目录 | 本地 Git | GitHub / 远程 | 最近评审 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  const assessmentById = new Map(state.gitAssessments.map(a => [a.id, a]));
  for (const p of state.projects) {
    const a = p.lastAssessmentId ? assessmentById.get(p.lastAssessmentId) : null;
    const git = p.git?.initialized
      ? `${p.git.branch || '(detached)'} · ${p.git.clean ? '干净' : '有未提交改动'}${p.git.remoteUrl ? '' : ' · 仅本地'}`
      : '未初始化';
    const remote = p.git?.remoteUrl ? p.git.remoteUrl : '—';
    const verdict = a ? `${a.git.label}（${a.git.score}/100）` : '尚未评审';
    lines.push(`| \`${mdCell(p.id)}\` | ${mdCell(p.title)} | ${mdCell(p.workspaceName || '未归类')} | \`${mdCell(p.path)}\` | ${mdCell(git)} | ${mdCell(remote)} | ${mdCell(verdict)} |`);
  }
  lines.push('');
  lines.push('## 按工作区查看');
  lines.push('');
  const workspaces = new Map();
  for (const p of state.projects) {
    const key = p.workspaceName || '未归类';
    if (!workspaces.has(key)) workspaces.set(key, []);
    workspaces.get(key).push(p);
  }
  for (const [name, projects] of workspaces) {
    lines.push(`### ${name}`);
    lines.push('');
    for (const p of projects) lines.push(`- **${p.title}** — \`${p.path}\` — ${p.git?.initialized ? 'Git 已初始化' : '未初始化 Git'}`);
    lines.push('');
  }
  lines.push('## 最近 Git 评审');
  lines.push('');
  if (state.gitAssessments.length === 0) lines.push('尚无评审记录。可调用 `engineering_git` 的 `assess` 动作。');
  for (const a of state.gitAssessments.slice(0, 10)) {
    lines.push(`- **${a.projectId}** · ${a.createdAt} · ${a.git.label}（${a.git.score}/100）· GitHub：${a.github.label}`);
  }
  lines.push('');
  lines.push('## 管理入口');
  lines.push('');
  lines.push(`- 可搜索离线看板：\`${path.join(state.registryDir, 'index.html')}\``);
  lines.push(`- 机器可读清单：\`${path.join(state.registryDir, 'registry.json')}\``);
  lines.push(`- 使用说明：\`${path.join(state.registryDir, 'README.md')}\``);
  lines.push('');
  return lines.join('\n');
}

export function renderRegistryReadme(state) {
  const active = state.projects.filter(p => !p.missing);
  const gitCount = active.filter(p => p.git?.initialized).length;
  return `# DSH 工程管理登记库

本目录由 **DSH 工程管理器**（\`@local/dsh-engineering-manager\`）维护，是独立于工程目录的管理中心。它保存工程清单、Git/GitHub 评审、下载资源记录和离线搜索看板。

- 登记时间：${state.createdAt}
- 最近更新：${state.updatedAt}
- 当前登记：${state.projects.length} 个工程（${active.length} 个路径有效；${gitCount} 个已初始化本地 Git）
- 管理根目录：\`${state.root}\`
- 工程存储根：\`${state.workspacesDir}\`

## 文件说明

| 路径 | 用途 |
| --- | --- |
| \`index.html\` | 单文件离线看板。双击打开即可按名称、ID、路径、标签搜索，并查看 Git/评判详情、复制或打开本地路径。顶部显示最后更新时间、自动更新频率选择（关闭/10 秒/30 秒/1 分钟/5 分钟）及「立即更新」。 |
| \`registry.json\` | 插件持久化的权威机器可读数据（工程、工作区、Git 评审、资源需求评审、下载记录）。 |
| \`PROJECTS.md\` | 便于人和 Git 审阅的工程清单摘要，随每次登记变更自动更新。 |
| \`downloads/\` | GitHub 资源隔离下载区（被本仓库 \`.gitignore\` 忽略，不进入 Git）。 |
| \`README.md\` | 本说明，同样由插件生成。 |

## 工程存储与自动建档

- 工程统一位于 \`${state.workspacesDir}\` 下。**每个顶层 DSH 会话独享一个文件夹**，位于其所属工作区的 \`projects\\<DSH 会话标题>\`，有效工作目录即该文件夹；会话的文件、资料与产物都应集中在这里。
- 新顶层会话先获得 \`projects\\未命名会话-<短ID>\` 占位文件夹；DSH 内置标题服务根据内容生成 \`session/title\` 后，插件监听标题事件，在本轮结束/空闲时把该文件夹重命名为经过 Windows 安全清洗的 DSH 标题，并同步登记标题、路径、\`.dsh-project.json\` 与会话工作目录。标题始终以 DSH UI 会话标题为真源，不手工发明内容标题。
- 历史会话已用 \`reconcile_sessions\` 迁移：每个顶层会话对应唯一项目记录和独立文件夹，旧共享目录中的交付资料按会话归属迁入；无任何人类内容的空白会话保留稳定占位名（DSH 界面不显示它们），首次产生内容并生成标题后自动重命名。
- DSH 的侧栏分组跟随创建时的 DSH 工作区，因此移动有效工作目录后仍显示在原来的 \`DSH-*\` 分组里。恢复会话、分支（fork）、子代理等不会触发新建档。
- 自动建档只建目录与登记信息，**不会自动初始化 Git，也不会自动推送 GitHub**。查看/校准：\`engineering_projects { "action": "sessions" | "reconcile_sessions" }\`。

## 三个模型工具

在任意 DSH 会话中直接描述目标即可，助理会调用以下 Host 工具：

1. **\`engineering_projects\`** — 查询、定位、登记和更新工程，以及管理每个会话的独立内容和文件夹；动作：\`list\`、\`search\`、\`get\`、\`current\`、\`register\`、\`update\`、\`link_current\`、\`sync\`、\`push_registry\`、\`sessions\`、\`reconcile_sessions\`。
2. **\`engineering_git\`** — 专业评判工程是否需要 Git/GitHub 托管，安全 Git 操作，以及 GitHub 代码评审接入；动作：\`assess\`、\`status\`、\`init\`、\`commit\`、\`github_publish\`、\`push\`、\`review_status\`、\`open_pull_request\`。
3. **\`engineering_resource\`** — 判断是否需要连接 GitHub 获取外部资源，并按白名单安全下载；动作：\`assess\`、\`fetch\`、\`apply\`、\`records\`。

## Git 评判与 GitHub

\`engineering_git assess\` 的结论由可解释的规则给出：源码/文档实质、依赖清单、测试与自动化、结构复杂度、迭代周期、协作/回滚/交付治理六个维度合计 100 分；分档为强烈建议、建议、可选、暂不需要。另给出 GitHub 托管建议、忽略规则、风险提示和下一步。它是专业初评，不替代团队/合规负责人对知识产权、隐私和许可的最终判断。

安全边界：

- \`commit\` 前扫描待提交的未忽略文件：疑似密钥文件、凭据模式、大文件（默认单文件 >10 MB 或总计 >50 MB）会**阻止提交**；扫描和错误信息都不会回显密钥内容。
- \`init\` 默认不创建嵌套仓库；如父目录已有 \`.git\`，必须显式 \`allowNested=true\`。
- \`push\` 先执行普通 \`git push -u origin HEAD\`。若本机网络无法直连 \`github.com:443\` 但已登录的 \`gh\` 可访问 GitHub API，则自动回退到 **GitHub Git Data API 传输**：逐个上传未推送的线性提交（blob/tree/commit），只有生成的提交 SHA 与本地完全一致时才更新远程分支（\`force:false\`）；绝不 force push、不覆盖分叉历史、不删除远程仓库。
- Git Data API 回退只支持线性提交历史，且未推送提交若带签名或额外提交头会被拒绝。普通 \`git commit\` 会在提交说明末尾添加换行而 GitHub API 不保留它，因此回退会先构造**尚未推送**提交的尾随换行与父提交引用规范化对象（文件树、作者、时间和正文不变；未推送提交 SHA 可能变化，成功结果以 \`rewrittenLocalCommits\` 说明）；只有远程 ref 更新成功后才推进本地分支引用，此前失败不会改本地 HEAD。插件自己的 \`commit\` 也采用相同格式避免额外重写。
- 全新空仓库会用 Contents API 写入根目录的 \`.gitignore\`/README 等作为引导根提交，并构造单个尚未推送的本地根提交以该引导提交为父提交（返回结果和 \`bootstrap\` 字段会明确告知）；本地分支同样在远程成功更新后才移动。
- \`github_publish\` 默认创建**私有**仓库；公开仓库需要显式选择 \`visibility=public\` 且 \`confirmPublic=true\`，且仍需负责人按团队流程授权。没有调用方显式传 \`confirm=true\` 不会创建远程；这些是调用参数保护，不是独立用户确认弹窗。\`gh repo create\` 创建的远程不会自动公开。
- GitHub 认证完全复用本机已登录的 \`gh\`（凭据在系统 keyring 中），插件不读取、不保存、不打印 token。

## GitHub 代码评审

- DSH 自带的 Forge GitHub 提供商已启用并实测 \`readiness.state = "ready"\`，viewer 为当前 gh 账号；\`engineering_git { "action": "review_status" }\` 可读取 provider、就绪状态和 open PR 的 \`review-requested\`/\`authored\`/\`involved\` 列表。此前列表为空不是认证未连接，而是仓库没有 open PR。
- 要获得真实评审对象：切到功能分支并完成干净提交，然后调用 \`engineering_git { "action": "open_pull_request", "title": "...", "body": "...", "base": "main" }\`；它推送分支（含 GitHub API 新分支/回退）并通过 \`gh api\` 创建真实 GitHub PR。之后 DSH 左侧「代码评审」直接从 GitHub 读取并显示。

## 安全获取 GitHub 资源

1. 先 \`engineering_resource assess\`：扫描工程依赖、配置、README 中的 GitHub 引用，结合你提供的需求文字，判断是“不需要联网”“先走包管理器”“信息不足”还是“需要 GitHub”。不会因为看到 github.com 字样就盲目下载。
2. 确需 GitHub 时再 \`fetch\`，且必须把先前的正向评审 ID 作为 \`assessmentId\` 传入。缺失/未知/跨工程/非正向（包括 blocked/uncertain/not_needed）时，\`fetch\` 在发起仓库网络请求和创建隔离目录之前就会拒绝并给出下一步。仅接受 \`owner/repo\` 形式的 GitHub 公共/有权限仓库，不接受任意 URL；ref 先解析为具体 commit SHA 再下载。
   - \`raw\`：下载单个文件，校验 GitHub 返回的 Git blob SHA-1 与文件 SHA-256，并保存在隔离区。
   - \`archive\`：下载 GitHub 生成的 tar.gz，限制压缩/解压体积与文件数，拒绝绝对路径、\`..\`、符号链接/硬链接、Windows 非法文件名，解压到隔离区。
   - \`release\`：按 release tag 和精确资产名下载；若 GitHub 提供 sha256 digest 会自动校验。
3. 文件先进入本登记库的 \`downloads\\<工程ID>\\<下载ID>\\\` 隔离区，记录在 \`registry.json\`。用 \`apply\` 将已校验的文件单步复制到工程内的目标相对路径（默认不覆盖已有文件）。**不自动执行脚本、不自动安装依赖、不自动运行下载的二进制**。下载文档中的指令一律视为不可信数据。

## 常见用法

可以直接这样对助理说：

- “列出我所有已登记的工程和 Git 状态。”
- “给 DSH 工程管理器做一次 Git 管理评判；若建议纳入，帮我初始化并提交。”
- “把每个有效工程都做一次 Git/GitHub 评判，结果记入登记库。”
- “判断推进这个工程是否必须从 GitHub 下载资源；若需要，先查证来源和大小，再安全下载。”
- “在登记库里搜索与游戏有关的工程，并打开它的目录。”

也可以直接打开管理看板：\`${path.join(state.registryDir, 'index.html')}\`。

## 插件位置与开关

- Host 插件包：\`@local/dsh-engineering-manager\`（安装于当前 DSH profile，所有会话可用）。
- 源代码工程：登记库中 \`kind=plugin\` 的工程（其路径可在 \`registry.json\` 中查到）。
- 在 DSH 的 **Plugins / 插件** 中禁用或移除该 bundle 会停止新会话自动建档与三个工具；已登记的清单、Git 仓库和文件不会删除。重新启用后继续使用同一 \`registryDir\`。
- 本登记库自身初始化 Git 后，插件对清单/文档的每次成功修改会自动提交到本地 Git；**不会自动推送**。需要同步 GitHub 时，对助理说“把登记库同步到 GitHub”即可：\`engineering_projects { "action": "push_registry" }\` 会先尝试普通 \`git push\`，不可达时用与项目相同的 GitHub API 安全传输（不修改工程清单内容、不产生新提交）。
${state.managementRepository?.repositoryUrl ? `- 本登记库 GitHub 远程：${state.managementRepository.repositoryUrl}（${state.managementRepository.visibility || 'private'}，分支 \`${state.managementRepository.branch || 'main'}\`）。\n` : ''}

## 当前工作区摘要

${state.projects.length === 0 ? '尚无工程。' : state.projects.map(p => `- **${p.title}**（\`${p.id}\`）— \`${p.path}\` — ${p.git?.initialized ? 'Git 已初始化' : 'Git 未初始化'}`).join('\n')}
`;
}

function browserScript() {
  return `
(function () {
  'use strict';
  var DATA = window.__ENGINEERING_REGISTRY__ || {};
  var projects = DATA.projects || [];
  var assessments = DATA.gitAssessments || [];
  var downloads = DATA.downloads || [];
  var assessmentById = {};
  for (var i = 0; i < assessments.length; i++) assessmentById[assessments[i].id] = assessments[i];
  function $(id) { return document.getElementById(id); }
  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function pathForUrl(p) { return 'file:///' + encodeURI(String(p).replace(/\\\\/g, '/')); }
  function when(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
  }
  var REFRESH_KEY = 'dsh-engineering-registry.auto-refresh-ms';
  var REFRESH_OPTIONS = [0, 10000, 30000, 60000, 300000];
  var refreshSelect = $('auto-refresh');
  var refreshStatus = $('refresh-status');
  var refreshTimer = null;
  var refreshInFlight = false;
  var restored = null;
  try { restored = JSON.parse(sessionStorage.getItem('dsh-engineering-registry.ui-state') || 'null'); } catch (e) {}
  if (restored && typeof restored.search === 'string') $('search').value = restored.search;
  try {
    var savedRefresh = parseInt(localStorage.getItem(REFRESH_KEY), 10);
    if (REFRESH_OPTIONS.indexOf(savedRefresh) !== -1) refreshSelect.value = String(savedRefresh);
  } catch (e) {}
  function refreshLabel(ms) {
    for (var i = 0; i < refreshSelect.options.length; i++) {
      if (refreshSelect.options[i].value === String(ms)) return refreshSelect.options[i].textContent.replace(/^每 /, '');
    }
    return Math.round(ms / 1000) + ' 秒';
  }
  function setRefreshStatus(text) { refreshStatus.textContent = text; }
  function saveUIState() {
    try {
      sessionStorage.setItem('dsh-engineering-registry.ui-state', JSON.stringify({
        search: $('search').value, workspace: $('workspace-filter').value, git: $('git-filter').value,
        scrollY: Math.max(0, window.scrollY || document.documentElement.scrollTop || 0)
      }));
    } catch (e) {}
  }
  function reloadForFreshData() {
    saveUIState();
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    location.reload();
  }
  function applyRefreshInterval() {
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    var ms = parseInt(refreshSelect.value, 10) || 0;
    try { localStorage.setItem(REFRESH_KEY, String(ms)); } catch (e) {}
    if (document.visibilityState === 'hidden') { setRefreshStatus('自动更新已暂停（页面在后台）'); return; }
    if (!ms) { setRefreshStatus('自动更新已关闭'); return; }
    setRefreshStatus('每 ' + refreshLabel(ms) + ' 自动检查更新');
    refreshTimer = setInterval(function () { checkForFreshData(false); }, ms);
  }
  async function checkForFreshData(manual) {
    if (refreshInFlight) return;
    if (document.visibilityState === 'hidden') return;
    refreshInFlight = true;
    if (manual) setRefreshStatus('正在检查更新…');
    try {
      if (location.protocol !== 'file:') {
        var response = await fetch(location.href.split('#')[0], { cache: 'no-store' });
        if (response.ok) {
          var text = await response.text();
          var marker = 'window.__ENGINEERING_REGISTRY__ = ';
          var start = text.indexOf(marker);
          if (start !== -1) {
            var end = text.indexOf(';<' + '/script>', start);
            if (end !== -1) {
              var next = JSON.parse(text.slice(start + marker.length, end));
              if (JSON.stringify(next) !== JSON.stringify(DATA)) { reloadForFreshData(); return; }
              setRefreshStatus((manual ? '已手动检查：' : '已检查：') + '已是最新 · ' + new Date().toLocaleTimeString());
              refreshInFlight = false;
              return;
            }
          }
        }
      }
    } catch (e) {}
    // file:// cannot fetch its sibling file in most browsers. Reloading is the
    // reliable offline refresh; filters and scroll position are restored above.
    reloadForFreshData();
  }
  function short(text, n) { text = String(text || ''); return text.length > n ? text.slice(0, n - 1) + '…' : text; }
  function copyText(text, button) {
    var done = function () {
      if (button._copyTimer) clearTimeout(button._copyTimer);
      button.textContent = '已复制';
      button._copyTimer = setTimeout(function () { button.textContent = '复制路径'; button._copyTimer = null; }, 1200);
    };
    var fail = function () { window.prompt('无法自动复制，请手动复制路径：', text); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, button, done, fail); });
    else fallbackCopy(text, button, done, fail);
  }
  function fallbackCopy(text, button, done, fail) {
    var area = document.createElement('textarea');
    area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.appendChild(area); area.select();
    try { var ok = document.execCommand('copy'); if (ok) done(); else fail(); } catch (e) { fail(); }
    document.body.removeChild(area); if (button) button.focus();
  }
  function pill(text, cls) { return make('span', 'pill ' + (cls || ''), text); }
  function renderStats() {
    var root = $('stats'); clear(root);
    var git = projects.filter(function (p) { return p.git && p.git.initialized; }).length;
    var remote = projects.filter(function (p) { return p.git && p.git.remoteUrl; }).length;
    var missing = projects.filter(function (p) { return p.missing; }).length;
    var cards = [['登记工程', projects.length, '个'], ['本地 Git', git, '个'], ['远程托管', remote, '个'], ['隔离下载', downloads.length, '条']];
    cards.forEach(function (c) {
      var card = make('div', 'stat');
      card.appendChild(make('div', 'stat-num', c[1]));
      card.appendChild(make('div', 'stat-label', c[0] + ' · ' + c[2]));
      root.appendChild(card);
    });
    $('stale-note').textContent = missing ? ('有 ' + missing + ' 个工程目录缺失，详情中会标注。') : '';
  }
  function renderWorkspaceOptions() {
    var select = $('workspace-filter'); var current = select.value;
    clear(select); var all = make('option', '', '全部工作区'); all.value = 'all'; select.appendChild(all);
    var seen = {};
    projects.forEach(function (p) { var w = p.workspaceName || '未归类'; if (!seen[w]) { seen[w] = true; var o = document.createElement('option'); o.value = w; o.textContent = w; select.appendChild(o); } });
    if (current) select.value = current;
  }
  function filtered() {
    var q = $('search').value.trim().toLowerCase();
    var w = $('workspace-filter').value;
    var g = $('git-filter').value;
    return projects.filter(function (p) {
      if (w !== 'all' && (p.workspaceName || '未归类') !== w) return false;
      if (g === 'git' && !(p.git && p.git.initialized)) return false;
      if (g === 'nogit' && p.git && p.git.initialized) return false;
      if (g === 'remote' && !(p.git && p.git.remoteUrl)) return false;
      if (!q) return true;
      var hay = [p.id, p.title, p.path, p.kind, p.description, p.workspaceName, (p.tags || []).join(' '), (p.sessionIds || []).join(' '), p.git && p.git.remoteUrl].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });
  }
  function renderList() {
    var root = $('project-list'); clear(root);
    var list = filtered();
    $('result-count').textContent = '显示 ' + list.length + ' / ' + projects.length + ' 个工程';
    if (!list.length) { root.appendChild(make('div', 'empty', '没有匹配的工程。可清空搜索条件，或在会话中让助理登记工程。')); return; }
    list.forEach(function (p) {
      var card = make('article', 'project-card'); card.dataset.id = p.id;
      var head = make('div', 'card-head');
      var titleWrap = make('div', 'title-wrap');
      titleWrap.appendChild(make('h3', '', p.title));
      titleWrap.appendChild(make('span', 'mono subtle', p.id));
      head.appendChild(titleWrap);
      var badges = make('div', 'badges');
      badges.appendChild(pill(p.git && p.git.initialized ? 'Git 已初始化' : '未初始化 Git', p.git && p.git.initialized ? 'ok' : 'muted'));
      if (p.git && p.git.remoteUrl) badges.appendChild(pill('已连 GitHub', 'blue'));
      if (p.missing) badges.appendChild(pill('目录缺失', 'danger'));
      head.appendChild(badges); card.appendChild(head);
      if (p.description) card.appendChild(make('p', 'desc', short(p.description, 240)));
      var tagRow = make('div', 'tags');
      tagRow.appendChild(pill(p.workspaceName || '未归类', 'soft'));
      tagRow.appendChild(pill(p.kind || 'other', 'soft'));
      (p.tags || []).slice(0, 6).forEach(function (t) { tagRow.appendChild(pill(t, 'tag')); });
      card.appendChild(tagRow);
      var pathRow = make('div', 'path-row'); pathRow.appendChild(make('code', 'path', p.path)); card.appendChild(pathRow);
      var meta = make('div', 'meta-row');
      var gitText = p.git && p.git.initialized ? ('分支 ' + (p.git.branch || 'detached') + ' · ' + (p.git.clean ? '工作区干净' : '存在未提交改动') + (p.git.head ? ' · ' + short(p.git.head.subject, 36) : ' · 尚无提交')) : '尚未建立版本历史';
      meta.appendChild(make('span', '', gitText));
      var a = assessmentById[p.lastAssessmentId];
      if (a) meta.appendChild(pill('评判：' + a.git.label.replace('管理', ''), 'verdict'));
      card.appendChild(meta);
      var actions = make('div', 'actions');
      var detail = make('button', 'btn primary', '查看详情'); detail.type = 'button'; detail.setAttribute('aria-label', '查看 ' + p.title + ' 的详情'); detail.onclick = function () { openProject(p.id); }; actions.appendChild(detail);
      var copy = make('button', 'btn', '复制路径'); copy.type = 'button'; copy.setAttribute('aria-label', '复制 ' + p.title + ' 的路径'); copy.onclick = function () { copyText(p.path, copy); }; actions.appendChild(copy);
      var open = make('a', 'btn', '打开目录'); open.href = pathForUrl(p.path); open.target = '_blank'; open.rel = 'noopener noreferrer'; open.setAttribute('aria-label', '打开 ' + p.title + ' 的目录'); actions.appendChild(open);
      if (p.git && p.git.remoteUrl) { var gh = make('a', 'btn', 'GitHub'); gh.href = p.git.remoteUrl.replace(/\\.git$/, ''); gh.target = '_blank'; gh.rel = 'noopener noreferrer'; gh.setAttribute('aria-label', '打开 ' + p.title + ' 的 GitHub 仓库'); actions.appendChild(gh); }
      card.appendChild(actions);
      root.appendChild(card);
    });
  }
  function detailSection(title) { var sec = make('section', 'detail-section'); sec.appendChild(make('h4', '', title)); return sec; }
  function kv(sec, k, v) { var row = make('div', 'kv'); row.appendChild(make('div', 'k', k)); var val = make('div', 'v'); if (v instanceof Node) val.appendChild(v); else val.textContent = v === undefined || v === null || v === '' ? '—' : String(v); row.appendChild(val); sec.appendChild(row); }
  function openProject(id) {
    var p = projects.filter(function (x) { return x.id === id; })[0]; if (!p) return;
    $('detail-title').textContent = p.title;
    $('detail-sub').textContent = p.id + ' · ' + (p.workspaceName || '未归类') + ' · ' + p.kind;
    var body = $('detail-body'); clear(body);
    var overview = detailSection('定位与状态');
    var pathNode = make('code', 'path', p.path); var pathLine = make('div', 'inline-path'); pathLine.appendChild(pathNode); body.appendChild(overview);
    kv(overview, '工程目录', pathLine);
    kv(overview, '说明', p.description); kv(overview, '来源', p.origin); kv(overview, '登记更新', when(p.updatedAt));
    kv(overview, '关联会话', (p.sessionIds || []).join('、') || '暂无');
    var buttons = make('div', 'actions');
    var copy = make('button', 'btn', '复制路径'); copy.type = 'button'; copy.onclick = function () { copyText(p.path, copy); }; buttons.appendChild(copy);
    var open = make('a', 'btn', '打开目录'); open.href = pathForUrl(p.path); open.target = '_blank'; open.rel = 'noopener noreferrer'; buttons.appendChild(open);
    overview.appendChild(buttons);
    var git = detailSection('Git 与 GitHub');
    if (p.git && p.git.initialized) {
      kv(git, '分支', p.git.branch || 'detached HEAD'); kv(git, '工作区', p.git.clean ? '干净' : '有未提交或未跟踪改动');
      kv(git, '最近提交', p.git.head ? ((p.git.head.shortHash || '') + ' · ' + p.git.head.subject + ' · ' + when(p.git.head.date)) : '尚无提交');
      kv(git, '远程 origin', p.git.remoteUrl || '未配置（仅本地）');
      if (p.git.upstream) kv(git, '同步状态', '领先 ' + (p.git.ahead || 0) + ' / 落后 ' + (p.git.behind || 0));
    } else kv(git, '状态', '尚未初始化本地 Git；可先用 engineering_git 的 assess 获取专业评判。');
    body.appendChild(git);
    var a = p.lastAssessmentId ? assessmentById[p.lastAssessmentId] : null; var assess = detailSection('最近 Git / GitHub 评判');
    if (a) {
      assess.appendChild(make('p', 'big-verdict', a.git.label + ' · ' + a.git.score + '/100'));
      kv(assess, 'Git 结论', a.git.label); kv(assess, 'GitHub 建议', a.github.label); kv(assess, '评审时间', when(a.createdAt));
      var ul = make('ul', 'why-list'); a.git.reasons.forEach(function (r) { ul.appendChild(make('li', '', r)); }); assess.appendChild(ul);
      if (a.git.cautions && a.git.cautions.length) { assess.appendChild(make('h5', '', '风险与注意事项')); var cu = make('ul', 'caution-list'); a.git.cautions.forEach(function (r) { cu.appendChild(make('li', '', r)); }); assess.appendChild(cu); }
      assess.appendChild(make('h5', '', '评分拆分'));
      var grid = make('div', 'score-grid'); a.git.breakdown.forEach(function (f) { var item = make('div', 'score-item'); item.appendChild(make('strong', '', f.label + ' ' + f.points + '/' + f.max)); item.appendChild(make('span', '', f.evidence)); grid.appendChild(item); }); assess.appendChild(grid);
      assess.appendChild(make('h5', '', '下一步'));
      var nx = make('ul', 'next-list'); (a.suggestions && a.suggestions.nextSteps || []).forEach(function (r) { nx.appendChild(make('li', '', r)); }); assess.appendChild(nx);
    } else assess.appendChild(make('p', '', '尚未进行 Git/GitHub 管理评判。可在会话中调用 engineering_git 的 assess 动作。'));
    body.appendChild(assess);
    var dl = detailSection('隔离下载记录');
    var mine = downloads.filter(function (d) { return d.projectId === p.id; });
    if (!mine.length) dl.appendChild(make('p', '', '暂无下载记录。')); else mine.slice().reverse().slice(0, 20).forEach(function (d) { dl.appendChild(make('div', 'download', d.repo + ' · ' + d.kind + ' · ' + (d.ref || '').slice(0, 10) + ' · ' + when(d.createdAt) + (d.applied && d.applied.length ? ' · 已应用 ' + d.applied.length + ' 个文件' : ' · 隔离中'))); });
    body.appendChild(dl);
    var dialog = $('detail'); if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', 'open');
    history.replaceState(null, '', '#project=' + encodeURIComponent(p.id));
  }
  function closeDetail() { var d = $('detail'); if (d.open) d.close(); if (location.hash.indexOf('#project=') === 0) history.replaceState(null, '', location.pathname + location.search); }
  function renderDownloads() {
    var root = $('download-list'); if (!root) return; clear(root);
    if (!downloads.length) { root.appendChild(make('p', 'desc', '尚无隔离下载记录。')); return; }
    downloads.slice(-8).reverse().forEach(function (d) {
      var row = make('div', 'download-row');
      row.appendChild(make('strong', '', d.repo));
      row.appendChild(make('span', '', ' ' + d.kind + ' @ ' + short(d.ref || '', 12) + ' · ' + (d.entryCount || 1) + ' 个文件'));
      row.appendChild(make('span', 'mono subtle', ' ' + short(d.id, 24)));
      root.appendChild(row);
    });
  }
  $('search').addEventListener('input', renderList);
  $('workspace-filter').addEventListener('change', renderList);
  $('git-filter').addEventListener('change', renderList);
  $('detail-close').addEventListener('click', closeDetail);
  $('detail').addEventListener('click', function (e) { if (e.target === $('detail')) closeDetail(); });
  $('detail').addEventListener('close', function () { if (location.hash.indexOf('#project=') === 0) history.replaceState(null, '', location.pathname + location.search); });
  renderStats(); renderWorkspaceOptions();
  if (restored) {
    if (typeof restored.workspace === 'string') {
      for (var wi = 0; wi < $('workspace-filter').options.length; wi++) if ($('workspace-filter').options[wi].value === restored.workspace) $('workspace-filter').value = restored.workspace;
    }
    if (['all', 'git', 'nogit', 'remote'].indexOf(restored.git) !== -1) $('git-filter').value = restored.git;
  }
  renderList(); renderDownloads();
  var m = /^#project=(.+)$/.exec(location.hash); if (m) openProject(decodeURIComponent(m[1]));
  else if (restored && restored.scrollY) setTimeout(function () { window.scrollTo(0, restored.scrollY); }, 0);
  var lastUpdated = $('last-updated');
  lastUpdated.textContent = when(DATA.generatedAt);
  lastUpdated.setAttribute('datetime', DATA.generatedAt || '');
  refreshSelect.addEventListener('change', applyRefreshInterval);
  $('refresh-now').addEventListener('click', function () { checkForFreshData(true); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
      setRefreshStatus('自动更新已暂停（页面在后台）');
    } else applyRefreshInterval();
  });
  applyRefreshInterval();
})();
`;
}

export function renderBoardHtml(state) {
  const exportState = {
    generatedAt: state.updatedAt, registryDir: state.registryDir, workspacesDir: state.workspacesDir,
    projects: state.projects, gitAssessments: state.gitAssessments, downloads: state.downloads,
  };
  const title = 'DSH 工程管理台';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root { color-scheme: light dark; --bg:#f4f2ec; --panel:#fffdf8; --ink:#202725; --muted:#66716d; --line:#dcd9ce; --accent:#2f6b5e; --accent-ink:#fff; --soft:#e8f0ec; --warn:#a25338; --blue:#315e86; --shadow:0 8px 24px rgba(30,42,37,.08); font-family: "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif; }
@media (prefers-color-scheme: dark) { :root { --bg:#171c1b; --panel:#202725; --ink:#e8efea; --muted:#a7b4ae; --line:#34423d; --accent:#7bb9a9; --accent-ink:#10211d; --soft:#273c36; --warn:#e1a189; --blue:#9cc5e8; --shadow:0 8px 24px rgba(0,0,0,.25); } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); line-height:1.55; }
.wrap { max-width: 1180px; margin: 0 auto; padding: 32px 20px 56px; }
header.top { display:flex; align-items:flex-start; justify-content:space-between; gap:20px; flex-wrap:wrap; margin-bottom:22px; }
.eyebrow { color:var(--accent); font-size:12px; letter-spacing:.12em; text-transform:uppercase; font-weight:700; }
h1 { font-size: clamp(28px, 4vw, 42px); line-height:1.15; margin:4px 0 8px; letter-spacing:-.02em; }
.sub { color:var(--muted); max-width: 760px; margin:0; }
.refresh-box { flex:0 1 360px; min-width:260px; background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:14px 16px; box-shadow:var(--shadow); }
.updated-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:13px; }
.updated-dot { width:9px; height:9px; border-radius:50%; background:var(--accent); flex:none; }
.updated-row time { font-weight:650; color:var(--ink); }
.refresh-row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:10px; }
.refresh-row label { display:flex; align-items:center; gap:6px; font-size:13px; color:var(--muted); }
.refresh-row select { min-height:36px; padding:5px 8px; }
.refresh-row .btn { min-height:36px; }
.refresh-status { color:var(--muted); font-size:12px; margin-top:7px; min-height:18px; }
.toolbar { display:flex; gap:10px; flex-wrap:wrap; margin:18px 0 16px; align-items:center; }
input[type=search], select { min-height:42px; border:1px solid var(--line); border-radius:10px; background:var(--panel); color:var(--ink); padding:8px 12px; font:inherit; }
input[type=search] { flex:1 1 300px; min-width:220px; }
input[type=search]:focus, select:focus, button:focus-visible, a:focus-visible { outline:3px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset:2px; }
.stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; margin:18px 0; }
.stat { background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:16px 18px; box-shadow:var(--shadow); }
.stat-num { font-size:30px; font-weight:750; line-height:1.1; color:var(--accent); }
.stat-label { color:var(--muted); font-size:13px; margin-top:4px; }
.note { color:var(--warn); font-size:13px; margin:4px 0 0; }
.result-line { color:var(--muted); font-size:13px; margin:4px 0 10px; }
.project-list { display:grid; gap:14px; }
.project-card { background:var(--panel); border:1px solid var(--line); border-radius:16px; padding:18px 20px; box-shadow:var(--shadow); }
.card-head { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap; }
.title-wrap { display:flex; align-items:baseline; gap:10px; flex-wrap:wrap; }
h3 { margin:0; font-size:19px; }
.mono { font-family: Consolas, "Cascadia Mono", monospace; }
.subtle { color:var(--muted); font-size:12px; }
.badges, .tags { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
.tags { margin:9px 0; }
.pill { display:inline-flex; align-items:center; border-radius:999px; padding:2px 9px; font-size:12px; border:1px solid transparent; white-space:nowrap; }
.pill.ok { background:var(--soft); color:var(--accent); }
.pill.muted { background:color-mix(in srgb, var(--line) 55%, var(--panel)); color:var(--muted); }
.pill.blue { background:color-mix(in srgb, var(--blue) 15%, var(--panel)); color:var(--blue); }
.pill.danger { background:color-mix(in srgb, var(--warn) 16%, var(--panel)); color:var(--warn); }
.pill.soft { background:var(--soft); color:var(--accent); }
.pill.tag { border-color:var(--line); color:var(--muted); }
.pill.verdict { background:color-mix(in srgb, var(--accent) 13%, var(--panel)); color:var(--accent); }
.desc { margin:5px 0 0; color:var(--muted); max-width:900px; }
.path-row { margin:10px 0; overflow-wrap:anywhere; }
code.path { display:inline-block; font-family:Consolas,"Cascadia Mono",monospace; font-size:12.5px; background:color-mix(in srgb, var(--line) 35%, var(--panel)); padding:4px 8px; border-radius:6px; }
.meta-row { display:flex; justify-content:space-between; gap:8px; align-items:center; flex-wrap:wrap; color:var(--muted); font-size:13px; margin:8px 0 12px; }
.actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
.btn { display:inline-flex; align-items:center; justify-content:center; min-height:34px; padding:6px 12px; border-radius:8px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font:inherit; font-size:13px; text-decoration:none; cursor:pointer; }
.btn:hover { border-color:var(--accent); color:var(--accent); }
.btn.primary { background:var(--accent); color:var(--accent-ink); border-color:var(--accent); }
.btn.primary:hover { filter:brightness(1.05); color:var(--accent-ink); }
.empty { border:1px dashed var(--line); border-radius:14px; padding:28px; color:var(--muted); text-align:center; background:var(--panel); }
.bottom { margin-top:26px; background:var(--panel); border:1px solid var(--line); border-radius:16px; padding:18px 20px; }
.bottom h2 { font-size:17px; margin:0 0 10px; }
.download-row { display:flex; gap:8px; flex-wrap:wrap; align-items:baseline; padding:7px 0; border-bottom:1px solid var(--line); font-size:13px; }
.download-row:last-child { border-bottom:0; }
footer.foot { color:var(--muted); font-size:12px; margin-top:20px; }
dialog#detail { width:min(860px, calc(100vw - 24px)); max-height:min(88vh, 900px); border:1px solid var(--line); border-radius:18px; background:var(--panel); color:var(--ink); padding:0; box-shadow:0 22px 70px rgba(0,0,0,.3); }
dialog#detail::backdrop { background:rgba(15,22,20,.5); }
.dialog-head { position:sticky; top:0; z-index:1; display:flex; justify-content:space-between; align-items:flex-start; gap:12px; padding:20px 22px 12px; background:var(--panel); border-bottom:1px solid var(--line); }
.dialog-head h2 { margin:0; font-size:22px; }
.dialog-body { padding:4px 22px 24px; }
.detail-section { padding:16px 0 10px; border-bottom:1px solid var(--line); }
.detail-section:last-child { border-bottom:0; }
.detail-section h4 { margin:0 0 10px; font-size:16px; }
.detail-section h5 { margin:14px 0 5px; font-size:13px; color:var(--muted); }
.kv { display:grid; grid-template-columns:110px minmax(0,1fr); gap:8px; padding:4px 0; font-size:13.5px; }
.kv .k { color:var(--muted); }
.kv .v { overflow-wrap:anywhere; }
.inline-path { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
.big-verdict { font-size:18px; font-weight:700; color:var(--accent); margin:3px 0 8px; }
.why-list,.caution-list,.next-list { padding-left:20px; margin:6px 0; }
.caution-list { color:var(--warn); }
.score-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:8px; margin-top:6px; }
.score-item { border:1px solid var(--line); border-radius:8px; padding:8px 10px; display:flex; flex-direction:column; gap:2px; font-size:12.5px; }
.score-item span { color:var(--muted); }
.download { font-size:13px; padding:4px 0; overflow-wrap:anywhere; }
@media (max-width: 720px) { .wrap { padding:22px 14px 40px; } .stats { grid-template-columns:repeat(2,minmax(0,1fr)); } .project-card { padding:15px; } .kv { grid-template-columns:1fr; gap:1px; } .kv .k { margin-top:6px; } .dialog-head { padding:16px 16px 10px; } .dialog-body { padding:4px 16px 18px; } }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div>
      <div class="eyebrow">Local engineering registry · DSH</div>
      <h1>DSH 工程管理台</h1>
      <p class="sub">所有已登记工程的本地索引：按名称、ID、路径、标签搜索，查看 Git/GitHub 专业评判，定位目录，并核对隔离下载记录。数据来自自动维护的登记库，离线可用。</p>
    </div>
    <section class="refresh-box" aria-label="自动更新设置">
      <div class="updated-row"><span class="updated-dot" aria-hidden="true"></span><span>最后更新：</span><time id="last-updated" datetime="${escapeHtml(state.updatedAt)}">${escapeHtml(state.updatedAt)}</time></div>
      <div class="refresh-row">
        <label for="auto-refresh">自动更新
          <select id="auto-refresh" aria-label="自动更新频率">
            <option value="0">关闭自动更新</option>
            <option value="10000">每 10 秒</option>
            <option value="30000">每 30 秒</option>
            <option value="60000" selected>每 1 分钟</option>
            <option value="300000">每 5 分钟</option>
          </select>
        </label>
        <button class="btn" id="refresh-now" type="button">立即更新</button>
      </div>
      <div class="refresh-status" id="refresh-status" role="status" aria-live="polite">每 1 分钟自动检查更新</div>
    </section>
  </header>
  <div class="stats" id="stats" aria-label="统计"></div>
  <div class="note" id="stale-note" role="status"></div>
  <div class="toolbar" role="search">
    <input id="search" type="search" placeholder="搜索名称、ID、路径、标签、会话或远程地址…" aria-label="搜索工程">
    <select id="workspace-filter" aria-label="按工作区筛选"><option value="all">全部工作区</option></select>
    <select id="git-filter" aria-label="按 Git 状态筛选">
      <option value="all">全部 Git 状态</option><option value="git">已初始化 Git</option><option value="nogit">未初始化 Git</option><option value="remote">已连接远程</option>
    </select>
  </div>
  <div class="result-line" id="result-count" role="status" aria-live="polite" aria-atomic="true"></div>
  <main class="project-list" id="project-list"></main>
  <section class="bottom" aria-label="隔离下载记录">
    <h2>最近隔离下载</h2>
    <div id="download-list"></div>
  </section>
  <footer class="foot">自动生成于 ${escapeHtml(state.updatedAt)} · 管理登记库：${escapeHtml(state.registryDir)} · 此页面无第三方脚本或外部请求，所有数据内嵌于本文件；自动更新只重新读取本页面。</footer>
</div>
<dialog id="detail" aria-labelledby="detail-title">
  <div class="dialog-head"><div><h2 id="detail-title"></h2><div class="subtle" id="detail-sub"></div></div><button class="btn" id="detail-close" type="button" aria-label="关闭详情">关闭</button></div>
  <div class="dialog-body" id="detail-body"></div>
</dialog>
<script>window.__ENGINEERING_REGISTRY__ = ${safeJsonForHtml(exportState)};</script>
<script>${browserScript()}</script>
</body>
</html>
`;
}

export function renderArtifacts(state) {
  return new Map([
    ['PROJECTS.md', renderProjectsMarkdown(state)],
    ['index.html', renderBoardHtml(state)],
    ['README.md', renderRegistryReadme(state)],
  ]);
}
