# DSH 工程管理器

`@local/dsh-engineering-manager` 是 DeepSeek Harness 的 Host 插件。它把“工程目录、登记清单、本地 Git、GitHub 托管、外部资源获取”收拢成一套可查询、可评判、可审计的本地治理流程。

- 运行版本：DSH `0.3.0-rc.5`（`engines.dsh: ^0.3.0-rc.5`）
- 插件类型：Host-only bundle（无 Client 插槽、无页面脚本、无 npm 运行依赖）
- 登记库（默认）：`G:\Agent Workspace-G-2026\Deepseek Harness\engineering-registry`
- 工程存储根（默认）：`G:\Agent Workspace-G-2026\Deepseek Harness\workspaces`

## 它解决什么

1. **全量集中 + 一会一目录**：每个顶层 DSH 会话（含接入前的历史会话）都拥有并只绑定一个独立文件夹，位于其工作区下 `projects\<DSH 内容标题>`；会话工作目录同步指向该文件夹。每个会话的文件与资料都集中在该文件夹内。工程文件始终位于 `workspaces` 内，清单放在同级的独立 `engineering-registry` 中。
2. **本地 Git 与 GitHub 连接**：可安全初始化仓库、忽略依赖/产物、提交、创建默认私有的 GitHub 仓库并推送。Git 认证只走本机 `gh`（凭据留在系统 keyring），提交前扫描疑似密钥/大文件。
3. **Git 管理专业评判**：六维 100 分模型判断当前及后续是否值得纳入 Git 管理，并独立给出 GitHub 托管建议、风险、忽略规则和下一步。
4. **独立可查询的工程登记库**：`registry.json` 是机器可读真源；自动生成的 `PROJECTS.md` 和单文件离线 `index.html` 支持检索、过滤、复制/打开路径、查看评判与下载记录。看板顶部显示**最后更新时间**，并提供**自动更新频率调节**（关闭 / 10 秒 / 30 秒 / 1 分钟 / 5 分钟，默认 1 分钟）和「立即更新」；离线 `file://` 模式按频率重新载入最新文件并保留筛选与滚动位置，HTTP 同源预览时仅在快照变化时重载。登记库自身纳入 Git，默认自动提交、不自动推送。
5. **智能、按需、安全的 GitHub 资源获取**：先评估是否真的需要联网；只有明确需要 GitHub 资源时才下载。只接受 GitHub 仓库白名单格式，按 commit SHA/哈希/size/digest 校验，隔离存放，安全解包，再单步应用到工程；不自动执行或安装。
6. **GitHub 代码评审**：检查 DSH 自带 Forge 的 GitHub 就绪状态与评审列表；可通过插件把功能分支推送到 GitHub 并创建真实 Pull Request，使 DSH 左侧「代码评审」页能读取、查看和评审。

## 目录

| 路径（相对本插件工程） | 作用 |
| --- | --- |
| `index.js` | Cordis Host 入口：加载配置、注册三个工具、监听 `agent/created` 与 `session/title` 自动建档/同步命名 |
| `lib/registry.js` | 工程发现、自动建档、登记/查询/关联、登记库持久化与自动提交钩子 |
| `lib/session-manager.js` | 每个会话独享文件夹、DSH 标题到目录名与登记名的映射、历史会话工作目录迁移与标题重命名 |
| `lib/render.js` | 生成 `PROJECTS.md`、`README.md`、离线搜索看板 `index.html` |
| `lib/assessment.js` | 工程扫描与 Git/GitHub 评判评分模型 |
| `lib/git.js` | `git` 封装、`.gitignore`、疑似密钥与超大文件扫描、init/commit/push |
| `lib/github-api.js` | `github.com` 不可达时的 GitHub API 安全传输回退（线性提交、非强制更新、新分支创建） |
| `lib/resources.js` | GitHub 需求判断、`gh api` 下载、哈希/大小/digest 校验、安全 tar.gz 解包、隔离区应用 |
| `lib/gh.js` | 对已登录 `gh` 的最小封装，不读取/保存/打印 token |
| `lib/tools.js` | 三个模型工具的名称、参数 schema、动作分发 |
| `lib/util.js` | 路径边界、子进程、原子写、辅助函数 |
| `locale/zh.json`、`locale/en.json`、`icon.svg` | 插件管理器显示元数据与原创图标 |
| `tests/` | 使用 Node 内置 test runner 的隔离测试（不访问真实网络/真实登记库） |
| `docs/OPERATIONS.md` | 日常操作与边界说明 |
| `docs/reference-Node.gitignore.txt` | 通过本插件真实 `raw` 下载流程校验并应用后的参考样例：`github/gitignore@2dd7806f98e9d52e8568c52afe126c0721f38dcf` 的 `Node.gitignore`（CC0-1.0）；仅作文档参考，不参与执行。 |

## 安装与配置

插件已通过 DSH `plugin_manager.install_bundle` 安装到当前 `desktop` profile。重装时对 bundle 目录执行同一操作，或让用户到 **Plugins / 插件 → Add plugin** 选择本插件目录。

`cordis.patch.yml` 的默认配置：

```yaml
root: 'G:\Agent Workspace-G-2026\Deepseek Harness'
workspacesDir: 'G:\Agent Workspace-G-2026\Deepseek Harness\workspaces'
registryDir: 'G:\Agent Workspace-G-2026\Deepseek Harness\engineering-registry'
autoProvision: true
autoCommitRegistry: true
# 这些工程的文件夹被当前 profile 的本地插件联接直接引用，标题变化时保持目录不动。
protectedProjectIds:
  - dsh-engineering-manager
  - dsh-github-kutong-connector
  - s-9b7596b7-4bc9-459b-a25e-b4e9816b400b  # @local/dsh-kutong-network-connector 的安装源目录
maxDownloadBytes: 20971520       # 单个 raw / Release 资产 20 MiB
maxArchiveBytes: 41943040        # tar.gz 压缩包 40 MiB
maxExtractedBytes: 104857600     # 解压后总大小 100 MiB
maxArchiveFiles: 2000
```

可选：`ghPath`、`gitPath`、`maxCommitFileBytes`（默认 10 MiB）、`maxCommitTotalBytes`（默认 50 MiB）、`maxArchiveFiles`、`protectedProjectIds`。`protectedProjectIds` 中列出的本地插件工程在会话标题变化时只更新标题/标记，不重命名已安装目录，避免 profile 的目录联接失效；普通用户工程仍按内容标题自动重命名。

## 三个模型工具

### 1. `engineering_projects`

| action | 作用 |
| --- | --- |
| `list` | 分页浏览已登记工程；可按 `workspace`、`git`（initialized/none/remote）筛选 |
| `search` | 按 title、ID、路径、说明、标签、会话 ID、远程地址搜索 |
| `get` | 查看工程详情、最近 Git 评判、最近资源评审及管理文件位置；下载记录请用 `engineering_resource records` |
| `current` | 查询当前会话关联的工程 |
| `register` | 登记一个已存在且位于 `workspaces` 内的工程目录（不移动、不改写工程文件） |
| `update` | 修改登记名称、说明、kind 或 tags（不改目录名，避免破坏会话路径） |
| `link_current` | 将当前会话（包括历史会话）关联到指定工程 |
| `sync` | 重新发现工作区与工程、刷新 Git 快照、重生成 Markdown/HTML |
| `push_registry` | 把登记库自身的未同步提交推送到其 GitHub origin（先普通 `git push`，失败则 GitHub API 安全回退；不修改清单、不产生新提交） |
| `sessions` | 列出每个顶层会话的 DSH 标题、原始/有效工作目录、独立的项目文件夹，以及文件夹名是否已与标题同步 |
| `reconcile_sessions` | 确保每个会话都有独立文件夹并按 DSH 内容标题命名：创建缺失目录、重命名目录、更新会话有效工作目录、迁移历史共享文件（一次性迁移可用 `assignments`/`pathOverrides`） |

常用参数：`project`（ID/标题/路径/会话 ID，省略时取当前会话关联工程）、`path`、`title`、`kind`、`description`、`tags`、`query`、`limit`、`offset`。

### 2. `engineering_git`

| action | 作用 |
| --- | --- |
| `assess` | 对工程做 Git/GitHub 专业评判并写入登记库；不修改工程文件 |
| `status` | 查看分支、提交、远程、领先/落后、staged/unstaged/untracked 状态 |
| `init` | 默认只在不存在 `.git` 时初始化；写安全 `.gitignore`（若不存在）；默认拒绝嵌套仓库 |
| `commit` | 先安全检查再 `git add -A` + commit；不安全时**不会暂存**任何文件 |
| `github_publish` | 需要调用方显式传 `confirm=true`；用 `gh repo create --source ...` 创建仓库并推送；默认 `private`，`public` 需同时显式传 `confirmPublic=true` 和 `visibility="public"`。这些是工具调用参数保护，不是独立用户确认弹窗，对外公开仍需负责人按团队流程授权。 |
| `push` | 对已有 `origin` 先执行普通 `git push -u origin HEAD`；若 `github.com:443` 不可达而 `gh` API 可用，自动回退 GitHub Git Data API 传输；绝不 force push/覆盖分叉历史 |
| `review_status` | 读取 DSH Forge 的 GitHub 提供商、`readiness`（ready/unauthenticated/tool-missing/unavailable）与当前 GitHub 代码评审列表；不修改 PR |
| `open_pull_request` | 把当前干净的功能分支（不能是 base 分支）推送到 GitHub 并创建真实 Pull Request；需要 `title`，可选 `body`、`base`、`draft`。之后 DSH 左侧「代码评审」可读取该 GitHub PR |

GitHub 代码评审接入说明：DSH 自带的 `dsh-experimental-forge-bundle` 已启用，GitHub provider 默认服务 `github.com`。`review_status` 实测 `readiness.state = "ready"`，viewer 为当前 `gh` 登录账号；之前评审列表为空是因为仓库中没有 open PR（没有连接到 PR）。用 `open_pull_request` 创建真实 PR 后，`review_status` 的 `authored` 列表与 DSH「代码评审」页就能显示 GitHub 变更评审。

#### 评判模型（0–100）

| 维度 | 上限 | 观察 |
| --- | --- | --- |
| 工程实质 | 25 | 源码文件数/约略行数；文档类改看文档数量与数据/素材规模 |
| 依赖清单与工程化配置 | 20 | package.json/pyproject.toml 等清单、测试/构建脚本 |
| 测试、检查与持续集成 | 10 | tests/spec/qa 文件、test/check/build 脚本、CI 工作流 |
| 结构与变更复杂度 | 15 | 源码规模、目录数与文件规模 |
| 预计迭代周期 | 15 | 长期/短期/一次性，可结合 `plan` 推断 |
| 协作、回滚与交付治理 | 15 | `collaboration`、`versionHistory`、`externalDelivery` |

- **≥60 强烈建议**；**≥35 建议**；**≥18 可选**；**<18 暂不需要**。
- 明确的一次性临时工作会被封顶为低优先级；未给上下文时按当前文件规模保守估计。
- 另输出：GitHub 托管建议（connected / recommended / optional / not_needed / hold）、候选可见性（默认 private）、原因、风险、建议忽略规则、下一步。
- 评判是规则化的专业初评，不替代项目负责人对隐私、合规、许可证与知识产权的最终判断。

### 3. `engineering_resource`

| action | 作用 |
| --- | --- |
| `assess` | 读取工程清单/文档中 GitHub 引用与缺失普通依赖，结合 `need` 给出结论；不联网下载 |
| `fetch` | 仅下载到 `registryDir\downloads\<projectId>\<downloadId>\` 隔离区，不写入工程、不执行 |
| `apply` | 从隔离区复制一个已在清单中且哈希复核通过的文件到工程内相对路径 `target`；默认不覆盖 |
| `records` | 返回当前/指定工程的下载记录、隔离区路径、已应用文件 |

结论：`not_needed`、`package_registry_preferred`、`uncertain`、`github_required`、`github_recommended`、`blocked`。只有 `github_required` / `github_recommended` 的 `shouldConnectGithub` 为 true。

**下载门禁**：`fetch` 必须传入先前的 `assess` 返回的 `assessmentId`，且该评审必须属于同一工程、结论正向（`shouldConnectGithub=true`）且没有离线约束。缺失/未知/跨工程的评审，或结论为 `blocked`、`uncertain`、`not_needed`、`package_registry_preferred` 时，`fetch` 会在发起任何 GitHub 仓库请求和创建隔离目录之前拒绝，并给出下一步。若调用方确已决定获取具体资源，可重新调用 `assess` 并显式传 `explicitResource=true`（把具体需求/仓库写入 `need`/`repo`）获得新的评审记录，不能直接绕过门禁。原 `fetch` 的 `need` 参数不参与评审。

`fetch` 三种方式：

- `kind=raw` + `path`：`gh api .../contents/...` 取原始字节，校验 size、Git blob SHA-1、SHA-256。
- `kind=archive`：下载固定 commit 的 GitHub tar.gz，限制压缩包、解压总量和文件数；只接受普通文件与目录，拒绝 `..`、绝对路径、反斜杠、符号链接/硬链接、Windows 保留名/非法名、损坏 tar。
- `kind=release` + `asset`（可选 `tag`）：按精确资产名取 GitHub Release，校验长度与 SHA-256；GitHub 若提供 `digest: sha256:...` 还会核对 digest。

`fetch` 返回 `download.id`、`filesPreview`、`manifestFile`；`apply` 的 `source` 用清单里的 `files[].path`（raw 一般为 `files/<path>`，archive 为 `repo/<path>`，release 为资产文件名），`target` 为工程内相对路径。单个文件的 raw/release 可省略 `source`。任何下载均不会被自动运行、安装或设为可执行依赖。

## 自动建档行为

- 监听 `agent/created`，仅在 `source === 'startup'`、非 fork/subagent/side、非 seeded、没有 `parentSession/origin` 时尝试。
- **每个新的顶层会话始终新建自己的文件夹**，不复用父工程或已有会话目录：位于 `workspaces` 内的原工作区→在所属工作区的 `projects\<占位名>` 目录；原目录在 `workspaces` 外→集中到 `workspaces\_inbox\<占位名>`。未命名占位为 `未命名会话-<会话短ID>`，不等同于内容标题。
- 新目录包含 `.dsh-project.json`、`README.md`、`.gitignore`，登记记录保存到登记库后再切换 Host 工作目录；失败则清理新建目录并记录日志，不阻断会话创建。
- **内容命名**：DSH 内置标题服务根据会话内容生成 `session/title` 后，插件监听 `session/event`；当前会话在标题产生并结束/空闲后，把占位文件夹重命名为 `safeFolderName(DSH 标题)`，同步登记标题/路径与 `.dsh-project.json`，并更新该会话有效工作目录。不自行发明内容标题，始终以 DSH UI 会话标题为真源。
- DSH 侧栏归属由会话 header 的原始 cwd 决定，因此会话移动有效工作目录后仍显示在原来的 `DSH-*` 工作区组下。恢复/继续历史会话不会再次建档；已覆盖的会话再次校准是幂等的。
- **历史会话迁移**：`reconcile_sessions` 为所有顶层会话建立一一对应的 `projects\<标题>` 目录并用 Host `workingDirectory.set`（或对未加载会话追加 `workspace-root/change`）更新有效工作目录。旧共享工作区里的文件需在迁移时归属到对应会话；本部署已完成迁移，结果见登记库。
- 暂无任何人类内容的空白会话没有内容可命名，DSH 界面也不显示它们；插件以 `未命名会话 · <短ID>` 作为稳定占位，首次产生标题后会自动更新为内容标题。

## 自动化边界（现行策略）

- **自动执行**：新顶层会话自动建立独立目录并登记；会话标题产生且会话空闲后同步文件夹/登记名称；登记库文件在本地自动提交。
- **显式/按里程碑执行**：`engineering_git assess` 评判是否需要 Git；`init`、`commit`、`github_publish`、`push` 和 `open_pull_request` 都由会话在合适阶段显式调用。登记库也不会自动推送到 GitHub，需要时调用 `engineering_projects push_registry`。
- **原因**：自动推送每个中间状态会把未完成文件、临时测试产物和可能误入的敏感内容带到远端；公开仓库还需要负责人单独授权。当前选择“本地自动留痕，远端按里程碑同步”，而不是“每次改动实时推送”。
- **建议节奏**：每个阶段先 `assess`/`status`；达到可回滚基线时 `commit`；需要异地备份、协作或评审时 `push` 或 `open_pull_request`。

## GitHub 代码评审接入

- DSH 的「代码评审」页及 Forge 服务已启用；`engineering_git { "action": "review_status" }` 会返回 provider 列表、`readiness`、以及 `review-requested` / `authored` / `involved` 的 open PR 列表或错误。若 `readiness.state` 不是 `ready`，按其 `signIn.command` / `message` 修复 `gh` 后再试。
- 要产生可评审的 GitHub 变更：在功能分支上完成 `commit`（工作区必须干净），然后调用 `engineering_git { "action": "open_pull_request", "title": "...", "body": "...", "base": "main" }`。该动作先经 `push`（含 API 回退和新分支创建）推送分支，再通过 `gh api` 创建真实 PR；若同名 head 已有 open PR则返回已有 PR。
- PR 创建后，DSH 左侧「代码评审」页面按 GitHub 账号展示。插件后续仍可用 `review_status` 核对列表、head SHA 与 readiness。评审意见的提交/合并由 DSH 代码评审界面或 GitHub 完成。

## 安全与隐私

- **凭据**：`gh` 已登录且 `git` 配置了 gh credential helper；插件不读取 `.credentials.yaml`、环境密钥、gh token 或系统 keyring，仅通过 argv 调用 `gh`/`git`。
- **GitHub 推送传输回退**：`push`/`github_publish` 先尝试普通 Git HTTPS；当普通 push 失败而 `gh` API 可用时，插件通过 `gh api` 的 Git Data API 批量创建 blob/tree/commit。只有所有创建的 commit SHA 都与本地一致时才更新远程引用（`force:false` 语义，不覆盖分叉）；**只有远程 ref 更新成功后**才把本地分支引用推进到规范化/引导后的提交。此前任何失败都不会移动本地 HEAD（只会遗留不可达对象）。插件自己的 `commit` 与登记库自动提交使用 `git commit --cleanup=verbatim -F` 保存不带尾随换行的提交说明；对于普通 `git commit` 产生、尚未推送的线性提交，会在内存中/对象库中构造尾随换行和父引用规范化后的提交（文件树/作者/时间/正文不变，未推送提交 SHA 可能变化），成功结果以 `rewrittenLocalCommits` 说明。含签名/额外提交头的未推送提交、合并提交、超过 500 个未推送提交或超过 5000 个文件会被拒绝；远程分叉绝不覆盖。全新空仓库由 Contents API 写入一个根目录引导文件作为根提交，然后无损构造**仅有的单个未推送本地根提交**使其以引导提交为父提交；返回 `bootstrap` 说明。
- **任意命令**：所有外部命令均用 `spawn(file, argv, {shell:false})`，用户输入不进入 shell；仓库 owner/name、ref、路径、asset 有严格字符与边界校验。
- **离线**：除 `engineering_resource fetch`、GitHub 仓库创建/推送和 `gh` 认证查询外，不发起网络请求；离线约束下 `assess` 会给出 blocked 且不下载。
- **数据最小化**：登记库保存路径、清单、评分、资源来源/哈希/隔离区位置；不保存 token、不保存下载文件正文。
- **不自动**：不自动初始化 Git、不自动推送、不自动公开、不自动执行或安装下载内容、不删除工程/远程/下载记录。

## 开发与测试

```powershell
# 使用 DSH 随附 Node（示例）
$node = 'C:\Users\Gao Yanchang\AppData\Local\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
& $node --test tests/*.test.mjs
```

测试使用 `fs.mkdtemp` 隔离临时目录，不访问真实登记库与 GitHub。真实 GitHub 下载/推送只用合成的小型公开样例或本插件/登记库本身做联调。

## 已知限制

- 文件统计基于有界扫描；默认跳过 `node_modules`、构建产物、截图等目录，超大工程会标记 `truncated`。
- `extractTarGz` 只支持 GitHub 常见 ustar/PAX/GNU 长文件名 tar.gz 普通文件与目录，不支持 zip、7z、rar、npm/安装脚本执行。
- 嵌套工程默认拒绝 `git init`；已有父仓库覆盖时，Git 快照与状态以当前目录自身是否含 `.git` 为准。
- 默认不在登记库写入时自动推送；同步 GitHub 使用 `engineering_projects push_registry`（登记库位于 `workspaces` 外，不能登记成普通工程，因此不要对登记库调用 `engineering_git`）。GitHub API 回退仅覆盖线性历史；在本次部署环境里 `github.com` 被 DNS 解析到回环地址，因此实际验证走的是 `gh api` 传输回退，本地/远程 commit SHA 一致。
- Release 资产下载需要 GitHub 重定向目标 `objects.githubusercontent.com` 可达；本次部署环境对该类重定向请求超时，因此 raw 与 archive 已真实端到端验证，Release 资产路径通过了本地逻辑/单元检查但未成功完成一次真实资产下载。失败时插件会清理隔离目录且不写工程文件。
- 显式确认参数（`confirm` / `confirmPublic`）只约束工具调用方必须显式决定，不是独立的用户审批界面；本插件不绕过 DSH 的授权/审批策略，也不会自行把仓库设为公开。
- DSH 的插件页面只显示本包元数据与图标；本项目为 Host-only，不提供自身 Client 面板，管理看板是 `registryDir\index.html` 单文件离线页面。
- 本地语义判断是可解释的规则启发式，不调用额外 LLM；调用工具的大模型可结合 `need`、`plan`、`deliverable`、`horizon` 等上下文提高判断质量。
