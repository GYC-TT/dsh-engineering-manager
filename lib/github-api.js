import path from 'node:path';
import crypto from 'node:crypto';
import { canonicalPath, mapLimit } from './util.js';

/**
 * Parse an HTTPS/SSH GitHub remote URL into owner/repo.
 */
export function parseGithubRemote(remoteUrl) {
  if (typeof remoteUrl !== 'string') return null;
  const text = remoteUrl.trim();
  let m = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(text);
  if (!m) m = /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(text);
  if (!m) return null;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(m[1]) || !/^[A-Za-z0-9._-]{1,100}$/.test(m[2]) || m[2] === '.' || m[2] === '..') return null;
  return { owner: m[1], repo: m[2], full: `${m[1]}/${m[2]}`, htmlUrl: `https://github.com/${m[1]}/${m[2]}` };
}

function parseIdentity(line) {
  const m = /^(.*?) <([^<>]+)> (\d+) ([+-]\d{4})$/.exec(line);
  if (!m) throw new Error(`无法解析提交身份行：${line}`);
  return { name: m[1], email: m[2], epoch: Number(m[3]), tz: m[4] };
}
function offsetMinutes(tz) { const sign = tz[0] === '-' ? -1 : 1; return sign * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3, 5))); }
function isoInOriginalZone(epoch, tz) {
  const localMs = epoch * 1000 + offsetMinutes(tz) * 60000;
  const iso = new Date(localMs).toISOString().slice(0, 19);
  return `${iso}${tz[0]}${tz.slice(1, 3)}:${tz.slice(3, 5)}`;
}
function parseCommitRaw(raw) {
  const split = raw.indexOf('\n\n');
  if (split < 0) throw new Error('提交对象格式异常');
  const headersRaw = raw.slice(0, split).split('\n');
  const message = raw.slice(split + 2);
  const parents = []; let tree = null; let author = null; let committer = null;
  for (const line of headersRaw) {
    if (line.startsWith(' ')) continue;
    if (line.startsWith('tree ')) tree = line.slice(5).trim();
    else if (line.startsWith('parent ')) parents.push(line.slice(7).trim());
    else if (line.startsWith('author ')) author = parseIdentity(line.slice(7));
    else if (line.startsWith('committer ')) committer = parseIdentity(line.slice(10));
  }
  if (!tree || !author || !committer) throw new Error('提交对象缺少必要字段');
  return { tree, parents, author, committer, message };
}

function parseTreeEntries(buffer) {
  const entries = []; let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] !== 0) continue;
    const record = buffer.subarray(start, i).toString('utf8'); start = i + 1;
    const tab = record.indexOf('\t'); if (tab < 0) continue;
    const [mode, type, sha] = record.slice(0, tab).trim().split(/\s+/);
    const rel = record.slice(tab + 1);
    entries.push({ mode, type, sha, path: rel });
  }
  return entries;
}

function commitObjectSha(raw) {
  const payload = Buffer.from(raw, 'utf8');
  return crypto.createHash('sha1').update(`commit ${payload.length}\0`).update(payload).digest('hex');
}
function tzText(minutes) {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}${String(abs % 60).padStart(2, '0')}`;
}
function reconstructApiCommit({ tree, parents, author, committer, message, targetSha, withFinalNewline = false }) {
  const authorEpoch = Math.floor(Date.parse(author.date) / 1000);
  const committerEpoch = Math.floor(Date.parse(committer.date) / 1000);
  const candidateMessages = [message];
  if (!message.endsWith('\n')) candidateMessages.push(message + '\n');
  for (const msg of candidateMessages) {
    for (let offset = -12 * 60; offset <= 14 * 60; offset += 15) {
      const tz = tzText(offset);
      const lines = [`tree ${tree}`, ...parents.map(p => `parent ${p}`)];
      lines.push(`author ${author.name} <${author.email}> ${authorEpoch} ${tz}`);
      lines.push(`committer ${committer.name} <${committer.email}> ${committerEpoch} ${tz}`);
      const raw = lines.join('\n') + '\n\n' + msg;
      if (commitObjectSha(raw) === targetSha) return raw;
    }
  }
  return null;
}

/** Rewrite the single unpushed root commit to sit on the API-bootstrapped root. */
async function rewriteRootParent({ git, projectPath, oldHead, raw, newParent }) {
  if (!raw.startsWith('tree ')) throw new Error('无法重写根提交：缺少 tree 头');
  const newline = raw.indexOf('\n');
  const rewritten = raw.slice(0, newline + 1) + `parent ${newParent}\n` + raw.slice(newline + 1);
  const wr = await git.raw(projectPath, ['hash-object', '-t', 'commit', '-w', '--stdin'], { input: Buffer.from(rewritten, 'utf8') });
  const newHead = wr.stdout.toString('utf8').trim();
  if (!/^[0-9a-f]{40}$/.test(newHead)) throw new Error('无法在本地写入重写后的根提交');
  const upd = await git.raw(projectPath, ['update-ref', 'HEAD', newHead, oldHead]);
  if (upd.code !== 0) throw new Error(`无法将本地分支切换到 API 引导后的提交：${upd.stderr}`);
  return newHead;
}

/**
 * A brand-new GitHub repository rejects Git Data API blob writes with 409
 * "Git Repository is empty." Contents API can create its first commit. Since
 * that bootstrap root exists only remotely, adopt it locally, then rewrite the
 * single unpushed local root commit to sit on it. The file snapshot is unchanged.
 */
async function bootstrapEmptyRemoteViaApi({ git, gh, projectPath, repoRef, branch, localHead, localCommit, timeoutMs }) {
  const status = await git.gitStatus(projectPath);
  if (status.commitCount !== 1) throw new Error('空远程的 API 引导仅支持本地只有 1 个根提交的新仓库；当前本地有 ' + status.commitCount + ' 个提交。请等 github.com HTTPS 可达后执行普通 git push。');
  const entries = parseTreeEntries((await git.git(projectPath, ['ls-tree', '-z', 'HEAD'], { maxBuffer: 8 * 1024 * 1024 })).stdout);
  const eligible = entries.filter(e => e.type === 'blob' && e.mode === '100644' && !e.path.includes('/'));
  const preferred = ['.gitignore', 'README.md', 'readme.md', 'package.json', 'AGENTS.md'].map(name => eligible.find(e => e.path === name)).filter(Boolean);
  const chosen = preferred[0] || eligible[0];
  if (!chosen) throw new Error('找不到位于仓库根目录且适合作为引导提交的普通文件；无法在空远程上使用 API 传输。');
  const blob = (await git.git(projectPath, ['cat-file', 'blob', chosen.sha], { maxBuffer: 64 * 1024 * 1024 })).stdout;
  const put = await gh.apiJsonInput('PUT', `repos/${repoRef.owner}/${repoRef.repo}/contents/${chosen.path.split('/').map(encodeURIComponent).join('/')}`, {
    message: 'chore: initialize repository', content: blob.toString('base64'), branch,
    author: { name: localCommit.author.name, email: localCommit.author.email }, committer: { name: localCommit.committer.name, email: localCommit.committer.email },
  }, { timeoutMs });
  const rootSha = put?.commit?.sha;
  if (!rootSha) throw new Error('GitHub Contents API 未返回引导提交');
  const remoteCommit = await gh.apiJson(`repos/${repoRef.owner}/${repoRef.repo}/git/commits/${rootSha}`);
  if (!remoteCommit || !remoteCommit.tree?.sha || (remoteCommit.parents || []).length) throw new Error('GitHub 引导提交状态异常');
  const mktree = await git.git(projectPath, ['mktree'], { input: Buffer.from(`100644 blob ${chosen.sha}\t${chosen.path}\n`, 'utf8') });
  const localTreeSha = mktree.stdout.toString('utf8').trim();
  if (localTreeSha !== remoteCommit.tree.sha) throw new Error('引导提交的远程树与本地单文件树不一致，无法无损采用远程引导提交');
  const raw = reconstructApiCommit({ tree: remoteCommit.tree.sha, parents: [], author: remoteCommit.author, committer: remoteCommit.committer, message: remoteCommit.message, targetSha: rootSha });
  if (!raw) throw new Error('无法重建 GitHub 引导提交对象；远程已初始化但本地未改写，请用普通 git push/fetch 处理');
  await git.git(projectPath, ['hash-object', '-t', 'commit', '-w', '--stdin'], { input: Buffer.from(raw, 'utf8') });
  const newHead = await rewriteRootParent({ git, projectPath, oldHead: localHead, raw: (await git.git(projectPath, ['cat-file', '-p', localHead])).stdout.toString('utf8'), newParent: rootSha });
  return { remoteRoot: rootSha, newHead, bootstrapFile: chosen.path };
}

async function tryRemote(gh, endpoint) {
  try { return await gh.apiJson(endpoint); }
  catch (error) {
    const message = String(error?.message || error);
    if (/empty|409|404|Not Found/i.test(message)) return null;
    throw error;
  }
}

/**
 * Mirror the current local HEAD to GitHub using the Git Data API through gh.
 * This is a transport fallback for networks where https://github.com is not
 * reachable but api.github.com is. It only fast-forwards a branch whose remote
 * head is empty or equal to HEAD or HEAD's direct parent. It never force-updates.
 *
 * A remote commit is written only when its SHA matches the local HEAD SHA, so
 * local and remote histories remain identical; otherwise the function throws
 * before updating the branch reference. (GitHub normalises timezone text in
 * commit objects, so commits with non-UTC timezones may require the normal git
 * HTTPS transport instead.)
 */
export async function mirrorHeadViaApi({ git, gh, projectPath, remoteUrl, timeoutMs = 120000 }) {
  projectPath = canonicalPath(projectPath);
  const repoRef = parseGithubRemote(remoteUrl);
  if (!repoRef) throw new Error('远程 origin 不是 GitHub HTTPS/SSH 地址');
  const status = await git.gitStatus(projectPath);
  if (!status.initialized || !status.head) throw new Error('本地仓库没有可上传的提交');
  if (!status.branch || status.branch === 'HEAD') throw new Error('当前处于 detached HEAD，拒绝 API 上传；请先切到分支');
  let head = status.head.hash;
  let raw = (await git.git(projectPath, ['cat-file', '-p', head], { maxBuffer: 4 * 1024 * 1024 })).stdout.toString('utf8');
  let commit = parseCommitRaw(raw);
  if (commit.parents.length > 1) throw new Error('当前提交为合并提交；GitHub API 传输回退仅支持线性提交历史，请改用普通 git push');

  const branch = status.branch;
  const remoteBranch = await tryRemote(gh, `repos/${repoRef.owner}/${repoRef.repo}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`);
  let remoteHead = remoteBranch?.object?.sha || null;
  async function syncLocalTracking(sha) {
    try {
      await git.git(projectPath, ['update-ref', `refs/remotes/origin/${branch}`, sha]);
      await git.git(projectPath, ['config', 'branch.' + branch + '.remote', 'origin']);
      await git.git(projectPath, ['config', 'branch.' + branch + '.merge', `refs/heads/${branch}`]);
    } catch {}
  }
  if (remoteHead === head) {
    await syncLocalTracking(head);
    return { pushed: false, upToDate: true, transport: 'github-api', remoteSha: head, localHead: head, shaMatched: true, branch, blobsUploaded: 0 };
  }
  let bootstrap = null;
  if (!remoteHead) {
    if (commit.parents.length > 0) throw new Error('远程分支为空但本地提交已有父提交；API 传输回退仅支持把单个根提交上传到空仓库，请先改用普通 git push。');
    bootstrap = await bootstrapEmptyRemoteViaApi({ git, gh, projectPath, repoRef, branch, localHead: head, localCommit: commit, timeoutMs });
    remoteHead = bootstrap.remoteRoot;
    head = bootstrap.newHead;
    raw = (await git.git(projectPath, ['cat-file', '-p', head], { maxBuffer: 4 * 1024 * 1024 })).stdout.toString('utf8');
    commit = parseCommitRaw(raw);
  }
  if (remoteHead && remoteHead !== commit.parents[0]) {
    throw new Error(`远程 ${repoRef.full}@${branch} 指向 ${remoteHead.slice(0, 10)}，既不是本地 HEAD 也不是其直接父提交；拒绝用 API 覆盖或制造分叉。`);
  }

  let remoteTreeMap = null;
  if (remoteHead) {
    try {
      const remoteCommit = await gh.apiJson(`repos/${repoRef.owner}/${repoRef.repo}/git/commits/${remoteHead}`);
      const remoteTree = await gh.apiJson(`repos/${repoRef.owner}/${repoRef.repo}/git/trees/${remoteCommit.tree.sha}?recursive=1`);
      if (remoteTree && remoteTree.truncated !== true && Array.isArray(remoteTree.tree)) {
        remoteTreeMap = new Map(remoteTree.tree.filter(e => e.type === 'blob').map(e => [e.path, e.sha]));
      }
    } catch {}
  }

  const entries = parseTreeEntries((await git.git(projectPath, ['ls-tree', '-r', '-z', 'HEAD'], { maxBuffer: 32 * 1024 * 1024 })).stdout);
  if (entries.length === 0) throw new Error('本地提交没有文件，无需上传');
  if (entries.length > 5000) throw new Error('文件数量超过 API 传输回退上限（5000）；请改用普通 git push');
  let blobsUploaded = 0; let totalBytes = 0;
  // Upload independent blobs with bounded concurrency. Keeping the returned
  // array in entries order preserves the canonical Git tree ordering.
  const tree = await mapLimit(entries, 4, async (entry) => {
    if (entry.type !== 'blob' || !['100644', '100755', '120000'].includes(entry.mode)) throw new Error(`API 传输回退不支持条目 ${entry.path}（type=${entry.type}, mode=${entry.mode}）`);
    let remoteSha = remoteTreeMap?.get(entry.path);
    if (remoteSha !== entry.sha) {
      const blob = (await git.git(projectPath, ['cat-file', 'blob', entry.sha], { maxBuffer: 64 * 1024 * 1024 })).stdout;
      if (blob.length > 50 * 1024 * 1024) throw new Error(`文件 ${entry.path} 超过 GitHub API 单文件 50MB 上限`);
      totalBytes += blob.length;
      const created = await gh.apiJsonInput('POST', `repos/${repoRef.owner}/${repoRef.repo}/git/blobs`, { content: blob.toString('base64'), encoding: 'base64' }, { timeoutMs });
      if (!created?.sha) throw new Error(`创建 GitHub blob 失败：${entry.path}`);
      remoteSha = created.sha; blobsUploaded++;
    }
    return { path: entry.path, mode: entry.mode, type: 'blob', sha: remoteSha };
  });
  const createdTree = await gh.apiJsonInput('POST', `repos/${repoRef.owner}/${repoRef.repo}/git/trees`, { tree }, { timeoutMs });
  if (!createdTree?.sha) throw new Error('GitHub API 未返回树对象');
  const apiAuthor = { name: commit.author.name, email: commit.author.email, date: isoInOriginalZone(commit.author.epoch, commit.author.tz) };
  const apiCommitter = { name: commit.committer.name, email: commit.committer.email, date: isoInOriginalZone(commit.committer.epoch, commit.committer.tz) };
  const createdCommit = await gh.apiJsonInput('POST', `repos/${repoRef.owner}/${repoRef.repo}/git/commits`, {
    message: commit.message.replace(/\n$/, ''), tree: createdTree.sha, parents: remoteHead ? [remoteHead] : [], author: apiAuthor, committer: apiCommitter,
  }, { timeoutMs });
  if (!createdCommit?.sha) throw new Error('GitHub API 未返回提交对象');
  const shaMatched = createdCommit.sha === head;
  if (!shaMatched) {
    throw new Error(`GitHub API 返回的提交 ${createdCommit.sha.slice(0, 10)} 与本地 ${head.slice(0, 10)} 不一致（GitHub 可能删去了提交说明末尾的换行或归一化了时区），为避免本地/远程历史分叉，尚未更新远程分支。请使用普通 git push，或通过本插件的 commit 动作重建一个与 API 格式一致的提交后重试。`)
  }
  if (remoteHead) {
    await gh.apiJsonInput('PATCH', `repos/${repoRef.owner}/${repoRef.repo}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, { sha: createdCommit.sha, force: false }, { timeoutMs });
  } else {
    await gh.apiJsonInput('POST', `repos/${repoRef.owner}/${repoRef.repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: createdCommit.sha }, { timeoutMs });
  }
  // Let local Git know the upstream ref equals the just-updated remote commit.
  await syncLocalTracking(createdCommit.sha);
  const result = {
    pushed: true, upToDate: false, transport: 'github-api', remoteSha: createdCommit.sha, localHead: head, shaMatched: true,
    branch, blobsUploaded, filesInTree: tree.length, totalBytes, repo: repoRef.full, repoUrl: repoRef.htmlUrl,
  };
  if (bootstrap) result.bootstrap = { file: bootstrap.bootstrapFile, remoteRoot: bootstrap.remoteRoot, note: '空仓库由 Contents API 引导首个提交；单个未推送的本地根提交已无内容变化地重写为以该引导提交为父提交。' };
  return result;
}
