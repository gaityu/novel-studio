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
    const url = endpoint.startsWith('http') ? endpoint : `${this.baseUrl}${endpoint}`;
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
