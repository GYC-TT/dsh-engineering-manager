/*
 * DSH Engineering Manager — client plugin.
 *
 * The sidebar entry opens a root-scoped `main` panel. Data comes from the Host
 * half over the authenticated DSH connection RPC; this file never reads files
 * directly and never renders the offline dashboard's HTML in an iframe.
 */
window.__ModuleLoader__.load({
  id: 'dsh-engineering-manager-gyc',
  factory(require) {
    'use strict';

    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const NS = 'dsh-engineering-manager';
    const RPC_CHANNEL = '/dsh-engineering-manager';
    const PANEL_ID = 'engineering-manager';
    const REFRESH_INTERVAL_MS = 30000;

    const ZH = {
      sidebarLabel: '工程管理器',
      eyebrow: '本地工程治理',
      title: 'DSH 工程管理器',
      subtitle: '把每个会话工程的目录、Git 状态与最近评判收在一个页面。',
      refresh: '刷新',
      refreshing: '正在刷新…',
      loadingTitle: '正在读取工程登记库',
      loadingHint: '通过 DSH 的已认证连接读取本机数据…',
      loadErrorTitle: '无法读取工程登记库',
      loadErrorHint: '请确认工程管理器插件已启用，然后重试。',
      staleWarning: '刷新失败，当前显示上次成功读取的数据。',
      retry: '重试',
      updatedAt: '登记库更新于 {time}',
      statsTotal: '登记工程',
      statsActive: '{count} 个路径有效',
      statsGit: '本地 Git',
      statsGitHint: '已初始化',
      statsRemote: '远程托管',
      statsRemoteHint: '已连接远程',
      statsDownloads: '隔离下载',
      statsDownloadsHint: '累计记录',
      searchPlaceholder: '搜索名称、ID、路径、标签或远程地址…',
      searchLabel: '搜索工程',
      allWorkspaces: '全部工作区',
      allGitStates: '全部 Git 状态',
      gitOn: '已初始化 Git',
      gitOff: '未初始化 Git',
      gitRemote: '已连接远程',
      resultCount: '显示 {shown} / {total} 个工程',
      groupProjectCount: '{count} 个工程',
      ungrouped: '未归类',
      noMatches: '没有匹配的工程。',
      noMatchesHint: '试试清空搜索或切换筛选条件。',
      emptyTitle: '登记库中还没有工程。',
      emptyHint: '新会话或登记工程后会显示在这里。',
      clearFilters: '清空筛选',
      badgeGitOn: 'Git 已初始化',
      badgeGitOff: '未初始化 Git',
      badgeRemote: '已连接远程',
      badgeMissing: '目录缺失',
      noGit: '尚未建立版本历史',
      noDescription: '暂无说明',
      enterProject: '工程入口',
      enteringProject: '正在打开…',
      enterProjectHint: '在文件管理器中打开工程文件夹，查看工程内容与成果',
      missingProjectNoOpen: '工程目录不存在，无法进入。',
      openProjectUnavailable: '当前 DSH 环境不支持在桌面上打开文件夹。',
      openProjectFailed: '无法打开：{message}',
      openProjectTimeout: '打开超时。',
      projectOpened: '已在文件管理器中打开工程文件夹：{title}',
      outcomeOpened: '已打开：{label}',
      coreTitle: '核心内容与成果',
      outcomesTitle: '核心成果链接',
      outcomesEmpty: '该工程暂未登记核心成果链接，可通过「工程入口」查看完整文件夹。',
      noDetail: '暂无核心内容说明。',
      hiddenUnnamedNote: '已隐藏 {count} 个未命名占位工程：新会话会先建立临时目录，DSH 生成内容标题后会自动命名并显示为正式卡片。',
      emptyOnlyUnnamed: '当前仅有未命名的占位工程，会话生成内容标题后会显示在这里。',
      viewDetails: '工程详情',
      copyPath: '复制路径',
      copied: '已复制',
      copyFailed: '复制失败',
      assessmentPill: '评判 {score}/100',
      back: '返回工程列表',
      detailEyebrow: '工程详情',
      overviewTitle: '概览',
      pathLabel: '工程目录',
      workspaceLabel: '工作区',
      kindLabel: '类型',
      registeredAt: '登记时间',
      updatedAtLabel: '最近更新',
      sessionIds: '关联会话',
      noSessions: '暂无关联会话',
      needLabel: '资源评估',
      gitTitle: 'Git 与 GitHub',
      branchLabel: '分支',
      workingTree: '工作区',
      workingTreeClean: '干净',
      workingTreeDirty: '有未提交改动',
      lastCommit: '最近提交',
      remoteLabel: '远程 origin',
      noRemote: '未配置（仅本地）',
      syncLabel: '同步状态',
      syncAheadBehind: '领先 {ahead} / 落后 {behind}',
      commitCount: '提交数',
      changeCounts: '暂存 {staged} · 未暂存 {unstaged} · 未跟踪 {untracked}',
      gitEmpty: '该工程还没有初始化 Git。可在会话中调用 engineering_git 的 assess 获取评估与建议。',
      assessmentTitle: '最近 Git / GitHub 评判',
      assessmentEmpty: '还没有进行 Git/GitHub 评判。可在会话中调用 engineering_git 的 assess。',
      gitVerdictLabel: 'Git 结论',
      githubAdviceLabel: 'GitHub 建议',
      assessedAtLabel: '评估时间',
      reasonsTitle: '评估依据',
      cautionsTitle: '风险与注意事项',
      breakdownTitle: '评分拆分',
      nextStepsTitle: '下一步',
      scoreOutOf: '/100',
      downloadsTitle: '隔离下载记录',
      downloadsEmpty: '这个工程暂无隔离下载记录。',
      downloadApplied: '已应用 {count} 个文件',
      downloadQuarantined: '仍在隔离区',
      downloadEntries: '{count} 个文件',
      footerSource: '本地登记库：{path}',
      footerLocal: '仅通过当前 DSH 会话的已认证连接读取',
      missingWarning: '登记的工程目录当前不存在。',
      noKind: '未分类',
    };

    const EN = {
      sidebarLabel: 'Engineering Manager',
      eyebrow: 'LOCAL ENGINEERING REGISTRY',
      title: 'DSH Engineering Manager',
      subtitle: 'Projects, Git state, and recent assessments for every session, in one place.',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      loadingTitle: 'Reading the engineering registry',
      loadingHint: 'Fetching local data over the authenticated DSH connection…',
      loadErrorTitle: 'Could not read the engineering registry',
      loadErrorHint: 'Confirm the Engineering Manager plugin is enabled, then try again.',
      staleWarning: 'Refresh failed. Showing the last successfully loaded data.',
      retry: 'Retry',
      updatedAt: 'Registry updated {time}',
      statsTotal: 'Projects',
      statsActive: '{count} valid paths',
      statsGit: 'Local Git',
      statsGitHint: 'initialized',
      statsRemote: 'Remotes',
      statsRemoteHint: 'GitHub-connected',
      statsDownloads: 'Quarantined downloads',
      statsDownloadsHint: 'all-time records',
      searchPlaceholder: 'Search name, ID, path, tag, or remote URL…',
      searchLabel: 'Search projects',
      allWorkspaces: 'All workspaces',
      allGitStates: 'All Git states',
      gitOn: 'Git initialized',
      gitOff: 'Not initialized',
      gitRemote: 'Has remote',
      resultCount: 'Showing {shown} of {total} projects',
      groupProjectCount: '{count} projects',
      ungrouped: 'Uncategorized',
      noMatches: 'No matching projects.',
      noMatchesHint: 'Try clearing the search or changing the filters.',
      emptyTitle: 'No projects in the registry yet.',
      emptyHint: 'New sessions and registered projects will appear here.',
      clearFilters: 'Clear filters',
      badgeGitOn: 'Git initialized',
      badgeGitOff: 'No Git',
      badgeRemote: 'Remote linked',
      badgeMissing: 'Folder missing',
      noGit: 'No version history yet',
      noDescription: 'No description',
      enterProject: 'Project entry',
      enteringProject: 'Opening…',
      enterProjectHint: 'Open the project folder in the file manager to view its contents and deliverables',
      missingProjectNoOpen: 'The project folder does not exist and cannot be opened.',
      openProjectUnavailable: 'This DSH host cannot open folders on the desktop.',
      openProjectFailed: 'Could not open: {message}',
      openProjectTimeout: 'Opening timed out.',
      projectOpened: 'Opened the project folder in the file manager: {title}',
      outcomeOpened: 'Opened: {label}',
      coreTitle: 'Core content & outcomes',
      outcomesTitle: 'Key outcome links',
      outcomesEmpty: 'No key outcome links are registered yet. Use Project entry to browse the full project folder.',
      noDetail: 'No core content description yet.',
      hiddenUnnamedNote: 'Hidden {count} unnamed placeholder project(s): a new session first gets a temporary folder, then becomes a normal card when DSH generates its content title.',
      emptyOnlyUnnamed: 'Only unnamed placeholder projects exist right now. They will appear here after DSH generates their content titles.',
      viewDetails: 'Project details',
      copyPath: 'Copy path',
      copied: 'Copied',
      copyFailed: 'Copy failed',
      assessmentPill: 'Score {score}/100',
      back: 'Back to projects',
      detailEyebrow: 'PROJECT DETAILS',
      overviewTitle: 'Overview',
      pathLabel: 'Project folder',
      workspaceLabel: 'Workspace',
      kindLabel: 'Kind',
      registeredAt: 'Registered',
      updatedAtLabel: 'Last updated',
      sessionIds: 'Sessions',
      noSessions: 'No linked sessions',
      needLabel: 'Resource review',
      gitTitle: 'Git & GitHub',
      branchLabel: 'Branch',
      workingTree: 'Working tree',
      workingTreeClean: 'Clean',
      workingTreeDirty: 'Uncommitted changes',
      lastCommit: 'Latest commit',
      remoteLabel: 'Remote origin',
      noRemote: 'Not configured (local only)',
      syncLabel: 'Sync state',
      syncAheadBehind: '{ahead} ahead / {behind} behind',
      commitCount: 'Commits',
      changeCounts: '{staged} staged · {unstaged} unstaged · {untracked} untracked',
      gitEmpty: 'Git has not been initialized for this project. Ask the agent to run engineering_git assess for guidance.',
      assessmentTitle: 'Latest Git / GitHub assessment',
      assessmentEmpty: 'No Git/GitHub assessment yet. Ask the agent to run engineering_git assess.',
      gitVerdictLabel: 'Git verdict',
      githubAdviceLabel: 'GitHub advice',
      assessedAtLabel: 'Assessed',
      reasonsTitle: 'Why this score',
      cautionsTitle: 'Risks and cautions',
      breakdownTitle: 'Score breakdown',
      nextStepsTitle: 'Next steps',
      scoreOutOf: '/100',
      downloadsTitle: 'Quarantined downloads',
      downloadsEmpty: 'No quarantined downloads for this project.',
      downloadApplied: '{count} file(s) applied',
      downloadQuarantined: 'Still in quarantine',
      downloadEntries: '{count} files',
      footerSource: 'Local registry: {path}',
      footerLocal: 'Read over the current DSH session’s authenticated connection',
      missingWarning: 'The registered project folder does not exist.',
      noKind: 'Unclassified',
    };

    function getService(ctx, name) {
      try {
        if (typeof ctx.get === 'function') return ctx.get(name);
      } catch {}
      return ctx ? ctx[name] : undefined;
    }

    function langOf(locale) {
      let active;
      try { active = locale && typeof locale.getSnapshot === 'function' ? locale.getSnapshot().active : undefined; } catch {}
      return /^en(?:[-_]|$)/i.test(String(active || '')) ? 'en' : 'zh';
    }

    function translate(locale, key, vars) {
      let template = '';
      try {
        if (locale && typeof locale.bind === 'function') {
          const value = locale.bind(NS)(key);
          if (typeof value === 'string' && value !== key) template = value;
        }
      } catch {}
      if (!template) template = (langOf(locale) === 'en' ? EN : ZH)[key] || ZH[key] || key;
      if (!vars) return template;
      return template.replace(/\{(\w+)\}/g, (match, name) => (vars[name] === undefined || vars[name] === null ? match : String(vars[name])));
    }

    function formatDate(value, lang) {
      if (!value) return '—';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      try {
        return date.toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN', {
          year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
        });
      } catch {
        return String(value);
      }
    }

    async function copyToClipboard(value) {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        return;
      }
      if (typeof document === 'undefined') throw new Error('clipboard unavailable');
      const area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } finally { area.remove(); }
      if (!ok) throw new Error('copy failed');
    }

    async function openDesktopPath(ctx, targetPath, timeoutMs = 15000) {
      const remote = getService(ctx, 'remote');
      const desktopFiles = remote && remote.desktopFiles;
      if (!desktopFiles || typeof desktopFiles.open !== 'function') {
        const unavailable = new Error('desktopFiles.open is unavailable');
        unavailable.code = 'desktop-unavailable';
        throw unavailable;
      }
      const controller = new AbortController();
      let timer = null;
      if (timeoutMs > 0) timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const result = await desktopFiles.open({ path: targetPath }, controller.signal);
        if (!result || result.ok !== true) {
          const failure = result && result.error;
          const message = failure && (failure.message || failure.code)
            ? (failure.message || failure.code)
            : 'desktopFiles.open failed';
          const error = new Error(message);
          error.code = 'desktop-open-failed';
          throw error;
        }
        return result.value;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function useLocaleRevision(locale) {
      const [, setTick] = useState(0);
      useEffect(() => {
        if (!locale || typeof locale.subscribe !== 'function') return undefined;
        let disposed = false;
        const off = locale.subscribe(() => { if (!disposed) setTick((value) => value + 1); });
        return () => { disposed = true; if (typeof off === 'function') off(); };
      }, [locale]);
    }

    function useDashboard(ctx) {
      const [snapshot, setSnapshot] = useState(null);
      const [error, setError] = useState('');
      const [refreshing, setRefreshing] = useState(true);
      const requestSeq = useRef(0);
      const mounted = useRef(true);

      const load = useCallback(async (quiet) => {
        const seq = ++requestSeq.current;
        if (!quiet) setRefreshing(true);
        try {
          const connection = getService(ctx, 'connection');
          if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
            throw new Error('DSH connection RPC is unavailable');
          }
          const result = await connection.rpc.call(RPC_CHANNEL, 'snapshot', {}, undefined);
          if (seq !== requestSeq.current || !mounted.current) return;
          if (!result || result.ok !== true) {
            const detail = result && result.error && result.error.message ? result.error.message : 'snapshot RPC failed';
            throw new Error(detail);
          }
          setSnapshot(result.value || null);
          setError('');
        } catch (err) {
          if (seq === requestSeq.current && mounted.current) setError(err && err.message ? err.message : String(err));
        } finally {
          if (seq === requestSeq.current && mounted.current) setRefreshing(false);
        }
      }, [ctx]);

      useEffect(() => {
        mounted.current = true;
        load(false);
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          load(true);
        }, REFRESH_INTERVAL_MS);
        const onVisibility = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') load(true);
        };
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
        return () => {
          mounted.current = false;
          requestSeq.current += 1;
          clearInterval(timer);
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
        };
      }, [load]);

      return { snapshot, error, refreshing, refresh: () => load(false) };
    }

    function SidebarGlyph(props) {
      const size = Number(props && props.size) || 16;
      const active = Boolean(props && props.active);
      return h('svg', {
        className: 'dem-sidebar-glyph', width: size, height: size, viewBox: '0 0 24 24',
        fill: 'none', 'aria-hidden': 'true', focusable: 'false',
      },
        h('path', {
          d: 'M3.2 7.45C3.2 6.4 4.05 5.55 5.1 5.55H8.7C9.36 5.55 9.98 5.9 10.32 6.46L11.3 8.05H18.9C19.95 8.05 20.8 8.9 20.8 9.95V17.05C20.8 18.1 19.95 18.95 18.9 18.95H5.1C4.05 18.95 3.2 18.1 3.2 17.05V7.45Z',
          fill: 'currentColor', fillOpacity: active ? 0.15 : 0.04, stroke: 'currentColor', strokeWidth: 1.55, strokeLinejoin: 'round',
        }),
        h('path', { d: 'M12 10.15V13.1M12 13.1L8.9 15.1M12 13.1L15.1 15.1', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('circle', { cx: 12, cy: 9.35, r: 1.55, fill: 'currentColor' }),
        h('circle', { cx: 8.4, cy: 15.65, r: 1.4, fill: 'currentColor' }),
        h('circle', { cx: 15.6, cy: 15.65, r: 1.4, fill: 'currentColor' })
      );
    }

    function RefreshGlyph(props) {
      return h('svg', {
        className: 'dem-refresh-glyph' + (props && props.spinning ? ' is-spinning' : ''),
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true', focusable: 'false',
      },
        h('path', { d: 'M20 11a8 8 0 0 0-14.6-3.6L4 9', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { d: 'M4 4v5h5M4 13a8 8 0 0 0 14.6 3.6L20 15', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { d: 'M20 20v-5h-5', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' })
      );
    }

    function SearchGlyph() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('circle', { cx: 10.8, cy: 10.8, r: 6.6, stroke: 'currentColor', strokeWidth: 1.7 }),
        h('path', { d: 'M15.7 15.7 20.4 20.4', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' })
      );
    }

    function Badge(props) {
      const tone = props.tone && props.tone !== 'neutral' ? ' dem-badge--' + props.tone : '';
      return h('span', { className: 'dem-badge' + tone }, props.children);
    }

    function StatCard(props) {
      return h('div', { className: 'dem-stat' },
        h('div', { className: 'dem-stat__value' }, String(props.value)),
        h('div', { className: 'dem-stat__label' }, props.label),
        props.hint ? h('div', { className: 'dem-stat__hint' }, props.hint) : null
      );
    }

    function InfoRow(props) {
      return h('div', { className: 'dem-kv' },
        h('div', { className: 'dem-kv__label' }, props.label),
        h('div', { className: 'dem-kv__value' }, props.children)
      );
    }

    function gitSummary(project, t) {
      const git = project.git || {};
      if (!git.initialized) return t('noGit');
      const parts = [t('branchLabel') + ' ' + (git.branch || '—')];
      if (git.clean === true) parts.push(t('workingTreeClean'));
      else if (git.clean === false) parts.push(t('workingTreeDirty'));
      if (git.head && git.head.subject) parts.push(git.head.subject);
      return parts.join(' · ');
    }

    function ProjectCard(props) {
      const project = props.project;
      const t = props.t;
      const git = project.git || {};
      const assessment = project.assessment;
      const tags = (project.tags || []).slice(0, 4);
      const moreTags = Math.max(0, (project.tags || []).length - tags.length);
      return h('article', { className: 'dem-card' + (project.missing ? ' dem-card--missing' : '') },
        h('div', { className: 'dem-card__top' },
          h('div', { className: 'dem-card__heading' },
            h('h2', { className: 'dem-card__title' }, project.title || project.id),
            h('span', { className: 'dem-card__id' }, project.id)
          ),
          h('div', { className: 'dem-badges' },
            h(Badge, { tone: git.initialized ? 'success' : 'neutral' }, t(git.initialized ? 'badgeGitOn' : 'badgeGitOff')),
            git.remoteUrl ? h(Badge, { tone: 'info' }, t('badgeRemote')) : null,
            project.missing ? h(Badge, { tone: 'danger' }, t('badgeMissing')) : null
          )
        ),
        project.description ? h('p', { className: 'dem-card__desc' }, project.description) : null,
        h('div', { className: 'dem-tags' },
          project.kind ? h(Badge, { tone: 'neutral' }, project.kind) : null,
          tags.map((tag) => h(Badge, { key: 'tag-' + tag, tone: 'outline' }, tag)),
          moreTags > 0 ? h(Badge, { tone: 'outline' }, '+' + moreTags) : null
        ),
        h('div', { className: 'dem-path' }, h('code', { title: project.path }, project.path || '—')),
        h('div', { className: 'dem-card__meta' },
          h('span', { className: 'dem-card__git' }, gitSummary(project, t)),
          assessment ? h(Badge, { tone: 'accent' }, t('assessmentPill', { score: assessment.git.score })) : null
        ),
        h('div', { className: 'dem-card__actions' },
          h('button', { type: 'button', className: 'dem-btn dem-btn--primary', onClick: () => props.onOpen(project.id) }, t('viewDetails'))
        )
      );
    }

    function Factor(props) {
      const factor = props.factor;
      const max = Number(factor.max) || 0;
      const points = Number(factor.points) || 0;
      const percent = max > 0 ? Math.max(0, Math.min(100, Math.round((points / max) * 100))) : 0;
      return h('div', { className: 'dem-factor' },
        h('div', { className: 'dem-factor__top' },
          h('span', { className: 'dem-factor__label' }, factor.label),
          h('span', { className: 'dem-factor__points' }, points + '/' + max)
        ),
        h('div', {
          className: 'dem-factor__bar', role: 'progressbar', 'aria-label': factor.label,
          'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': points,
        }, h('div', { className: 'dem-factor__fill', style: { width: percent + '%' } })),
        factor.evidence ? h('div', { className: 'dem-factor__evidence' }, factor.evidence) : null
      );
    }

    function DownloadRow(props) {
      const download = props.download;
      const t = props.t;
      const applied = download.appliedCount > 0;
      return h('div', { className: 'dem-download' },
        h('div', { className: 'dem-download__main' },
          h('span', { className: 'dem-download__repo' }, download.repo || '—'),
          h('span', { className: 'dem-muted' }, download.kind + ' · ' + ((download.ref || '—').slice(0, 12))),
          download.entryCount ? h('span', { className: 'dem-muted' }, t('downloadEntries', { count: download.entryCount })) : null
        ),
        h('div', { className: 'dem-download__meta' },
          h('span', { className: 'dem-muted' }, formatDate(download.createdAt, props.lang)),
          h(Badge, { tone: applied ? 'success' : 'neutral' }, applied ? t('downloadApplied', { count: download.appliedCount }) : t('downloadQuarantined'))
        )
      );
    }

    function DetailView(props) {
      const { project, t, lang } = props;
      const git = project.git || {};
      const assessment = project.assessment;
      const downloads = (props.snapshot.downloads || []).filter((download) => download.projectId === project.id);
      const tags = project.tags || [];
      const copyLabel = props.copiedPath === project.path ? t('copied') : t('copyPath');
      const entryBusy = props.openingKey === 'entry:' + project.id;
      const detailText = project.detail || project.description || t('noDetail');
      const outcomes = Array.isArray(project.outcomes) ? project.outcomes : [];

      const overview = h('section', { className: 'dem-section' },
        h('h3', { className: 'dem-section__title' }, t('overviewTitle')),
        h(InfoRow, { label: t('pathLabel') },
          h('div', { className: 'dem-inline-copy' },
            h('code', { className: 'dem-code-inline' }, project.path || '—'),
            h('button', { type: 'button', className: 'dem-btn dem-btn--small', onClick: () => props.onCopy(project.path) }, copyLabel)
          )
        ),
        h(InfoRow, { label: t('workspaceLabel') }, project.workspaceName || '—'),
        h(InfoRow, { label: t('kindLabel') }, project.kind || t('noKind')),
        h(InfoRow, { label: t('registeredAt') }, formatDate(project.createdAt, lang)),
        h(InfoRow, { label: t('updatedAtLabel') }, formatDate(project.updatedAt, lang)),
        h(InfoRow, { label: t('sessionIds') },
          project.sessionIds && project.sessionIds.length
            ? h('div', { className: 'dem-session-list' }, project.sessionIds.map((id) => h('code', { key: id, className: 'dem-code-inline' }, id)))
            : t('noSessions')
        ),
        project.need ? h(InfoRow, { label: t('needLabel') }, project.need.label || '—') : null
      );

      const coreSection = h('section', { className: 'dem-section dem-section--wide dem-core' },
        h('h3', { className: 'dem-section__title' }, t('coreTitle')),
        h('p', { className: 'dem-core__text' }, detailText),
        outcomes.length
          ? h('div', { className: 'dem-outcomes' },
              h('h4', { className: 'dem-subheading' }, t('outcomesTitle')),
              h('div', { className: 'dem-outcome-list' }, outcomes.map((outcome, index) => {
                if (outcome.url) {
                  return h('a', {
                    key: 'url-' + index, className: 'dem-outcome', href: outcome.url, target: '_blank', rel: 'noopener noreferrer', title: outcome.url,
                  },
                    h('span', { className: 'dem-outcome__label' }, outcome.label),
                    h('span', { className: 'dem-outcome__arrow', 'aria-hidden': 'true' }, '↗')
                  );
                }
                const key = 'outcome:' + project.id + ':' + index;
                const busy = props.openingKey === key;
                return h('button', {
                  key: key, type: 'button', className: 'dem-outcome',
                  onClick: () => props.onOpenOutcome(project, outcome, index),
                  disabled: busy, title: outcome.relativePath || outcome.path || '',
                  'aria-busy': busy ? 'true' : undefined,
                },
                  h('span', { className: 'dem-outcome__label' }, busy ? t('enteringProject') : outcome.label),
                  h('span', { className: 'dem-outcome__arrow', 'aria-hidden': 'true' }, '↗')
                );
              }))
            )
          : h('p', { className: 'dem-empty-copy dem-core__empty' }, t('outcomesEmpty'))
      );

      const gitContent = git.initialized
        ? h(React.Fragment, null,
            h(InfoRow, { label: t('branchLabel') }, git.branch || '—'),
            h(InfoRow, { label: t('workingTree') },
              h('span', { className: git.clean === false ? 'dem-state-text dem-state-text--warn' : 'dem-state-text dem-state-text--ok' },
                git.clean === false ? t('workingTreeDirty') : t('workingTreeClean')
              )
            ),
            h(InfoRow, { label: t('lastCommit') },
              git.head
                ? h('div', { className: 'dem-commit' },
                    h('code', { className: 'dem-code-inline' }, git.head.shortHash || '—'),
                    h('span', null, git.head.subject || ''),
                    git.head.date ? h('span', { className: 'dem-muted' }, ' · ' + formatDate(git.head.date, lang)) : null
                  )
                : '—'
            ),
            h(InfoRow, { label: t('remoteLabel') },
              git.remoteUrl
                ? h('a', { className: 'dem-link', href: git.remoteUrl, target: '_blank', rel: 'noopener noreferrer' }, git.remoteUrl)
                : t('noRemote')
            ),
            git.upstream ? h(InfoRow, { label: t('syncLabel') }, t('syncAheadBehind', { ahead: git.ahead, behind: git.behind }) + ' · ' + (git.upstream || '')) : null,
            h(InfoRow, { label: t('commitCount') }, String(git.commitCount || 0)),
            git.clean === false ? h(InfoRow, { label: t('workingTree') }, t('changeCounts', { staged: git.staged || 0, unstaged: git.unstaged || 0, untracked: git.untracked || 0 })) : null
          )
        : h('p', { className: 'dem-empty-copy' }, t('gitEmpty'));

      const gitSection = h('section', { className: 'dem-section' },
        h('h3', { className: 'dem-section__title' }, t('gitTitle')),
        gitContent
      );

      const breakdown = assessment && assessment.git.breakdown && assessment.git.breakdown.length
        ? h('div', { className: 'dem-breakdown' }, assessment.git.breakdown.map((factor, index) => h(Factor, { key: factor.key || index, factor: factor })))
        : null;

      const assessmentSection = h('section', { className: 'dem-section dem-section--wide' },
        h('div', { className: 'dem-section__head' },
          h('h3', { className: 'dem-section__title' }, t('assessmentTitle')),
          assessment ? h('span', { className: 'dem-muted dem-small' }, t('assessedAtLabel') + ' · ' + formatDate(assessment.createdAt, lang)) : null
        ),
        assessment
          ? h(React.Fragment, null,
              h('div', { className: 'dem-score-row' },
                h('div', { className: 'dem-score', 'aria-label': assessment.git.label + ' ' + assessment.git.score + t('scoreOutOf') },
                  String(assessment.git.score || 0), h('small', null, t('scoreOutOf'))
                ),
                h('div', { className: 'dem-verdict' },
                  h('div', { className: 'dem-verdict__label' }, assessment.git.label || '—'),
                  h('div', { className: 'dem-muted dem-small' }, t('githubAdviceLabel') + ' · ' + (assessment.github && assessment.github.label ? assessment.github.label : '—'))
                )
              ),
              assessment.git.reasons && assessment.git.reasons.length
                ? h(React.Fragment, null,
                    h('h4', { className: 'dem-subheading' }, t('reasonsTitle')),
                    h('ul', { className: 'dem-list' }, assessment.git.reasons.map((reason, index) => h('li', { key: index }, reason)))
                  )
                : null,
              assessment.git.cautions && assessment.git.cautions.length
                ? h('div', { className: 'dem-callout' },
                    h('h4', { className: 'dem-subheading' }, t('cautionsTitle')),
                    h('ul', { className: 'dem-list' }, assessment.git.cautions.map((reason, index) => h('li', { key: index }, reason)))
                  )
                : null,
              breakdown ? h(React.Fragment, null, h('h4', { className: 'dem-subheading' }, t('breakdownTitle')), breakdown) : null,
              assessment.nextSteps && assessment.nextSteps.length
                ? h(React.Fragment, null,
                    h('h4', { className: 'dem-subheading' }, t('nextStepsTitle')),
                    h('ul', { className: 'dem-list' }, assessment.nextSteps.map((reason, index) => h('li', { key: index }, reason)))
                  )
                : null
            )
          : h('p', { className: 'dem-empty-copy' }, t('assessmentEmpty'))
      );

      const downloadsSection = h('section', { className: 'dem-section dem-section--wide' },
        h('h3', { className: 'dem-section__title' }, t('downloadsTitle')),
        downloads.length
          ? h('div', { className: 'dem-downloads' }, downloads.map((download) => h(DownloadRow, { key: download.id, download: download, t: t, lang: lang })))
          : h('p', { className: 'dem-empty-copy' }, t('downloadsEmpty'))
      );

      return h('div', { className: 'dem-detail' },
        h('button', { type: 'button', className: 'dem-btn dem-back', onClick: props.onBack }, '← ' + t('back')),
        h('section', { className: 'dem-detail-hero' },
          h('div', { className: 'dem-eyebrow' }, t('detailEyebrow')),
          h('h2', { className: 'dem-detail-title' }, project.title || project.id),
          h('div', { className: 'dem-detail-meta' },
            h('span', { className: 'dem-card__id' }, project.id),
            h('div', { className: 'dem-badges' },
              h(Badge, { tone: git.initialized ? 'success' : 'neutral' }, t(git.initialized ? 'badgeGitOn' : 'badgeGitOff')),
              git.remoteUrl ? h(Badge, { tone: 'info' }, t('badgeRemote')) : null,
              project.missing ? h(Badge, { tone: 'danger' }, t('badgeMissing')) : null
            )
          ),
          project.description ? h('p', { className: 'dem-detail-desc' }, project.description) : null,
          h('div', { className: 'dem-tags' },
            project.workspaceName ? h(Badge, { tone: 'accent' }, project.workspaceName) : null,
            project.kind ? h(Badge, { tone: 'neutral' }, project.kind) : null,
            tags.map((tag) => h(Badge, { key: tag, tone: 'outline' }, tag))
          ),
          h('div', { className: 'dem-detail-actions' },
            h('button', {
              type: 'button', className: 'dem-btn dem-btn--primary',
              onClick: () => props.onEnterProject(project),
              disabled: Boolean(project.missing) || entryBusy,
              title: project.missing ? t('missingProjectNoOpen') : t('enterProjectHint'),
              'aria-busy': entryBusy ? 'true' : undefined,
            }, entryBusy ? t('enteringProject') : t('enterProject'))
          )
        ),
        project.missing ? h('div', { className: 'dem-banner', role: 'status' }, t('missingWarning')) : null,
        coreSection,
        h('div', { className: 'dem-detail-grid' }, overview, gitSection),
        assessmentSection,
        downloadsSection
      );
    }

    function EngineeringManagerView(props) {
      const { ctx, t, locale } = props;
      useLocaleRevision(locale);
      const lang = langOf(locale);
      const { snapshot, error, refreshing, refresh } = useDashboard(ctx);
      const [query, setQuery] = useState('');
      const [workspace, setWorkspace] = useState('all');
      const [gitFilter, setGitFilter] = useState('all');
      const [selectedId, setSelectedId] = useState(null);
      const [copiedPath, setCopiedPath] = useState('');
      const [openingKey, setOpeningKey] = useState(null);
      const [notice, setNotice] = useState(null);
      const copyTimer = useRef(null);
      const rootRef = useRef(null);

      useEffect(() => {
        if (!snapshot) return;
        if (workspace !== 'all' && !(snapshot.projects || []).some((project) => project.workspaceName === workspace)) setWorkspace('all');
      }, [snapshot, workspace]);

      useEffect(() => {
        if (selectedId && snapshot && !(snapshot.projects || []).some((project) => project.id === selectedId)) setSelectedId(null);
      }, [snapshot, selectedId]);

      useEffect(() => {
        if (rootRef.current) rootRef.current.scrollTop = 0;
      }, [selectedId]);

      useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);

      const workspaces = useMemo(() => {
        if (!snapshot) return [];
        const found = new Set();
        for (const project of snapshot.projects || []) if (project.workspaceName) found.add(project.workspaceName);
        return Array.from(found).sort((a, b) => String(a).localeCompare(String(b), lang === 'en' ? 'en' : 'zh-CN'));
      }, [snapshot, lang]);

      const filtered = useMemo(() => {
        if (!snapshot) return [];
        const q = query.trim().toLowerCase();
        return (snapshot.projects || []).filter((project) => {
          if (workspace !== 'all' && (project.workspaceName || '') !== workspace) return false;
          const git = project.git || {};
          if (gitFilter === 'git' && !git.initialized) return false;
          if (gitFilter === 'none' && git.initialized) return false;
          if (gitFilter === 'remote' && !git.remoteUrl) return false;
          if (q) {
            const haystack = [project.id, project.title, project.path, project.kind, project.description, project.detail, (project.outcomes || []).map((outcome) => outcome.label).join(' '), project.workspaceName, (project.tags || []).join(' '), git.remoteUrl].filter(Boolean).join(' ').toLowerCase();
            if (!haystack.includes(q)) return false;
          }
          return true;
        });
      }, [snapshot, query, workspace, gitFilter]);

      const groupedProjects = useMemo(() => {
        const buckets = new Map();
        for (const project of filtered) {
          const key = project.workspaceName || '__ungrouped__';
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(project);
        }
        const compare = (a, b) => {
          if (a === '__ungrouped__') return 1;
          if (b === '__ungrouped__') return -1;
          return String(a).localeCompare(String(b), lang === 'en' ? 'en' : 'zh-CN');
        };
        return Array.from(buckets.keys()).sort(compare).map((key) => ({
          key,
          label: key === '__ungrouped__' ? t('ungrouped') : key,
          projects: buckets.get(key),
        }));
      }, [filtered, lang, t]);

      const handleCopy = useCallback((value) => {
        if (!value) return;
        copyToClipboard(value).then(() => {
          setCopiedPath(value);
          if (copyTimer.current) clearTimeout(copyTimer.current);
          copyTimer.current = setTimeout(() => setCopiedPath(''), 1600);
        }).catch(() => {});
      }, []);

      const openDesktopTarget = useCallback(async (key, targetPath, successText) => {
        if (!targetPath) return;
        setOpeningKey(key);
        setNotice(null);
        try {
          await openDesktopPath(ctx, targetPath);
          setNotice({ type: 'success', text: successText });
        } catch (err) {
          const unavailable = err && err.code === 'desktop-unavailable';
          const timedOut = err && err.name === 'AbortError';
          const message = unavailable
            ? t('openProjectUnavailable')
            : timedOut
              ? t('openProjectTimeout')
              : t('openProjectFailed', { message: err && err.message ? err.message : String(err) });
          setNotice({ type: 'error', text: message });
        } finally {
          setOpeningKey((current) => (current === key ? null : current));
        }
      }, [ctx, t]);

      const handleEnterProject = useCallback(async (project) => {
        if (!project || !project.path) return;
        if (project.missing) {
          setNotice({ type: 'error', text: t('missingProjectNoOpen') });
          return;
        }
        await openDesktopTarget('entry:' + project.id, project.path, t('projectOpened', { title: project.title || project.id }));
      }, [openDesktopTarget, t]);

      const handleOpenOutcome = useCallback(async (project, outcome, index) => {
        if (!project || !outcome || !outcome.path) return;
        await openDesktopTarget('outcome:' + project.id + ':' + index, outcome.path, t('outcomeOpened', { label: outcome.label || outcome.relativePath || '' }));
      }, [openDesktopTarget, t]);

      const selectedProject = snapshot && selectedId ? (snapshot.projects || []).find((project) => project.id === selectedId) : null;

      const header = h('header', { className: 'dem-header' },
        h('div', { className: 'dem-header__copy' },
          h('div', { className: 'dem-eyebrow' }, t('eyebrow')),
          h('h1', { className: 'dem-title' }, t('title')),
          h('p', { className: 'dem-subtitle' }, t('subtitle'))
        ),
        h('div', { className: 'dem-header__actions' },
          snapshot ? h('span', { className: 'dem-updated' },
            h('span', { className: 'dem-updated__dot', 'aria-hidden': 'true' }),
            t('updatedAt', { time: formatDate(snapshot.updatedAt, lang) })
          ) : null,
          h('button', {
            type: 'button', className: 'dem-btn dem-btn--primary', onClick: refresh, disabled: refreshing,
          }, h(RefreshGlyph, { spinning: refreshing }), h('span', null, refreshing ? t('refreshing') : t('refresh')))
        )
      );

      let content;
      if (!snapshot) {
        if (error) {
          content = h('div', { className: 'dem-state dem-state--error', role: 'alert' },
            h('div', { className: 'dem-state__glyph', 'aria-hidden': 'true' }, '!'),
            h('h2', { className: 'dem-state__title' }, t('loadErrorTitle')),
            h('p', { className: 'dem-state__text' }, t('loadErrorHint')),
            h('code', { className: 'dem-state__detail' }, error),
            h('button', { type: 'button', className: 'dem-btn dem-btn--primary', onClick: refresh }, t('retry'))
          );
        } else {
          content = h('div', { className: 'dem-state', role: 'status', 'aria-live': 'polite' },
            h('span', { className: 'dem-spinner', 'aria-hidden': 'true' }),
            h('h2', { className: 'dem-state__title' }, t('loadingTitle')),
            h('p', { className: 'dem-state__text' }, t('loadingHint'))
          );
        }
      } else if (selectedProject) {
        content = h(DetailView, {
          project: selectedProject, snapshot: snapshot, t: t, lang: lang,
          onBack: () => setSelectedId(null), onCopy: handleCopy, copiedPath: copiedPath,
          onEnterProject: handleEnterProject, onOpenOutcome: handleOpenOutcome, openingKey: openingKey,
        });
      } else {
        const stats = snapshot.stats || {};
        const hiddenUnnamed = Number(stats.hiddenUnnamed) || 0;
        const hasVisibleProjects = (snapshot.projects || []).length > 0;
        const emptyTitleKey = hasVisibleProjects ? 'noMatches' : (hiddenUnnamed > 0 ? 'emptyOnlyUnnamed' : 'emptyTitle');
        const emptyHintKey = hasVisibleProjects ? 'noMatchesHint' : 'emptyHint';
        const list = groupedProjects.length
          ? h('div', { className: 'dem-workspace-list' }, groupedProjects.map((group, index) => {
              const headingId = 'dem-workspace-heading-' + index;
              return h('section', {
                key: group.key,
                className: 'dem-workspace-group',
                'aria-labelledby': headingId,
              },
                h('div', { className: 'dem-workspace-head' },
                  h('h2', { id: headingId, className: 'dem-workspace-title' }, group.label),
                  h('span', { className: 'dem-workspace-count' }, t('groupProjectCount', { count: group.projects.length }))
                ),
                h('div', { className: 'dem-grid' }, group.projects.map((project) => h(ProjectCard, {
                  key: project.id, project: project, t: t, onOpen: setSelectedId,
                })))
              );
            }))
          : h('div', { className: 'dem-empty' },
              h('h3', { className: 'dem-empty__title' }, t(emptyTitleKey)),
              h('p', { className: 'dem-empty__text' }, t(emptyHintKey))
            );
        const hasFilter = query.trim() !== '' || workspace !== 'all' || gitFilter !== 'all';
        content = h('div', { className: 'dem-list-view' },
          h('div', { className: 'dem-stats' },
            h(StatCard, { label: t('statsTotal'), value: stats.total || 0, hint: t('statsActive', { count: stats.active || 0 }) }),
            h(StatCard, { label: t('statsGit'), value: stats.git || 0, hint: t('statsGitHint') }),
            h(StatCard, { label: t('statsRemote'), value: stats.remote || 0, hint: t('statsRemoteHint') }),
            h(StatCard, { label: t('statsDownloads'), value: stats.downloads || 0, hint: t('statsDownloadsHint') })
          ),
          h('div', { className: 'dem-toolbar', role: 'search' },
            h('div', { className: 'dem-search' },
              h(SearchGlyph),
              h('input', {
                type: 'search', className: 'dem-input', value: query,
                placeholder: t('searchPlaceholder'), 'aria-label': t('searchLabel'),
                onChange: (event) => setQuery(event.target.value),
              })
            ),
            h('select', { className: 'dem-select', value: workspace, 'aria-label': t('workspaceLabel'), onChange: (event) => setWorkspace(event.target.value) },
              h('option', { value: 'all' }, t('allWorkspaces')),
              workspaces.map((name) => h('option', { key: name, value: name }, name))
            ),
            h('select', { className: 'dem-select', value: gitFilter, 'aria-label': t('allGitStates'), onChange: (event) => setGitFilter(event.target.value) },
              h('option', { value: 'all' }, t('allGitStates')),
              h('option', { value: 'git' }, t('gitOn')),
              h('option', { value: 'none' }, t('gitOff')),
              h('option', { value: 'remote' }, t('gitRemote'))
            )
          ),
          h('div', { className: 'dem-resultbar' },
            h('span', { className: 'dem-resultbar__count', role: 'status', 'aria-live': 'polite' }, t('resultCount', { shown: filtered.length, total: stats.total || 0 })),
            hasFilter ? h('button', { type: 'button', className: 'dem-linkbtn', onClick: () => { setQuery(''); setWorkspace('all'); setGitFilter('all'); } }, t('clearFilters')) : null
          ),
          hiddenUnnamed > 0 ? h('div', { className: 'dem-unnamed-note', role: 'note' }, t('hiddenUnnamedNote', { count: hiddenUnnamed })) : null,
          list
        );
      }

      const footer = snapshot
        ? h('footer', { className: 'dem-footer' },
            h('span', null, t('footerSource', { path: snapshot.registryDir || '—' })),
            h('span', null, t('footerLocal'))
          )
        : null;

      return h('div', { className: 'dem-page', ref: rootRef, 'data-dsh-engineering-manager': '' },
        h('style', { key: 'dem-styles' }, CSS),
        h('div', { className: 'dem-shell' },
          header,
          notice ? h('div', {
            className: 'dem-banner ' + (notice.type === 'error' ? 'dem-banner--error' : 'dem-banner--success'),
            role: notice.type === 'error' ? 'alert' : 'status',
            'aria-live': notice.type === 'error' ? 'assertive' : 'polite',
          }, notice.text) : null,
          error && snapshot ? h('div', { className: 'dem-banner dem-banner--warn', role: 'status' }, t('staleWarning') + ' ' + error) : null,
          content,
          footer
        )
      );
    }

    const CSS = `
.dem-page {
  --dem-accent: var(--dsw-alias-brand-primary, #2f6b5e);
  --dem-accent-ink: var(--dsw-alias-bg-base, #fff);
  --dem-bg: var(--dsw-alias-bg-base, #f6f6f3);
  --dem-surface: var(--dsw-alias-bg-layer-1, #fff);
  --dem-surface-2: var(--dsw-alias-bg-layer-2, #f1f1ed);
  --dem-text: var(--dsw-alias-label-primary, #1f2328);
  --dem-muted: var(--dsw-alias-label-secondary, #66716d);
  --dem-border: var(--dsw-alias-border-l1, #dcd9ce);
  --dem-border-strong: var(--dsw-alias-border-l2, #c4cac6);
  --dem-success: var(--dsw-alias-state-success-primary, #2e7d5b);
  --dem-warn: var(--dsw-alias-state-warn-primary, #966400);
  --dem-danger: var(--dsw-alias-state-error-primary, #c23934);
  --dem-info: var(--dsw-alias-state-idle-primary, #4a6b78);
  box-sizing: border-box;
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  background: var(--dem-bg);
  color: var(--dem-text);
  font-family: inherit;
  line-height: 1.55;
  container-type: inline-size;
}
.dem-page, .dem-page * { box-sizing: border-box; }
.dem-page button, .dem-page input, .dem-page select { font: inherit; }
.dem-shell {
  max-width: 1120px;
  margin: 0 auto;
  padding: calc(28px + var(--dsh-frame-top-clearance, 0px)) 32px 48px;
}
.dem-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px 24px; flex-wrap: wrap; margin-bottom: 22px; }
.dem-header__copy { min-width: 0; }
.dem-eyebrow { margin-bottom: 6px; color: var(--dem-accent); font-size: 11px; line-height: 1.4; font-weight: 700; letter-spacing: .13em; text-transform: uppercase; }
.dem-title { margin: 0; font-size: clamp(26px, 3.6vw, 38px); line-height: 1.16; letter-spacing: -.025em; font-weight: 720; }
.dem-subtitle { margin: 7px 0 0; max-width: 680px; color: var(--dem-muted); font-size: 14px; }
.dem-header__actions { display: flex; align-items: center; gap: 10px 14px; flex-wrap: wrap; padding-top: 4px; }
.dem-updated { display: inline-flex; align-items: center; gap: 6px; color: var(--dem-muted); font-size: 12px; white-space: nowrap; }
.dem-updated__dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--dem-success); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dem-success) 15%, transparent); }
.dem-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 6px 12px; border: 1px solid var(--dem-border-strong); border-radius: 9px; background: var(--dem-surface); color: var(--dem-text); font-size: 13px; font-weight: 500; line-height: 1.2; text-decoration: none; white-space: nowrap; cursor: pointer; transition: border-color .15s ease, background-color .15s ease, color .15s ease, filter .15s ease; }
.dem-btn:hover:not(:disabled) { border-color: var(--dem-accent); color: var(--dem-accent); }
.dem-btn:disabled { opacity: .62; cursor: default; }
.dem-btn--primary { border-color: var(--dem-accent); background: var(--dem-accent); color: var(--dem-accent-ink); font-weight: 620; }
.dem-btn--primary:hover:not(:disabled) { color: var(--dem-accent-ink); filter: brightness(1.06); }
.dem-btn--quiet { border-color: transparent; background: transparent; color: var(--dem-muted); }
.dem-btn--quiet:hover:not(:disabled) { background: var(--dem-surface-2); color: var(--dem-text); }
.dem-btn--small { min-height: 28px; padding: 4px 9px; font-size: 12px; }
.dem-page button:focus-visible, .dem-page input:focus-visible, .dem-page select:focus-visible, .dem-page a:focus-visible { outline: 2px solid color-mix(in srgb, var(--dem-accent) 65%, transparent); outline-offset: 2px; }
.dem-refresh-glyph.is-spinning { animation: dem-spin 1s linear infinite; }
@keyframes dem-spin { to { transform: rotate(360deg); } }
.dem-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin: 0 0 18px; }
.dem-stat { min-width: 0; padding: 14px 16px 13px; border: 1px solid var(--dem-border); border-radius: 14px; background: var(--dem-surface); }
.dem-stat__value { color: var(--dem-text); font-size: 29px; line-height: 1.1; font-weight: 730; letter-spacing: -.03em; }
.dem-stat__label { margin-top: 4px; color: var(--dem-text); font-size: 13px; font-weight: 600; }
.dem-stat__hint { margin-top: 1px; color: var(--dem-muted); font-size: 11px; }
.dem-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 16px 0 8px; }
.dem-search { position: relative; flex: 1 1 280px; min-width: 220px; }
.dem-search > svg { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); color: var(--dem-muted); pointer-events: none; }
.dem-input { width: 100%; min-height: 40px; padding: 8px 12px 8px 34px; border: 1px solid var(--dem-border-strong); border-radius: 10px; background: var(--dem-surface); color: var(--dem-text); font-size: 13px; }
.dem-input::placeholder { color: var(--dem-muted); opacity: .88; }
.dem-select { min-width: 126px; max-width: 200px; min-height: 40px; padding: 8px 10px; border: 1px solid var(--dem-border-strong); border-radius: 10px; background: var(--dem-surface); color: var(--dem-text); font-size: 13px; }
.dem-input:focus, .dem-select:focus { border-color: var(--dem-accent); }
.dem-resultbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin: 2px 0 10px; }
.dem-resultbar__count { color: var(--dem-muted); font-size: 12px; }
.dem-linkbtn { padding: 2px 0; border: 0; background: transparent; color: var(--dem-accent); font-size: 12px; cursor: pointer; }
.dem-linkbtn:hover { text-decoration: underline; }
.dem-workspace-list { display: flex; flex-direction: column; gap: 24px; }
.dem-workspace-group { min-width: 0; }
.dem-workspace-head { display: flex; align-items: center; gap: 9px; min-width: 0; margin: 0 0 11px; padding: 0 2px; }
.dem-workspace-head::before { content: ""; flex: none; width: 4px; height: 18px; border-radius: 999px; background: var(--dem-accent); }
.dem-workspace-title { min-width: 0; margin: 0; color: var(--dem-text); font-size: 16px; font-weight: 670; line-height: 1.4; letter-spacing: -.01em; overflow-wrap: anywhere; }
.dem-workspace-count { display: inline-flex; align-items: center; flex: none; padding: 1px 8px; border-radius: 999px; background: var(--dem-surface-2); color: var(--dem-muted); font-size: 11px; line-height: 1.6; white-space: nowrap; }
.dem-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 350px), 1fr)); gap: 14px; align-items: stretch; }
.dem-card { display: flex; flex-direction: column; min-width: 0; padding: 17px 18px 14px; border: 1px solid var(--dem-border); border-radius: 16px; background: var(--dem-surface); transition: border-color .16s ease, box-shadow .16s ease; }
.dem-card:hover { border-color: var(--dem-border-strong); box-shadow: 0 7px 22px color-mix(in srgb, var(--dem-text) 7%, transparent); }
.dem-card--missing { border-style: dashed; }
.dem-card__top { display: flex; align-items: flex-start; justify-content: space-between; gap: 7px 12px; flex-wrap: wrap; }
.dem-card__heading { min-width: 0; }
.dem-card__title { margin: 0; color: var(--dem-text); font-size: 17px; line-height: 1.35; font-weight: 670; letter-spacing: -.01em; overflow-wrap: anywhere; }
.dem-card__id { display: block; margin-top: 3px; color: var(--dem-muted); font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 11px; line-height: 1.45; overflow-wrap: anywhere; }
.dem-badges, .dem-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.dem-badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border: 1px solid transparent; border-radius: 999px; background: var(--dem-surface-2); color: var(--dem-muted); font-size: 11px; line-height: 1.55; white-space: nowrap; }
.dem-badge--success { background: color-mix(in srgb, var(--dem-success) 13%, var(--dem-surface)); color: var(--dem-success); }
.dem-badge--info { background: color-mix(in srgb, var(--dem-info) 14%, var(--dem-surface)); color: var(--dem-info); }
.dem-badge--accent { background: color-mix(in srgb, var(--dem-accent) 12%, var(--dem-surface)); color: var(--dem-accent); }
.dem-badge--danger { background: color-mix(in srgb, var(--dem-danger) 13%, var(--dem-surface)); color: var(--dem-danger); }
.dem-badge--outline { border-color: var(--dem-border); background: transparent; color: var(--dem-muted); }
.dem-tags { margin: 9px 0 0; }
.dem-card__desc { margin: 8px 0 0; color: var(--dem-muted); font-size: 13px; line-height: 1.62; overflow-wrap: anywhere; }
.dem-path { min-width: 0; margin: 11px 0 8px; }
.dem-path code { display: block; overflow: hidden; padding: 5px 8px; border-radius: 6px; background: var(--dem-surface-2); color: var(--dem-muted); font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 11.5px; line-height: 1.5; text-overflow: ellipsis; white-space: nowrap; }
.dem-card__meta { display: flex; align-items: center; justify-content: space-between; gap: 7px 10px; flex-wrap: wrap; margin-top: auto; color: var(--dem-muted); font-size: 12px; line-height: 1.5; }
.dem-card__git { flex: 1 1 150px; min-width: 0; overflow-wrap: anywhere; }
.dem-card__actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
.dem-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 190px; padding: 28px 20px; border: 1px dashed var(--dem-border-strong); border-radius: 16px; text-align: center; background: var(--dem-surface); }
.dem-empty__title { margin: 0 0 4px; font-size: 16px; font-weight: 650; }
.dem-empty__text { margin: 0; color: var(--dem-muted); font-size: 13px; }
.dem-state { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; min-height: 300px; padding: 38px 24px; border: 1px solid var(--dem-border); border-radius: 16px; background: var(--dem-surface); text-align: center; }
.dem-state__title { margin: 2px 0 0; font-size: 18px; font-weight: 660; }
.dem-state__text { margin: 0; color: var(--dem-muted); font-size: 13px; }
.dem-state__detail { display: block; max-width: 100%; margin-top: 4px; padding: 6px 9px; border-radius: 7px; background: var(--dem-surface-2); color: var(--dem-muted); font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 11px; overflow-wrap: anywhere; }
.dem-state__glyph { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: color-mix(in srgb, var(--dem-danger) 14%, var(--dem-surface)); color: var(--dem-danger); font-size: 19px; font-weight: 700; }
.dem-state--error { border-color: color-mix(in srgb, var(--dem-danger) 30%, var(--dem-border)); }
.dem-spinner { width: 24px; height: 24px; border: 2px solid var(--dem-border-strong); border-top-color: var(--dem-accent); border-radius: 50%; animation: dem-spin .9s linear infinite; }
.dem-banner { margin: 0 0 14px; padding: 9px 12px; border: 1px solid color-mix(in srgb, var(--dem-warn) 35%, var(--dem-border)); border-radius: 10px; background: color-mix(in srgb, var(--dem-warn) 10%, var(--dem-surface)); color: var(--dem-warn); font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
.dem-banner--warn { margin-bottom: 14px; }
.dem-banner--error { border-color: color-mix(in srgb, var(--dem-danger) 35%, var(--dem-border)); background: color-mix(in srgb, var(--dem-danger) 10%, var(--dem-surface)); color: var(--dem-danger); }
.dem-banner--success { border-color: color-mix(in srgb, var(--dem-success) 35%, var(--dem-border)); background: color-mix(in srgb, var(--dem-success) 10%, var(--dem-surface)); color: var(--dem-success); }
.dem-unnamed-note { display: flex; align-items: flex-start; gap: 7px; margin: 0 0 12px; padding: 8px 11px; border: 1px solid var(--dem-border); border-radius: 10px; background: var(--dem-surface); color: var(--dem-muted); font-size: 12px; line-height: 1.55; }
.dem-unnamed-note::before { content: "i"; display: inline-grid; place-items: center; flex: 0 0 16px; width: 16px; height: 16px; margin-top: 1px; border-radius: 50%; background: color-mix(in srgb, var(--dem-info) 16%, var(--dem-surface)); color: var(--dem-info); font-size: 11px; font-weight: 700; line-height: 1; }
.dem-detail { padding-bottom: 4px; }
.dem-back { margin: 0 0 14px; }
.dem-detail-hero { padding: 22px 24px 20px; border: 1px solid var(--dem-border); border-radius: 18px; background: linear-gradient(135deg, color-mix(in srgb, var(--dem-accent) 9%, var(--dem-surface)) 0%, var(--dem-surface) 62%); }
.dem-detail-title { margin: 0; font-size: clamp(24px, 3vw, 32px); line-height: 1.2; letter-spacing: -.02em; font-weight: 720; overflow-wrap: anywhere; }
.dem-detail-meta { display: flex; align-items: center; gap: 6px 12px; flex-wrap: wrap; margin-top: 7px; }
.dem-detail-meta .dem-card__id { margin: 0; font-size: 12px; }
.dem-detail-desc { max-width: 820px; margin: 12px 0 0; color: var(--dem-muted); font-size: 14px; }
.dem-detail-hero .dem-tags { margin-top: 13px; }
.dem-detail-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 15px; }
.dem-detail-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; margin-top: 14px; align-items: start; }
.dem-section { min-width: 0; padding: 17px 20px 16px; border: 1px solid var(--dem-border); border-radius: 16px; background: var(--dem-surface); }
.dem-section--wide { margin-top: 14px; }
.dem-core { margin-top: 14px; }
.dem-core__text { max-width: 940px; margin: 0; color: var(--dem-text); font-size: 13.5px; line-height: 1.8; overflow-wrap: anywhere; }
.dem-core__empty { margin-top: 2px; }
.dem-outcomes { margin-top: 13px; padding-top: 1px; border-top: 1px solid color-mix(in srgb, var(--dem-border) 60%, transparent); }
.dem-outcomes .dem-subheading { margin: 11px 0 6px; }
.dem-outcome-list { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dem-outcome { display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 36px; padding: 7px 12px; border: 1px solid color-mix(in srgb, var(--dem-accent) 28%, var(--dem-border)); border-radius: 10px; background: color-mix(in srgb, var(--dem-accent) 7%, var(--dem-surface)); color: var(--dem-accent); font-size: 13px; font-weight: 600; line-height: 1.35; text-decoration: none; white-space: normal; text-align: left; cursor: pointer; transition: background-color .15s ease, border-color .15s ease; }
.dem-outcome:hover:not(:disabled) { border-color: var(--dem-accent); background: color-mix(in srgb, var(--dem-accent) 14%, var(--dem-surface)); }
.dem-outcome:disabled { opacity: .62; cursor: default; }
.dem-outcome__arrow { flex: none; font-size: 14px; line-height: 1; opacity: .82; }
.dem-section__head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px 18px; flex-wrap: wrap; margin-bottom: 4px; }
.dem-section__title { margin: 0 0 10px; color: var(--dem-text); font-size: 15px; line-height: 1.35; font-weight: 660; letter-spacing: -.005em; }
.dem-section__head .dem-section__title { margin-bottom: 10px; }
.dem-muted { color: var(--dem-muted); }
.dem-small { font-size: 12px; }
.dem-kv { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 8px; align-items: start; padding: 3px 0; font-size: 12.5px; line-height: 1.55; }
.dem-kv + .dem-kv { border-top: 1px solid color-mix(in srgb, var(--dem-border) 60%, transparent); }
.dem-kv__label { color: var(--dem-muted); }
.dem-kv__value { min-width: 0; overflow-wrap: anywhere; }
.dem-code-inline { display: inline-block; max-width: 100%; padding: 2px 6px; border-radius: 5px; background: var(--dem-surface-2); color: var(--dem-muted); font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 11.5px; line-height: 1.5; overflow-wrap: anywhere; word-break: break-word; }
.dem-inline-copy { display: flex; align-items: flex-start; gap: 7px; flex-wrap: wrap; }
.dem-session-list { display: flex; flex-wrap: wrap; gap: 4px; }
.dem-state-text { display: inline-flex; align-items: center; gap: 5px; }
.dem-state-text::before { width: 6px; height: 6px; border-radius: 50%; background: currentColor; content: ""; }
.dem-state-text--ok { color: var(--dem-success); }
.dem-state-text--warn { color: var(--dem-warn); }
.dem-commit { display: flex; align-items: baseline; gap: 4px 6px; flex-wrap: wrap; }
.dem-link { color: var(--dem-accent); text-decoration: none; overflow-wrap: anywhere; }
.dem-link:hover { text-decoration: underline; }
.dem-empty-copy { margin: 0; color: var(--dem-muted); font-size: 12.5px; line-height: 1.65; }
.dem-score-row { display: flex; align-items: flex-end; gap: 10px 18px; flex-wrap: wrap; margin: 5px 0 6px; }
.dem-score { color: var(--dem-accent); font-size: 46px; line-height: 1; font-weight: 760; letter-spacing: -.04em; white-space: nowrap; }
.dem-score small { margin-left: 2px; color: var(--dem-muted); font-size: 14px; font-weight: 550; letter-spacing: 0; }
.dem-verdict { padding-bottom: 3px; }
.dem-verdict__label { margin-bottom: 2px; font-size: 15px; font-weight: 650; }
.dem-subheading { margin: 14px 0 5px; color: var(--dem-muted); font-size: 12px; font-weight: 650; letter-spacing: .02em; }
.dem-list { margin: 0; padding-left: 20px; font-size: 12.5px; line-height: 1.65; }
.dem-list li + li { margin-top: 3px; }
.dem-callout { margin-top: 12px; padding: 8px 12px 9px; border: 1px solid color-mix(in srgb, var(--dem-warn) 50%, var(--dem-border)); border-radius: 10px; background: color-mix(in srgb, var(--dem-warn) 9%, var(--dem-surface)); }
.dem-callout .dem-subheading { margin: 0 0 3px; color: var(--dem-warn); }
.dem-breakdown { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px 22px; margin-top: 5px; }
.dem-factor { min-width: 0; }
.dem-factor__top { display: flex; justify-content: space-between; gap: 10px; color: var(--dem-text); font-size: 12.5px; line-height: 1.45; font-weight: 620; }
.dem-factor__label { min-width: 0; overflow-wrap: anywhere; }
.dem-factor__points { color: var(--dem-accent); font-variant-numeric: tabular-nums; white-space: nowrap; }
.dem-factor__bar { height: 5px; margin: 5px 0 4px; overflow: hidden; border-radius: 999px; background: var(--dem-surface-2); }
.dem-factor__fill { height: 100%; border-radius: inherit; background: var(--dem-accent); }
.dem-factor__evidence { color: var(--dem-muted); font-size: 11.5px; line-height: 1.5; overflow-wrap: anywhere; }
.dem-downloads { display: flex; flex-direction: column; }
.dem-download { display: flex; align-items: center; justify-content: space-between; gap: 7px 16px; flex-wrap: wrap; padding: 8px 0; font-size: 12.5px; }
.dem-download:first-child { padding-top: 0; }
.dem-download:last-child { padding-bottom: 0; }
.dem-download + .dem-download { border-top: 1px solid color-mix(in srgb, var(--dem-border) 60%, transparent); }
.dem-download__main { display: flex; align-items: center; gap: 5px 9px; flex-wrap: wrap; min-width: 0; }
.dem-download__repo { font-weight: 620; overflow-wrap: anywhere; }
.dem-download__meta { display: flex; align-items: center; gap: 6px 10px; flex-wrap: wrap; }
.dem-footer { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px 22px; flex-wrap: wrap; margin-top: 20px; color: var(--dem-muted); font-size: 11.5px; line-height: 1.5; }
.dem-footer span:first-child { min-width: 0; overflow-wrap: anywhere; }
@container (max-width: 860px) {
  .dem-detail-grid { grid-template-columns: minmax(0, 1fr); }
  .dem-breakdown { grid-template-columns: minmax(0, 1fr); }
}
@container (max-width: 680px) {
  .dem-shell { padding-left: 18px; padding-right: 18px; }
  .dem-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dem-toolbar { align-items: stretch; }
  .dem-search { flex-basis: 100%; }
  .dem-select { flex: 1 1 140px; max-width: none; }
  .dem-kv { grid-template-columns: minmax(0, 1fr); gap: 1px; padding: 5px 0; }
  .dem-grid { grid-template-columns: minmax(0, 1fr); }
  .dem-detail-hero { padding: 18px 16px 17px; }
  .dem-section { padding: 15px 15px 14px; }
}
@media (prefers-reduced-motion: reduce) {
  .dem-refresh-glyph.is-spinning, .dem-spinner { animation: none; }
  .dem-btn, .dem-card { transition: none; }
}
.dem-sidebar-glyph { display: block; }
`;

    return {
      inject: ['slots', 'locale', 'connection', 'remote', 'remote.desktopFiles'],
      apply(ctx) {
        const locale = getService(ctx, 'locale');
        if (locale && typeof locale.register === 'function' && typeof ctx.effect === 'function') {
          ctx.effect(() => {
            try { return locale.register(NS, { zh: ZH, en: EN }); } catch { return undefined; }
          }, 'engineering-manager: client dictionaries');
        }
        const t = (key, vars) => translate(locale, key, vars);
        const View = (props) => h(EngineeringManagerView, Object.assign({}, props, { ctx: ctx, t: t, locale: locale }));

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, View));

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 15,
          label: () => t('sidebarLabel'),
          locale: NS,
        }, SidebarGlyph));
      },
    };
  },
});
