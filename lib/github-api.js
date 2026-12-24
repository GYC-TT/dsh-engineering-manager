import path from 'node:path';
import { canonicalPath } from './util.js';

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
  const head = status.head.hash;
  const raw = (await git.git(projectPath, ['cat-file', '-p', head], { maxBuffer: 4 * 1024 * 1024 })).stdout.toString('utf8');
  const commit = parseCommitRaw(raw);
  if (commit.parents.length > 1) throw new Error('当前提交为合并提交；GitHub API 传输回退仅支持线性提交历史，请改用普通 git push');

  const branch = status.branch;
  const remoteBranch = await tryRemote(gh, `repos/${repoRef.owner}/${repoRef.repo}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`);
  const remoteHead = remoteBranch?.object?.sha || null;
  if (remoteHead === head) return { pushed: false, upToDate: true, transport: 'github-api', remoteSha: head, localHead: head, shaMatched: true, branch, blobsUploaded: 0 };
  if (remoteHead && remoteHead !== commit.parents[0]) {
    throw new Error(`远程 ${repoRef.full}@${branch} 指向 ${remoteHead.slice(0, 10)}，既不是本地 HEAD 也不是其直接父提交；拒绝用 API 覆盖或制造分叉。`);
  }
  if (!remoteHead && commit.parents.length > 0) {
    throw new Error('远程分支为空但本地提交已有父提交；API 传输回退仅支持把单个根提交上传到空仓库，请先改用普通 git push。');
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
  const tree = []; let blobsUploaded = 0; let totalBytes = 0;
  for (const entry of entries) {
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
    tree.push({ path: entry.path, mode: entry.mode, type: 'blob', sha: remoteSha });
  }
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
    throw new Error(`GitHub API 返回的提交 ${createdCommit.sha.slice(0, 10)} 与本地 ${head.slice(0, 10)} 不一致（GitHub 可能把提交时区归一化），为避免本地/远程历史分叉，尚未更新远程分支。请使用普通 git push；或把本地提交的时区调整为 UTC 后重新上传。`)
  }
  if (remoteHead) {
    await gh.apiJsonInput('PATCH', `repos/${repoRef.owner}/${repoRef.repo}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, { sha: createdCommit.sha, force: false }, { timeoutMs });
  } else {
    await gh.apiJsonInput('POST', `repos/${repoRef.owner}/${repoRef.repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: createdCommit.sha }, { timeoutMs });
  }
  // Let local Git know the upstream ref equals the just-updated remote commit.
  try {
    await git.git(projectPath, ['update-ref', `refs/remotes/origin/${branch}`, createdCommit.sha, '']);
    await git.git(projectPath, ['config', 'branch.' + branch + '.remote', 'origin']);
    await git.git(projectPath, ['config', 'branch.' + branch + '.merge', `refs/heads/${branch}`]);
  } catch {}
  return {
    pushed: true, upToDate: false, transport: 'github-api', remoteSha: createdCommit.sha, localHead: head, shaMatched: true,
    branch, blobsUploaded, filesInTree: tree.length, totalBytes, repo: repoRef.full, repoUrl: repoRef.htmlUrl,
  };
}
