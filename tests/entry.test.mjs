import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';

test('plugin entry registers three tools and auto-provisions a new top-level session through the agent/created hook', async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-entry-')));
  try {
    const workspacesDir = path.join(root, 'workspaces');
    const registryDir = path.join(root, 'engineering-registry');
    const ws = path.join(workspacesDir, 'DSH-Test');
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(root, 'README-outside.md'), 'must not be scanned as a project\n');
    const workspace = { id: 'ws-1', title: 'DSH-Test', path: ws, sessionIds: [] };
    const registered = [];
    const listeners = {};
    const rpcHandlers = {};
    const actualCwd = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, error() {} },
      tools: { register(tool) { registered.push(tool); return () => {}; } },
      effect(fn) { fn(); },
      on(name, handler) { listeners[name] = handler; return () => {}; },
      inject(_services, callback) {
        callback({
          connection: { rpc: { handle(channel, handler) { rpcHandlers[channel] = handler; return () => {}; } } },
        });
      },
      workspaceRegistry: { list: () => [workspace] },
      workingDirectory: {
        get: session => actualCwd.get(session.id) ?? session.header.cwd,
        set: async (agent, target) => { actualCwd.set(agent.id, path.resolve(target)); return path.resolve(target); },
      },
    };
    const api = apply(ctx, { root, workspacesDir, registryDir, autoProvision: true, autoCommitRegistry: false });
    await api.registry.ready;
    assert.deepEqual(registered.map(t => t.name).sort(), ['engineering_git', 'engineering_projects', 'engineering_resource']);
    assert.equal(typeof rpcHandlers['/dsh-engineering-manager'], 'function');
    const emptySnapshot = await rpcHandlers['/dsh-engineering-manager']('snapshot');
    assert.equal(emptySnapshot.ok, true);
    assert.equal(emptySnapshot.value.stats.total, 0);
    assert.equal(emptySnapshot.value.stats.hiddenUnnamed, 0);
    const projectsTool = registered.find(t => t.name === 'engineering_projects');
    const gitTool = registered.find(t => t.name === 'engineering_git');
    const resourceTool = registered.find(t => t.name === 'engineering_resource');
    assert.ok(projectsTool.parameters.properties.action.enum.includes('push_registry'));
    assert.ok(projectsTool.timeoutMs >= 600000, 'projects tool budget must cover push_registry network timeout + API fallback');
    assert.match(resourceTool.parameters.properties.assessmentId.description, /fetch 必填/);
    assert.match(resourceTool.parameters.properties.assessmentId.description, /拒绝/);
    const before = await projectsTool.execute({ action: 'list' }, { agent: null });
    assert.equal(before.ok, true);
    assert.equal(before.total, 0);
    assert.equal(typeof listeners['agent/created'], 'function');

    const session = { id: 'session-smoke-1', header: { cwd: ws, createdAt: Date.now(), isSeeded: false }, inheritedEventCount: 0 };
    const agent = { id: 'session-smoke-1', session };
    await listeners['agent/created']({ agent, source: 'startup' });
    assert.ok(actualCwd.get(agent.id).startsWith(path.join(ws, 'projects') + path.sep));
    const current = await projectsTool.execute({ action: 'current' }, { agent });
    assert.equal(current.linked, true);
    assert.equal(current.project.origin, 'auto');
    assert.ok(fs.existsSync(path.join(current.project.path, '.dsh-project.json')));

    const assessment = await gitTool.execute({ action: 'assess', horizon: 'long', plan: '会持续迭代的功能软件项目', versionHistory: true }, { agent });
    assert.equal(assessment.ok, true);
    assert.ok(['recommended', 'strongly_recommended', 'optional'].includes(assessment.assessment.git.verdict));
    const current2 = await projectsTool.execute({ action: 'current' }, { agent });
    assert.equal(current2.project.lastAssessmentId, assessment.assessment.id);
    assert.ok(current2.project.assessment);

    const need = await resourceTool.execute({ action: 'assess', need: '工程推进是否需要连接 GitHub 下载资源？' }, { agent });
    assert.equal(need.ok, true);
    assert.equal(need.assessment.shouldConnectGithub, false);
    assert.equal(need.assessment.verdict, 'not_needed');

    const resumed = await listeners['agent/created']({ agent: { id: 'session-smoke-2', session: { id: 'session-smoke-2', header: { cwd: ws, createdAt: Date.now(), isSeeded: false }, inheritedEventCount: 0 } }, source: 'resume' });
    assert.equal(resumed, undefined);
    const after = await projectsTool.execute({ action: 'list' }, { agent: null });
    assert.equal(after.total, 1);
    const snapshot = await rpcHandlers['/dsh-engineering-manager']('snapshot');
    assert.equal(snapshot.ok, true);
    assert.equal(snapshot.value.stats.total, 0);
    assert.equal(snapshot.value.stats.hiddenUnnamed, 1);
    assert.equal(snapshot.value.projects.length, 0);
    assert.equal((await rpcHandlers['/dsh-engineering-manager']('missing')).ok, false);
    assert.ok(fs.existsSync(path.join(registryDir, 'registry.json')));
    assert.ok(fs.existsSync(path.join(registryDir, 'index.html')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
