/**
 * GitHub REST API client (browser-only, UTF-8 safe)
 */

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const clean = b64.replace(/\s/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

export class GitHubClient {
  constructor({ owner, repo, branch = 'main', token }) {
    this.owner = owner.trim();
    this.repo = repo.trim();
    this.branch = (branch || 'main').trim();
    this.token = token.trim();
    this.baseUrl = `https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
  }

  async request(endpoint, options = {}) {
    let url = endpoint.startsWith('http') ? endpoint : `${this.baseUrl}${endpoint}`;
    const method = (options.method || 'GET').toUpperCase();
    if (method === 'GET') {
      const sep = url.includes('?') ? '&' : '?';
      url = `${url}${sep}_ts=${Date.now()}`;
    }
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {}),
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const res = await fetch(url, {
      ...options,
      headers,
      cache: 'no-store',
    });

    if (!res.ok) {
      let detail = '';
      try {
        const errJson = await res.json();
        detail = errJson.message || '';
      } catch {
        detail = res.statusText;
      }
      const err = new Error(`GitHub API Error (${res.status}): ${detail}`);
      err.status = res.status;
      throw err;
    }

    if (res.status === 204) return null;
    return res.json();
  }

  /**
   * List all blobs in the branch recursively
   */
  async listFiles() {
    const branchData = await this.request(`/branches/${encodeURIComponent(this.branch)}`);
    const treeSha = branchData.commit.commit.tree.sha;
    const treeData = await this.request(`/git/trees/${treeSha}?recursive=1`);
    return (treeData.tree || [])
      .filter((item) => item.type === 'blob')
      .map((item) => ({ path: item.path, sha: item.sha, size: item.size || 0 }))
      .sort((a, b) => a.path.localeCompare(b.path, 'ja'));
  }

  /**
   * Read file content (optionally at a specific commit ref)
   */
  async getFile(path, ref = null) {
    const targetRef = ref || this.branch;
    const data = await this.request(`/contents/${encodePath(path)}?ref=${encodeURIComponent(targetRef)}`);
    if (Array.isArray(data)) {
      throw new Error('指定されたパスはディレクトリです');
    }
    let content = '';
    if (data.content) {
      content = base64ToUtf8(data.content);
    } else if (data.sha) {
      // Fallback for files > 1MB using Git Blobs API
      const blob = await this.request(`/git/blobs/${data.sha}`);
      content = base64ToUtf8(blob.content || '');
    }
    return {
      path: data.path,
      sha: data.sha,
      content,
    };
  }

  /**
   * Create or update a file
   */
  async saveFile(path, content, message, sha = null) {
    const body = {
      message: message || `Update ${path}`,
      content: utf8ToBase64(content),
      branch: this.branch,
    };
    if (sha) {
      body.sha = sha;
    }
    const res = await this.request(`/contents/${encodePath(path)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return {
      path: res.content.path,
      sha: res.content.sha,
      commitSha: res.commit.sha,
    };
  }

  /**
   * Commit multiple files in a single clean Git commit using Git Data API,
   * with automatic fallback to Contents API if Git Data API fails.
   * files: Array<{ path: string, content: string }>
   */
  async commitFiles(files, message) {
    if (!files || files.length === 0) return null;
    const commitMsg = message || `Update ${files.length} file(s)`;

    try {
      // 1. Get latest commit on branch (always fresh via _ts cache buster)
      const refData = await this.request(`/git/ref/heads/${encodeURIComponent(this.branch)}`);
      const latestCommitSha = refData.object.sha;
      const latestCommit = await this.request(`/git/commits/${latestCommitSha}`);
      const baseTreeSha = latestCommit.tree.sha;

      // 2. Create blobs for each file
      const treeItems = [];
      for (const f of files) {
        const blob = await this.request('/git/blobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content: utf8ToBase64(f.content),
            encoding: 'base64',
          }),
        });
        treeItems.push({
          path: f.path,
          mode: '100644',
          type: 'blob',
          sha: blob.sha,
        });
      }

      // 3. Create new tree
      const newTree = await this.request('/git/trees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base_tree: baseTreeSha,
          tree: treeItems,
        }),
      });

      // 4. Create single commit
      const newCommit = await this.request('/git/commits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: commitMsg,
          tree: newTree.sha,
          parents: [latestCommitSha],
        }),
      });

      // 5. Update branch reference
      await this.request(`/git/refs/heads/${encodeURIComponent(this.branch)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sha: newCommit.sha,
          force: false,
        }),
      });

      return {
        commitSha: newCommit.sha,
        treeItems,
      };
    } catch (gitDataErr) {
      // Fallback to standard Contents API (fetches latest SHA per file)
      console.warn('Git Data API failed, falling back to Contents API:', gitDataErr);
      let lastCommitSha = null;
      for (const f of files) {
        let currentSha = null;
        try {
          const existing = await this.getFile(f.path);
          currentSha = existing.sha;
        } catch (err) {
          if (err.status !== 404) throw err;
        }
        const res = await this.saveFile(f.path, f.content, commitMsg, currentSha);
        lastCommitSha = res.commitSha;
      }
      return { commitSha: lastCommitSha, fallback: true };
    }
  }

  /**
   * Fetch commit history for a specific file
   */
  async getCommits(path, perPage = 20) {
    const data = await this.request(
      `/commits?sha=${encodeURIComponent(this.branch)}&path=${encodeURIComponent(path)}&per_page=${perPage}`
    );
    return (data || []).map((c) => ({
      sha: c.sha,
      shortSha: c.sha.slice(0, 7),
      message: (c.commit.message || '').split('\n')[0],
      date: c.commit.author?.date || c.commit.committer?.date || '',
      author: c.commit.author?.name || '',
    }));
  }
}
