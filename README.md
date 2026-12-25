# DSH 工程管理器

[![GitHub release](https://img.shields.io/github/v/release/GYC-TT/dsh-engineering-manager)](https://github.com/GYC-TT/dsh-engineering-manager/releases)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

DeepSeek Harness 的 Host + Client 插件：把会话工程目录、本地工程登记库、Git/GitHub 管理评判和经校验的 GitHub 资源获取，收拢成一套可查询、可审计的本地流程。打开左侧栏的 **工程管理器** 即可在 DSH 内查看管理台。

![左侧栏工程管理台（演示数据）](assets/screenshot-sidebar.png)
![DSH 工程管理看板（演示数据）](assets/screenshot-dashboard.png)

![工程详情：核心内容、核心成果链接与评分拆分（演示数据）](assets/screenshot-detail.png)

> 截图使用合成演示数据，不代表任何实际用户的工程内容。

## 功能

- **每个会话一个工程文件夹**：为新顶层会话建立独立目录，并跟随 DSH 生成的内容标题更新文件夹名、会话工作目录和登记记录。单个会话的目录被文件句柄占用或同步出错时，只跳过该会话并记 warning，不会打断其余会话的同步；通过 profile 的 `link:`/`file:` 依赖链接进来的本地插件目录会自动受保护，不参与标题改名，但登记标题仍跟随 DSH 标题。
- **未分组会话修复**：全量 `reconcile_sessions` 会检查那些已有会话、但没有被任何 DSH 工作区 `sessionIds` 计入、且 `header.cwd` 指向某个已登记工作区的历史会话，用 DSH 公共的 `Workspace.attachSession` 把它们重新挂回所属工作区（DSH 新增工作区不会回填它之前已经跑过的会话，这是「未分组」的来源）。
- **左侧栏管理台**：点击左侧栏的「工程管理器」打开内置页面，可以搜索、筛选和查看工程详情、Git 状态、评分拆分、下一步建议与隔离下载记录。工程卡片**按工作区分组**，每组显示工作区名称和工程数量，组内保持卡片网格；搜索、工作区筛选和 Git 状态筛选后的结果仍按工作区分组。每张工程卡片的工程名称下方用 **50–100 字**描述本工程核心内容，卡片底部只保留 **工程详情** 按钮。
- **工程详情与核心成果**：详情页进一步简述工程的核心内容及成果，用「核心成果链接」直接打开关键交付物（本地文件或网页），并提供 **工程入口** 按钮打开整个工程文件夹，便于继续查看工程内容与成果。
- **隐藏未命名占位工程**：新建顶层会话时，DSH 在生成内容标题前会先创建 `未命名会话 · 短ID` 的临时目录；这类占位记录会在管理台中自动隐藏并显示数量说明，待标题生成并同步为正式工程后自动显示为卡片。从未发送过首轮内容的空白会话会一直是占位（DSH 自己也不在侧栏显示它们），直到首次对话生成标题或被归档；插件不伪造标题，也不删除这些目录。登记库仍保留占位记录，不会丢失新会话目录。
- **信达雅的工程命名**：每个顶层会话的首次完整回合结束后，命名器会读取用户请求、最近的助手结论、登记库核心简介与成果以及顶层交付物，请当前会话模型拟一个 **信、达、雅** 的正式名称——忠于核心内容，清楚明白，克制有文气。名称经 DSH `sessionTitle.rename` 写回会话，随后沿用目录同步与旧路径兼容 junction；自动过程不阻塞对话，输出不合法或调用失败时保留原标题。用户手动改过的名字、已润色记录不会自动覆盖；可显式用 `engineering_projects` 的 `curate_title` 单工程或 `all:true` 批量润色，`dryRun:true` 只预览实时会话，`title` 可直接指定，`force:true` 才能覆盖用户命名或已润色标题。
- **本地工程登记库**：`registry.json` 是机器可读真源；自动生成 `PROJECTS.md`、`README.md` 和可搜索的单文件离线看板 `index.html`。
- **Git/GitHub 专业评判**：按六个维度给出 0–100 分的可解释建议，区分「是否需要 Git」与「是否建议 GitHub 托管」。
- **受保护的 Git 操作**：初始化、忽略规则、提交前疑似密钥和大文件扫描、推送、创建 GitHub 仓库和 Pull Request。
- **按需且可校验的资源获取**：先评估是否真的需要 GitHub，再按固定 commit、哈希、大小和文件数限制下载到隔离区，不会自动执行或安装。
- **本地优先**：不读取、不保存、不打印 GitHub 令牌；数据默认保存在本机，不会自动推送、公开仓库或执行下载内容。

## 安装

要求 DSH `0.3.0-rc.5` 或同一 `0.3.x` 版本线。当前在 Windows、DSH Desktop `0.3.0-rc.5`、Node `24.22.3` 上验证；没有第三方运行时依赖。

在 DSH 的 **插件 → 插件市场** 中可以安装上架后的条目；启用后左侧栏会出现「工程管理器」。也可以直接使用 v1.6.0 的预构建包：

```sh
dsh plugin --profile <profile> add https://github.com/GYC-TT/dsh-engineering-manager/releases/download/v1.6.0/dsh-engineering-manager-gyc-1.6.0.tgz
```

离线时先把同一 Release 中的 `.tgz` 下载到本地，再执行 `dsh plugin --profile <profile> add ./dsh-engineering-manager-gyc-1.6.0.tgz`。

Git 操作需要本机有 `git`；GitHub 相关操作和 `gh` 认证回退需要已登录的 GitHub CLI（`gh`）。桌面端由应用自己的 profile 管理，请在应用内安装，不要用 `--profile web` 命令安装到错误 profile。

### 配置

默认值适用于 DSH Desktop 的常见目录布局：`DSH_HOME` 指向 `<root>/dsh-home`，工程放在 `<root>/workspaces`，登记库放在 `<root>/engineering-registry`。

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `root` | `DSH_ENGINEERING_MANAGER_ROOT` 环境变量；否则取 `DSH_HOME` 的父目录 | 管理根目录 |
| `workspacesDir` | `<root>/workspaces` | DSH 工程存储根；插件拒绝登记该目录之外的工程 |
| `registryDir` | `<root>/engineering-registry` | 登记库、离线看板与下载隔离区 |
| `autoProvision` | `true` | 为新顶层会话自动建立独立目录并登记 |
| `autoCommitRegistry` | `true` | 登记库有本地 Git 时自动提交清单变更，不自动推送 |
| `autoName` | `true` | 首次完整回合结束后按「信达雅」润色会话/工程名称；设为 `false` 可关闭 |
| `nameProvider` / `nameModel` | 会话当前路由 | 可选的命名模型路由，两项需同时设置 |
| `nameDelayMs` / `nameTimeoutMs` / `nameMaxTokens` | 2500 / 90000 / 8192 | 润色前的等待、超时与输出上限 |
| `nameReasoningEffort` / `nameMaxChars` | 会话当前档位 / 28 | 可选的推理档位与标题最大 Unicode 字符数 |
| `protectedProjectIds` | `[]` | 标题变化时保持目录不动的工程 ID 列表 |
| `maxDownloadBytes` | 20 MiB | 单个 raw / Release 资产上限 |
| `maxArchiveBytes` | 40 MiB | 单个 tar.gz 压缩包上限 |
| `maxExtractedBytes` | 100 MiB | 解压后总大小上限 |
| `maxArchiveFiles` | 2000 | 压缩包文件数上限 |
| `gitPath` / `ghPath` | `PATH` 自动查找 | 自定义可执行文件路径 |

可在当前 profile 的 `cordis.patch.yml` 中覆盖；只写需要的键即可，但同一行的 `config` 是整对象替换，所以要把你需要的其他非默认键一起写上：

```yaml
- id: engineering-manager
  name: dsh-engineering-manager-gyc
  config:
    root: 'D:/DSH'
```

登记库和工程目录建议与你现有的 DSH 目录对齐后再启用自动建档。

## 工具

插件向当前 DSH profile 注册三个 Host 工具。

### `engineering_projects`

| action | 作用 |
| --- | --- |
| `list` | 分页浏览已登记工程；可按 `workspace`、`git`（initialized/none/remote）筛选 |
| `search` | 按标题、ID、路径、说明、标签、会话 ID 或远程地址搜索 |
| `get` | 查看工程详情、最近 Git 评判、资源评审和登记文件位置 |
| `current` | 查询当前会话关联的工程 |
| `register` | 登记一个位于 `workspaces` 内的已有目录，不移动文件 |
| `update` | 修改登记名称、说明、详情、核心成果链接、类型或标签 |
| `link_current` | 将当前会话关联到指定工程 |
| `sync` | 重新发现工程、刷新 Git 快照并重生成看板 |
| `sessions` | 列出会话标题、工作目录与独立项目文件夹 |
| `reconcile_sessions` | 以幂等方式建立、重命名和重新关联会话文件夹 |
| `push_registry` | 把登记库本地提交推送到其 GitHub origin，不制造新提交 |
| `curate_title` | 按「信达雅」用模型润色会话/工程名并应用；可指定 `project`、`all:true`、`dryRun:true`、`force:true`，或直接给 `title` |

`update`（以及 `register`）可设置工程内容字段：`description` 是卡片上 50–100 字的工程核心简介；`detail` 是详情页的“核心内容与成果”说明；`outcomes` 是最多 8 项核心成果链接，每项由 `label` 加 `path`（工程内相对路径）或 `url`（`http(s)` URL）二者之一组成。路径越界、非 `http(s)` URL 会被拒绝，卡片本身只展示经过校验的文本与链接。

`curate_title` 单工程模式读取当前或已保存的会话（必要时临时恢复，处理后释放），只把人类消息的可见文本、最近助手结论以及登记库/目录的工程证据送入命名模型，不送 reasoning 或工具输出；模型路由默认沿用该会话最后的请求路由，可通过 `nameProvider`/`nameModel` 覆盖。`title` 参数可跳过模型直接应用人工拟定名；`force:true` 才覆盖用户手动名或本插件已记录的润色；`all:true` 批量处理已命名工程（跳过当前正在执行的会话和未命名占位工程）。改名失败或模型调用失败时保留原标题与旧目录。

### `engineering_git`

| action | 作用 |
| --- | --- |
| `assess` | 给出可解释的 Git/GitHub 管理评判并写入登记库 |
| `status` | 查看分支、提交、远程和领先/落后状态 |
| `init` | 在工程内初始化 Git 和安全的 `.gitignore`，默认拒绝嵌套仓库 |
| `commit` | 先扫描疑似密钥和大文件，再执行提交 |
| `github_publish` | 创建 GitHub 仓库并推送；默认私有，公开需要显式确认参数 |
| `push` | 普通 Git 推送；网络受限时回退到 GitHub Git Data API，不强制覆盖历史 |
| `review_status` | 读取 DSH Forge 的 GitHub 就绪状态和代码评审列表 |
| `open_pull_request` | 推送当前功能分支并创建真实 GitHub Pull Request |

评判模型满分 100 分：工程实质 25、依赖清单与工程化配置 20、测试/检查/CI 10、结构与变更复杂度 15、预计迭代周期 15、协作与交付治理 15。分数只是规则化的专业初评，不替代负责人对隐私、合规和许可证的判断。

### `engineering_resource`

`assess`、`fetch`、`apply`、`records` 四个动作。`fetch` 必须提交同一工程、结论为正向的 `assessmentId`；支持 raw 文件、固定 commit 的 tar.gz 归档和 GitHub Release 资产，并在应用前校验哈希、大小、digest 与路径边界。下载先进入 `registryDir/downloads/` 隔离区，不自动写入工程，也不会执行下载内容。

## 会话目录行为

- 每个新顶层会话先获得 `未命名会话-<短ID>` 占位目录；当 DSH 根据首轮内容生成标题，且该轮结束或空闲后，目录按标题自动重命名。
- 一次标题同步只处理单个会话；如果某个目录被其他进程占用而改名失败（Windows 的 `EBUSY` / `EPERM` / `EACCES`），该会话保留原目录并记录 warning，**其余会话照常改名**。登记标题仍会立即跟随 DSH 标题；该会话下次转为空闲时会自动重试改名，下次校准也会再试。单个会话的任意同步错误也不会再让整轮 `reconcile_sessions` 中止。
- `profile` 的 `package.json` 中 `link:` / `file:` 依赖指向的本地插件目录（也包括 `node_modules/<包名>` junction 解析后的真实目录）会被自动识别并保护：它的工程目录不会因 DSH 标题变化而改名（改名会破坏 profile 链接，且被 Node 加载/文件监听占用），但 `project.title` 和 `.dsh-project.json` 的标题仍然跟随 DSH 标题。这样不再依赖手工维护 `protectedProjectIds`。
- 全量 `reconcile_sessions`（以及启动校准）还会修复工作区成员关系：对每个 `header.cwd` 恰好等于某个 DSH 工作区路径、但不在该工作区 `sessionIds` 中的顶层会话，调用 `Workspace.attachSession(sessionId)` 把它重新计入该工作区。DSH 只在工作区注册表第一次初始化时按目录回填历史会话；后来新加的（或删除后重新加回的）工作区不会接管以前在该目录跑过的会话——这正是 DSH 侧栏出现「未分组」的原因。只按不可变的 `header.cwd` 精确匹配，绝不把无关会话塞进工作区。
- 为避免已经发布的文件链接和 `present` 卡片因改名失效，自动会话目录每次改名后会在每个曾用路径留下 NTFS junction / 符号链接兼容入口，并随下一次改名刷新所有入口；真实文件或目录不会被覆盖。曾用路径记录在项目的 `pathAliases` 中，可在 `engineering_projects { "action": "sessions" }` 查看。
- 目录名会做 Windows 安全清洗（非法字符、保留名、尾随点/空格、长度限制）；重名时追加会话短 ID。DSH 仍先给出自动标题；工程命名器随后从完整回合的实际内容提炼「信达雅」的名称，以 DSH 的 `sessionTitle.rename` 写回并同步目录。手动命名和已被本插件润色过的标题默认保持不变。
- 恢复历史会话、fork、子代理等不会重复建档。标题同步在插件启用期间自动发生。
- `engineering_projects { "action": "sessions" }` 的每行新增 `workspaceMember`：该会话是否真正计入了当前 DSH 工作区的分组；为 `false` 但 `workspace` 有值表示它属于「未分组」，执行一次 `reconcile_sessions` 即可重新挂回。
- 禁用或移除插件会停止自动建档、标题同步和工具，但不会删除已有登记库、工程目录或 Git 仓库；重新启用后继续使用同一个 `registryDir`。

## 安全边界

- 提交前扫描未忽略文件；疑似密钥文件、凭据模式、超出大小限制的文件在暂存前阻断，错误信息不回显密钥内容。
- `github_publish` 默认创建私有仓库；公开仓库需要 `visibility="public"`、`confirmPublic=true` 和 `confirm=true`。这些是调用参数保护，不是人工审批弹窗；公开前请按你的团队流程确认。
- 推送不会 force push、覆盖分叉历史或删除远程内容。GitHub API 回退只处理线性历史，并在远程引用更新成功后才推进本地分支引用。
- GitHub 认证只复用本机已登录的 `gh`，插件不读取 `.credentials.yaml`、环境令牌或系统 keyring。
- 看板 `index.html` 是单文件离线页面，不加载第三方脚本，不发起外部请求；数据内嵌于该文件。
- 资源下载不是自动安装。下载的代码、文档和脚本均是不可信输入。

## 已知限制

- 侧栏管理台需要 DSH Web 的 `slots`、`locale`、`connection` 客户端服务；纯 CLI 或无 Web 前端的 Host 上只有工具与离线看板 `registryDir/index.html` 可用。
- 会话目录命名主要面向 Windows 文件系统规则设计；其他系统未做完整验证。
- GitHub API 传输回退只支持线性历史；签名提交、合并提交或带额外提交头的未推送提交会被拒绝回退，而不会覆盖远程历史。
- GitHub Release 资产的校验路径有单元测试覆盖，实际下载仍取决于目标网络能否访问 GitHub 及其重定向域名。

## 开发与测试

```sh
node --test tests/*.test.mjs
```

也可以在源码目录运行 `npm test`（需要本机有 npm）。测试使用临时目录，不访问真实登记库或 GitHub。发布包可以通过 `npm pack` 检查内容。

## 许可

[MIT](LICENSE) © 2026 GYC-TT
