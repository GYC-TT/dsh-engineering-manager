import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EngineeringRegistry } from '../lib/registry.js';
import { SessionFolderManager, safeFolderName, shortSessionId, linkedPluginPathsForProfile } from '../lib/session-manager.js';

function makeFixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-sessions-')));
  const workspacesDir = path.join(root, 'workspaces');
  const ws = path.join(workspacesDir, 'DSH-Test');
  const registryDir = path.join(root, 'engineering-registry');
  fs.mkdirSync(ws, { recursive: true });
  const workspace = { id: 'ws-test', title: 'DSH-Test', path: ws, sessionIds: [] };
  const headers = new Map(); const events = new Map(); const titles = new Map(); const liveAgents = new Map(); const activeCwd = new Map();
  workspace.attachSession = async (sessionId) => {
    const header = headers.get(sessionId);
    if (!header || header.cwd !== ws) throw new Error(`cannot attach ${sessionId}: cwd does not match the workspace`);
    if (!workspace.sessionIds.includes(sessionId)) workspace.sessionIds = [sessionId, ...workspace.sessionIds];
  };
  function addSession(id, title, effectiveCwd = ws) {
    const header = { id, version: 4, createdAt: Date.now(), cwd: ws, isSeeded: false, delegationDepth: 0 };
    headers.set(id, header);
    const list = [];
    if (title) list.push({ type: 'session/title', seq: 0, time: Date.now(), data: { title, source: { kind: 'provider' } } });
    if (effectiveCwd !== ws) list.push({ type: 'workspace-root/change', seq: list.length, time: Date.now(), data: { cwd: effectiveCwd } });
    events.set(id, list); activeCwd.set(id, effectiveCwd);
    if (title) titles.set(id, title);
  }
  const persistence = {
    async list() {
      return [...headers.entries()].map(([id, header]) => ({ header: { ...header }, revision: String(events.get(id).length), eventCount: events.get(id).length, sizeBytes: JSON.stringify(events.get(id)).length }));
    },
    async open(id, access) {
      if (!headers.has(id)) throw new Error('missing session ' + id);
      const arr = events.get(id);
      return {
        id, access,
        async read(offset = 0, length = Number.MAX_SAFE_INTEGER) { return { events: arr.slice(offset, offset + length) }; },
        async append(batch) { for (const event of batch) { assert.equal(event.seq, arr.length, 'append seq must be contiguous'); arr.push(structuredClone(event)); if (event.type === 'workspace-root/change') activeCwd.set(id, event.data.cwd); } },
        async flush() {}, async close() {},
      };
    },
  };
  const workingDirectory = {
    get: session => activeCwd.get(session.id) ?? ws,
    set: async (agent, target) => { activeCwd.set(agent.id, path.resolve(target)); },
  };
  const agents = { get: id => liveAgents.get(id) };
  const sessionTitle = { get: session => { const title = titles.get(session.id); return title ? { title } : undefined; } };
  const workspaceRegistry = { list: () => [workspace] };
  function goLive(id) { const agent = { id, session: { id, header: headers.get(id) }, status: 'idle' }; liveAgents.set(id, agent); return agent; }
  return { root, workspacesDir, registryDir, ws, workspace, headers, events, titles, liveAgents, activeCwd, persistence, workingDirectory, agents, sessionTitle, workspaceRegistry, addSession, goLive };
}

function makeManager(f, extra = {}) {
  const registry = new EngineeringRegistry({ root: f.root, workspacesDir: f.workspacesDir, registryDir: f.registryDir, workspaceSource: () => [f.workspace], logger: { warn() {}, info() {} } });
  const manager = new SessionFolderManager({ registry, agents: f.agents, workingDirectory: f.workingDirectory, getSessionTitle: () => f.sessionTitle, sessionPersistence: f.persistence, workspaceRegistry: f.workspaceRegistry, logger: { warn() {} }, protectedProjectIds: ['pinned-plugin'], ...extra });
  return { registry, manager };
}

test('folder names are derived safely from DSH titles with stable short-id placeholders', () => {
  assert.equal(safeFolderName('许坦渠两段管线水力计算表生成', 'session-6ada'), '许坦渠两段管线水力计算表生成');
  assert.equal(safeFolderName('a/b:c*?', 'session-12345678-abcd'), 'a b c');
  assert.equal(safeFolderName('   ', 'session-a673f2a3-xxxx'), '未命名会话-a673f2a3');
  assert.equal(shortSessionId('session-a673f2a3-769c'), 'a673f2a3');
});

test('reconcile creates one content-named folder per session, updates stale session cwd via the persistence event, and is idempotent', async () => {
  const f = makeFixture();
  try {
    fs.mkdirSync(path.join(f.ws, 'old-shared'), { recursive: true });
    fs.writeFileSync(path.join(f.ws, 'old-shared', 'report.txt'), 'session output');
    f.addSession('session-aaaa1111-0000-0000-0000-000000000001', '水力计算书生成');
    f.addSession('session-bbbb2222-0000-0000-0000-000000000002', '');
    fs.renameSync(path.join(f.ws, 'old-shared'), path.join(f.ws, 'legacy-output')); // unrelated folder must not be adopted into a project
    const { registry, manager } = makeManager(f);
    await registry.init();
    const before = await manager.status();
    assert.equal(before.sessionCount, 2);
    assert.equal(before.layout, 'legacy');
    const first = await manager.reconcile({ reason: 'test-migration' });
    assert.equal(first.sessionFolderLayout, 'v2');
    assert.equal(first.processed, 2);
    const p1 = registry.state.projects.find(p => p.primarySessionId === 'session-aaaa1111-0000-0000-0000-000000000001');
    const p2 = registry.state.projects.find(p => p.primarySessionId === 'session-bbbb2222-0000-0000-0000-000000000002');
    assert.ok(p1); assert.ok(p2);
    assert.equal(p1.title, '水力计算书生成');
    assert.equal(path.basename(p1.path), '水力计算书生成');
    assert.equal(path.dirname(p1.path), path.join(f.ws, 'projects'));
    assert.equal(f.activeCwd.get(p1.primarySessionId), p1.path, 'inactive session must receive a durable workspace-root/change event');
    const lastEvent = f.events.get(p1.primarySessionId).at(-1);
    assert.equal(lastEvent.type, 'workspace-root/change');
    assert.equal(lastEvent.data.cwd, p1.path);
    assert.equal(path.basename(p2.path), '未命名会话-bbbb2222');
    assert.ok(fs.existsSync(path.join(p1.path, '.dsh-project.json')));
    assert.ok(fs.existsSync(path.join(p1.path, 'README.md')));
    assert.ok(fs.existsSync(path.join(p1.path, '.gitignore')));
    const stats = await manager.status();
    assert.equal(stats.layout, 'v2');
    assert.ok(stats.sessions.every(s => s.effectiveCwd === s.projectPath));
    const beforeEvents = f.events.get(p1.primarySessionId).length;
    const second = await manager.reconcile({ reason: 'idempotent' });
    assert.equal(second.processed, 2);
    assert.equal(second.results.find(r => r.projectId === p1.id).action, 'unchanged');
    assert.equal(second.results.find(r => r.projectId === p1.id).cwdAction, 'unchanged');
    assert.equal(f.events.get(p1.primarySessionId).length, beforeEvents, 'idempotent reconcile must not append another cwd event');
    assert.equal((await manager.status()).sessions.find(s => s.projectId === p1.id).folderMatchesTitle, true);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('a later DSH title update renames the folder, marker, registry record and live working directory', async () => {
  const f = makeFixture();
  try {
    const id = 'session-cccc3333-0000-0000-0000-000000000003';
    f.addSession(id, '');
    const { registry, manager } = makeManager(f);
    await registry.init();
    await manager.reconcile({ reason: 'migration' });
    const project = registry.state.projects.find(p => p.primarySessionId === id);
    assert.equal(path.basename(project.path), '未命名会话-cccc3333');
    f.goLive(id);
    f.titles.set(id, '数据库迁移评审记录');
    const result = await manager.reconcile({ only: [id], reason: 'title' });
    assert.equal(result.results[0].action, 'renamed');
    assert.equal(result.results[0].cwdAction, 'live-set');
    assert.equal(project.title, '数据库迁移评审记录');
    assert.equal(path.basename(project.path), '数据库迁移评审记录');
    assert.equal(f.activeCwd.get(id), project.path);
    const oldPlaceholder = path.join(f.ws, 'projects', '未命名会话-cccc3333');
    assert.equal(fs.lstatSync(oldPlaceholder).isSymbolicLink(), true, 'former path becomes a compatibility junction');
    assert.equal(fs.realpathSync.native(oldPlaceholder), fs.realpathSync.native(project.path));
    assert.equal(fs.readFileSync(path.join(oldPlaceholder, '.dsh-project.json'), 'utf8').includes('数据库迁移评审记录'), true);
    assert.equal(project.pathAliases.some(p => path.resolve(p) === path.resolve(oldPlaceholder)), true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(project.path, '.dsh-project.json'), 'utf8')).title, '数据库迁移评审记录');
    assert.equal((await manager.status()).sessions.find(s => s.projectId === project.id).folderMatchesTitle, true);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('successive title updates refresh every earlier compatibility path', async () => {
  const f = makeFixture();
  try {
    const id = 'session-ddddeeee-0000-0000-0000-000000000007';
    f.addSession(id, '');
    const { registry, manager } = makeManager(f);
    await registry.init();
    await manager.reconcile({ reason: 'migration' });
    const project = registry.state.projects.find(p => p.primarySessionId === id);
    const placeholder = path.join(f.ws, 'projects', '未命名会话-ddddeeee');
    f.goLive(id);
    f.titles.set(id, '第一版标题');
    await manager.reconcile({ only: [id], reason: 'title' });
    const firstPath = project.path;
    assert.equal(fs.realpathSync.native(placeholder), fs.realpathSync.native(firstPath));

    f.titles.set(id, '第二版标题');
    const second = await manager.reconcile({ only: [id], reason: 'title' });
    const result = second.results[0];
    const secondPath = project.path;
    assert.equal(result.action, 'renamed');
    assert.notEqual(path.resolve(firstPath), path.resolve(secondPath));
    assert.equal(project.pathAliases.length, 2);
    for (const alias of [placeholder, firstPath]) {
      assert.equal(fs.lstatSync(alias).isSymbolicLink(), true, `${alias} must stay a junction`);
      assert.equal(fs.realpathSync.native(alias), fs.realpathSync.native(secondPath));
      assert.equal(fs.readFileSync(path.join(alias, '.dsh-project.json'), 'utf8').includes('第二版标题'), true);
    }
    assert.equal(result.aliasActions.every(a => a.action === 'created' || a.action === 'unchanged'), true);

    const again = await manager.reconcile({ only: [id], reason: 'idempotent' });
    assert.equal(again.results[0].action, 'unchanged');
    assert.equal(again.results[0].aliasActions.every(a => a.action === 'unchanged'), true);
    assert.equal((await manager.status()).sessions.find(s => s.projectId === project.id).pathAliases.length, 2);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('reconcile adopts an existing compatibility junction without replacing real directories', async () => {
  const f = makeFixture();
  try {
    const id = 'session-bbbbaaaa-0000-0000-0000-000000000008';
    f.addSession(id, '');
    const { registry, manager } = makeManager(f);
    await registry.init();
    await manager.reconcile({ reason: 'migration' });
    const project = registry.state.projects.find(p => p.primarySessionId === id);
    const placeholder = path.join(f.ws, 'projects', '未命名会话-bbbbaaaa');
    f.goLive(id);
    f.titles.set(id, '迁移后的标题');
    await manager.reconcile({ only: [id], reason: 'title' });
    // Simulate a project renamed by an older plugin build: drop the tracked
    // alias but keep the real compatibility junction already on disk.
    project.pathAliases = [];
    const adopted = await manager.reconcile({ only: [id], reason: 'adopt' });
    assert.equal(adopted.results[0].aliasActions[0].action, 'unchanged');
    assert.equal(project.pathAliases.length, 1);
    assert.equal(path.resolve(project.pathAliases[0]), path.resolve(placeholder));
    // A real directory at a would-be alias name is never hijacked.
    const foreign = path.join(f.ws, 'projects', '保留的原生目录');
    fs.mkdirSync(foreign, { recursive: true });
    fs.writeFileSync(path.join(foreign, 'keep.txt'), 'keep');
    project.pathAliases.push(foreign);
    const refused = await manager.reconcile({ only: [id], reason: 'collision' });
    assert.equal(refused.results[0].aliasActions.find(a => path.resolve(a.path) === path.resolve(foreign)).action, 'failed');
    assert.equal(fs.readFileSync(path.join(foreign, 'keep.txt'), 'utf8'), 'keep');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('a protected local-plugin project keeps its installed folder when the session title changes', async () => {
  const f = makeFixture();
  try {
    const id = 'session-ffff6666-0000-0000-0000-000000000006';
    f.addSession(id, '');
    const { registry, manager } = makeManager(f);
    await registry.init();
    await manager.reconcile({ reason: 'migration' });
    const project = registry.state.projects.find(p => p.primarySessionId === id);
    project.id = 'pinned-plugin';
    const originalPath = project.path;
    const originalMarker = JSON.parse(fs.readFileSync(path.join(project.path, '.dsh-project.json'), 'utf8'));
    f.goLive(id);
    f.titles.set(id, '以后改成的新标题');
    const result = await manager.reconcile({ only: [id], reason: 'title' });
    assert.equal(result.results[0].action, 'pinned');
    assert.equal(project.path, originalPath);
    assert.equal(fs.existsSync(originalPath), true);
    const updatedMarker = JSON.parse(fs.readFileSync(path.join(originalPath, '.dsh-project.json'), 'utf8'));
    assert.equal(updatedMarker.id, originalMarker.id, 'protected path keeps the same project marker');
    assert.equal(updatedMarker.title, '以后改成的新标题', 'marker title still follows the DSH title');
    assert.equal(f.activeCwd.get(id), originalPath);
    assert.equal((await manager.status()).sessions.find(s => s.projectId === 'pinned-plugin').folderMatchesTitle, false);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('assignment and pathOverrides let registered legacy projects become one-session folders without breaking their content', async () => {
  const f = makeFixture();
  try {
    const old = path.join(f.ws, 'old-project');
    fs.mkdirSync(old, { recursive: true }); fs.writeFileSync(path.join(old, 'code.txt'), 'legacy code');
    const id = 'session-dddd4444-0000-0000-0000-000000000004';
    f.addSession(id, '旧游戏工程');
    const movedSource = path.join(f.ws, 'projects', '复用工程'); fs.mkdirSync(movedSource, { recursive: true }); fs.writeFileSync(path.join(movedSource, 'adopted.txt'), 'already copied');
    const { registry, manager } = makeManager(f);
    await registry.init();
    const legacy = registry._makeProjectRecord({ dir: old, id: 'legacy-project', title: 'Legacy', kind: 'software', origin: 'discovered' });
    registry.state.projects.push(legacy);
    const secondId = 'session-eeee5555-0000-0000-0000-000000000005';
    f.addSession(secondId, '复用工程', movedSource);
    const secondProject = registry._makeProjectRecord({ dir: path.join(f.ws, 'placeholder'), id: 'copied-project', title: 'Placeholder', kind: 'software', origin: 'discovered' });
    registry.state.projects.push(secondProject);
    const result = await manager.reconcile({ assignments: [{ sessionId: id, project: 'legacy-project' }, { sessionId: secondId, project: 'copied-project' }], pathOverrides: { 'copied-project': movedSource }, reason: 'migrate' });
    assert.equal(result.ok, true);
    assert.equal(legacy.title, '旧游戏工程'); assert.equal(path.basename(legacy.path), '旧游戏工程');
    assert.equal(fs.readFileSync(path.join(legacy.path, 'code.txt'), 'utf8'), 'legacy code');
    assert.equal(fs.existsSync(old), false);
    assert.equal(secondProject.path, movedSource); assert.equal(secondProject.title, '复用工程');
    assert.equal(f.activeCwd.get(id), legacy.path); assert.equal(f.activeCwd.get(secondId), movedSource);
    assert.equal(registry.state.projects.filter(p => p.sessionIds.includes(id)).length, 1);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('a rename blocked by a busy folder only skips that session; every other session still syncs', { skip: process.platform !== 'win32' }, async () => {
  const f = makeFixture();
  let child = null;
  try {
    const blockedId = 'session-1000abcd-0000-0000-0000-000000000001';
    const otherId = 'session-2000abcd-0000-0000-0000-000000000002';
    f.addSession(blockedId, '');
    f.addSession(otherId, '');
    const { registry, manager } = makeManager(f);
    await registry.init();
    await manager.reconcile({ reason: 'migration' });
    const blockedProject = registry.state.projects.find(p => p.primarySessionId === blockedId);
    const otherProject = registry.state.projects.find(p => p.primarySessionId === otherId);
    const blockedPath = blockedProject.path;
    f.goLive(blockedId); f.goLive(otherId);
    f.titles.set(blockedId, '被占用的新标题');
    f.titles.set(otherId, '仍然能改名的会话');
    child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { cwd: blockedPath, stdio: 'ignore' });
    await new Promise(resolve => setTimeout(resolve, 800));
    let result;
    try { result = await manager.reconcile({ reason: 'title-all' }); }
    finally {
      child.kill();
      await new Promise(resolve => { child.once('exit', resolve); setTimeout(resolve, 2000); });
      child = null;
    }
    const blocked = result.results.find(r => r.sessionId === blockedId);
    const other = result.results.find(r => r.sessionId === otherId);
    assert.equal(blocked.action, 'rename-blocked');
    assert.equal(blocked.path, blockedPath, 'locked session keeps its original directory');
    assert.equal(blockedProject.path, blockedPath);
    assert.equal(blockedProject.title, '被占用的新标题', 'title still follows DSH even when the folder cannot move yet');
    assert.ok(result.warnings.some(w => w.includes(blockedId)), 'the blocked rename is reported as a warning');
    assert.equal(other.action, 'renamed');
    assert.equal(path.basename(otherProject.path), '仍然能改名的会话');
    assert.equal(registry.state.projects.find(p => p.primarySessionId === otherId).title, '仍然能改名的会话');
    const afterUnlock = await manager.reconcile({ only: [blockedId], reason: 'retry' });
    assert.equal(afterUnlock.results[0].action, 'renamed', 'a later reconcile retries the blocked rename');
    assert.equal(path.basename(blockedProject.path), '被占用的新标题');
  } finally {
    if (child) { child.kill(); await new Promise(resolve => setTimeout(resolve, 200)); }
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a profile link: dependency protects its local-plugin folder automatically and the title still updates', async () => {
  const f = makeFixture();
  try {
    const linkedId = 'session-3000abcd-0000-0000-0000-000000000003';
    const normalId = 'session-4000abcd-0000-0000-0000-000000000004';
    f.addSession(linkedId, '');
    f.addSession(normalId, '');
    const { registry, manager } = makeManager(f);
    await registry.init();
    await manager.reconcile({ reason: 'migration' });
    const linkedProject = registry.state.projects.find(p => p.primarySessionId === linkedId);
    const normalProject = registry.state.projects.find(p => p.primarySessionId === normalId);
    const linkedPath = linkedProject.path;
    const profileDir = path.join(f.root, 'profile');
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({ dependencies: { '@local/dsh-skills-g': `link:${linkedPath.replace(/\\/g, '/')}` } }));
    assert.ok(linkedPluginPathsForProfile(profileDir).some(p => path.resolve(p).toLowerCase() === path.resolve(linkedPath).toLowerCase()));
    const localProtected = makeManager(f, { profileDir });
    const localLinked = localProtected.registry.state.projects.find(p => p.primarySessionId === linkedId);
    const localNormal = localProtected.registry.state.projects.find(p => p.primarySessionId === normalId);
    f.goLive(linkedId); f.goLive(normalId);
    f.titles.set(linkedId, '侧栏新增 SKILLS-G 技能卡片入口');
    f.titles.set(normalId, '普通会话的新标题');
    const result = await localProtected.manager.reconcile({ reason: 'title' });
    const linked = result.results.find(r => r.sessionId === linkedId);
    const normal = result.results.find(r => r.sessionId === normalId);
    assert.equal(linked.action, 'pinned');
    assert.equal(linked.protection, 'linked-plugin');
    assert.equal(localLinked.path, linkedPath, 'linked local-plugin folder must not move');
    assert.equal(localLinked.title, '侧栏新增 SKILLS-G 技能卡片入口', 'the registry title still follows the DSH title');
    assert.equal(JSON.parse(fs.readFileSync(path.join(linkedPath, '.dsh-project.json'), 'utf8')).title, '侧栏新增 SKILLS-G 技能卡片入口');
    assert.equal(normal.action, 'renamed');
    assert.equal(path.basename(localNormal.path), '普通会话的新标题');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('a full reconcile reattaches sessions that existed before their DSH workspace was created (Ungrouped repair)', async () => {
  const f = makeFixture();
  try {
    const a = 'session-5000abcd-0000-0000-0000-000000000005';
    const b = 'session-6000abcd-0000-0000-0000-000000000006';
    f.addSession(a, '早于工作区的会话');
    f.addSession(b, '');
    const { registry, manager } = makeManager(f);
    await registry.init();
    assert.deepEqual([...f.workspace.sessionIds], [], 'fixture starts with a workspace that has no members');
    const first = await manager.reconcile({ reason: 'migration' });
    assert.deepEqual(first.workspaceMembership.attached.map(x => x.sessionId).sort(), [a, b].sort());
    assert.deepEqual([...f.workspace.sessionIds].sort(), [a, b].sort());
    assert.equal(first.workspaceMembership.warnings.length, 0);
    const status = await manager.status();
    assert.ok(status.sessions.every(s => s.workspaceMember === true));
    const again = await manager.reconcile({ reason: 'idempotent' });
    assert.equal(again.workspaceMembership.attached.length, 0, 'membership repair is idempotent');
    const partial = await manager.reconcile({ only: [a], reason: 'title' });
    assert.deepEqual(partial.workspaceMembership, { attached: [], warnings: [] }, 'a single-session title sync does not scan workspace membership');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
