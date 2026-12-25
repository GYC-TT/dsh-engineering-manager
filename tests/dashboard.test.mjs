import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildDashboardSnapshot, handleDashboardRpc, DASHBOARD_RPC_CHANNEL, isUnnamedProject } from '../lib/dashboard.js';

const assessment = {
  id: 'git-1',
  createdAt: '2026-12-25T08:00:00.000Z',
  evidence: { raw: 'not sent to the browser' },
  git: {
    verdict: 'recommended',
    label: '建议纳入 Git 管理',
    score: 72,
    reasons: ['reason one'],
    cautions: ['caution one'],
    breakdown: [{ key: 'substance', label: '工程实质', points: 20, max: 25, evidence: '源码 12 个' }],
  },
  github: { verdict: 'recommended', label: '建议私有 GitHub 仓库', reasons: ['remote reason'] },
  suggestions: { nextSteps: ['next step one'] },
};

function sampleRegistry() {
  const projects = [
    {
      id: 'p1', title: '示例工程', path: '/workspaces/demo/p1', kind: 'software', origin: 'auto',
      workspaceName: 'DSH-Test', description: '演示说明', detail: '核心内容与成果简介。', tags: ['demo'], sessionIds: ['session-1'],
      outcomes: [
        { label: '结果 PDF', path: 'output/result.pdf' },
        { label: '项目主页', url: 'https://example.com/demo' },
        { label: '越界文件', path: '../secret.txt' },
        { label: '非法链接', url: 'javascript:alert(1)' },
      ],
      missing: false, createdAt: '2026-12-24T00:00:00.000Z', updatedAt: '2026-12-25T08:10:00.000Z',
      git: {
        initialized: true, branch: 'main', clean: true, commitCount: 4, remoteUrl: 'https://github.com/example/demo',
        ahead: 1, behind: 0, upstream: 'origin/main', staged: 0, unstaged: 0, untracked: 0,
        head: { hash: '1'.repeat(40), shortHash: '1111111', subject: 'feat: add sidebar', date: '2026-12-25T08:00:00.000Z' },
      },
      lastAssessmentId: 'git-1', lastNeedAssessmentId: 'need-1',
    },
    {
      id: 'p2', title: '缺失工程', path: '/workspaces/demo/p2', kind: 'documents', workspaceName: 'DSH-Test',
      missing: true, tags: [], sessionIds: [], createdAt: '2026-12-24T00:00:00.000Z', updatedAt: '2026-12-24T00:00:00.000Z',
      git: { initialized: false },
    },
    {
      id: 'p3', title: '未命名会话 · deadbeef', path: '/workspaces/demo/p3', kind: 'unclassified', workspaceName: 'DSH-Test',
      origin: 'auto', missing: false, tags: ['session'], sessionIds: ['session-3'], description: '占位工程', git: { initialized: false },
    },
  ];
  const details = {
    p1: { ...projects[0], assessment, needAssessment: { verdict: 'github_required', label: '需要从 GitHub 获取资源', createdAt: '2026-12-25T08:05:00.000Z', evidence: { ignore: true } } },
    p2: { ...projects[1], assessment: null, needAssessment: null },
    p3: { ...projects[2], assessment: null, needAssessment: null },
  };
  return {
    state: {
      updatedAt: '2026-12-25T08:10:00.000Z', root: '/root', workspacesDir: '/root/workspaces', registryDir: '/root/registry',
      projects,
      downloads: [{ id: 'dl-1', projectId: 'p1', repo: 'example/demo', kind: 'raw', ref: 'abc123', status: 'applied', entryCount: 1, applied: [{}, {}], createdAt: '2026-12-25T08:02:00.000Z', manifestFile: '/private/path' }],
    },
    details: (project) => details[project.id],
  };
}

test('dashboard snapshot is a small plain-data view without raw evidence or file-system records', () => {
  const snapshot = buildDashboardSnapshot(sampleRegistry(), () => '2026-12-25T08:30:00.000Z');
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.generatedAt, '2026-12-25T08:30:00.000Z');
  assert.equal(snapshot.updatedAt, '2026-12-25T08:10:00.000Z');
  assert.deepEqual(snapshot.stats, { total: 2, active: 1, git: 1, remote: 1, downloads: 1, hiddenUnnamed: 1 });
  assert.equal(snapshot.projects.length, 2);
  assert.deepEqual(snapshot.projects.map((project) => project.id), ['p1', 'p2']);
  assert.equal(isUnnamedProject({ title: '未命名会话 · deadbeef' }), true);
  assert.equal(isUnnamedProject({ title: '未命名会话管理优化' }), false);
  assert.equal(snapshot.projects[0].detail, '核心内容与成果简介。');
  assert.equal(snapshot.projects[0].outcomes.length, 2);
  assert.equal(snapshot.projects[0].outcomes[0].label, '结果 PDF');
  assert.equal(snapshot.projects[0].outcomes[0].relativePath, 'output/result.pdf');
  assert.equal(snapshot.projects[0].outcomes[0].path, path.resolve('/workspaces/demo/p1', 'output', 'result.pdf'));
  assert.deepEqual(snapshot.projects[0].outcomes[1], { label: '项目主页', url: 'https://example.com/demo' });
  assert.equal(snapshot.projects[0].git.head.shortHash, '1111111');
  assert.equal(snapshot.projects[0].assessment.git.score, 72);
  assert.deepEqual(snapshot.projects[0].assessment.git.breakdown[0], { key: 'substance', label: '工程实质', points: 20, max: 25, evidence: '源码 12 个' });
  assert.deepEqual(snapshot.projects[0].assessment.nextSteps, ['next step one']);
  assert.equal('evidence' in snapshot.projects[0].assessment, false);
  assert.equal('raw' in snapshot.projects[0].assessment, false);
  assert.deepEqual(snapshot.projects[0].need, { verdict: 'github_required', label: '需要从 GitHub 获取资源', createdAt: '2026-12-25T08:05:00.000Z' });
  assert.equal(snapshot.projects[1].missing, true);
  assert.equal(snapshot.projects[1].assessment, null);
  assert.deepEqual(snapshot.downloads, [{ id: 'dl-1', projectId: 'p1', repo: 'example/demo', kind: 'raw', ref: 'abc123', status: 'applied', entryCount: 1, appliedCount: 2, createdAt: '2026-12-25T08:02:00.000Z' }]);
});

test('dashboard RPC handles snapshot, unknown endpoints and snapshot failures', async () => {
  assert.equal(DASHBOARD_RPC_CHANNEL, '/dsh-engineering-manager');
  const ok = await handleDashboardRpc(sampleRegistry(), 'snapshot');
  assert.equal(ok.ok, true);
  assert.equal(ok.value.stats.total, 2);

  const unknown = await handleDashboardRpc(sampleRegistry(), 'other');
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'unsupported-endpoint');

  const broken = await handleDashboardRpc({ state: sampleRegistry().state, details() { throw new Error('broken details'); } }, 'snapshot');
  assert.equal(broken.ok, false);
  assert.equal(broken.error.code, 'snapshot-failed');
  assert.match(broken.error.message, /broken details/);
});
