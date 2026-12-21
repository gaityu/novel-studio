import { GitHubClient } from './github.js?v=20261222d';
import { buildDiff, escapeHtml } from './diff.js?v=20261222d';
import {
  generateCommentId,
  formatTimestamp,
  getCommentStatus,
  serializeCommentsMarkdown,
  parseCommentsMarkdown,
  buildAiPrompt,
} from './comments.js?v=20261222d';

const STORAGE_KEY_CONFIG = 'novel_studio_github_config_v1';
const STORAGE_KEY_THEME = 'novel_studio_theme_v1';
const STORAGE_KEY_DRAFTS_PREFIX = 'novel_studio_drafts_v1:';
const STORAGE_KEY_LAST_STATE_PREFIX = 'novel_studio_last_state_v1:';
const STORAGE_KEY_BOOKMARKS_PREFIX = 'novel_studio_bookmarks_v1:';
const STORAGE_KEY_SECTIONS_PREFIX = 'novel_studio_sections_v1:';
const STORAGE_KEY_STAMPS = 'novel_studio_stamps_v1';

const DEFAULT_STAMPS = [
  '描写を足す',
  '削る・簡潔に',
  '心理描写を深める',
  'テンポを上げる',
  '口調・キャラブレ確認',
  '表現が不自然',
  '前後と整合性確認',
  '情景・空気感を足す',
];

const DEMO_FILES = {
  'chapters/01_prologue.md': `# 第一話　雨上がりの駅舎

　プラットフォームの屋根から落ちる雫が、アスファルトに小さな波紋を広げていた。
　｜暁斗《あきと》は改札の手前で立ち止まり、濡れた切符をポケットの奥へ押し込んだ。

「本当に、これでよかったのか？」

　誰にともなく呟いた声は、遠くを走る最終電車の走行音にかき消された。
　振り返れば、街の灯りはまだ温かく見えた。けれど、あの部屋に戻る理由だけは、もうどこにも残っていなかった。

　ポケットの中でスマートフォンが短く震える。画面には見覚えのある名前が浮かんでいた。`,
  'settings/characters.md': `# キャラクター設定

## 暁斗（あきと）
- 年齢：24歳
- 性格：慎重だが、一度決めたら頑固。
- 口調：独白は少し硬め。親しい相手には砕ける。

## 紗良（さら）
- 年齢：23歳
- 役割：暁斗の幼馴染。物語の冒頭でメッセージを送ってくる人物。
- 秘密：暁斗が街を出る本当の理由をすでに知っている。`,
  'REVIEW_COMMENTS.md': `# 小説レビューコメント

> このファイルは Novel Studio により自動管理されています。

## chapters/01_prologue.md

### [open] L6 | 2026-12-15 01:00 <!-- id:demo_c1 -->
> 「本当に、これでよかったのか？」

独白が少し直接的すぎるかも。迷いを仕草や情景で表現したい。
`,
};

const DEMO_HISTORY = {
  'chapters/01_prologue.md': [
    {
      sha: 'demo_v2',
      shortSha: 'a1b2c3d',
      message: '第1話：スマートフォンの描写を追加',
      date: '2026-12-15T00:30:00Z',
      author: 'AI Writer',
      content: DEMO_FILES['chapters/01_prologue.md'],
    },
    {
      sha: 'demo_v1',
      shortSha: '9f8e7d6',
      message: '第1話：初稿作成',
      date: '2026-12-14T22:10:00Z',
      author: 'AI Writer',
      content: `# 第一話　雨の駅

　プラットフォームの屋根から雨が落ちていた。
　暁斗は改札の手前で立ち止まり、切符をポケットにしまった。

「本当に、これでよかったのか？」

　誰にともなく呟いた声は、電車の音にかき消された。
　振り返れば街の灯りが見えたが、戻る理由はもうなかった。`,
    },
  ],
};

// App State
const state = {
  view: window.innerWidth <= 820 ? 'preview' : 'both', // base view: both | editor | preview
  splitEnabled: false,
  diffEnabled: false,
  secondaryMode: 'preview', // preview | editor
  isVertical: false,
  isDemo: true,
  config: {
    owner: '',
    repo: '',
    branch: 'main',
    token: '',
    commentFile: 'REVIEW_COMMENTS.md',
  },
  client: null,
  files: [], // [{ path, sha }]
  currentFile: null, // { path, sha, savedContent, content }
  secondaryFile: null, // { path, sha, savedContent, content }
  commits: [], // commit list for currentFile
  diffBaseKey: 'saved', // 'saved' or commit sha
  diffBaseContent: '',
  diffHeadKey: 'current', // 'current' or commit sha
  diffHeadContent: '',
  diffLayout: window.innerWidth <= 820 ? 'unified' : 'side-by-side',
  diffOnlyChanges: false,
  diffCommentMode: 'all', // 'all' | 'open' | 'off'
  diffHunkCount: 0,
  diffHunkCursor: -1,
  comments: [],
  commentsSha: null,
  commentsDirty: false,
  editingCommentId: null,
  draftFiles: new Map(), // path -> draft content (unsynced local saves)
  fontSize: 16,
  searchMatches: [],
  searchIndex: -1,
  openFolders: new Set(),
};

// DOM References
const $ = (id) => document.getElementById(id);

const els = {
  appShell: $('app'),
  btnExitZen: $('btn-exit-zen'),
  repoBadge: $('repo-badge'),
  sidebar: $('sidebar'),
  drawerBackdrop: $('drawer-backdrop'),
  fileFilter: $('file-filter'),
  fileTree: $('file-tree'),
  currentFilePath: $('current-file-path'),
  fileStatusPill: $('file-status-pill'),
  btnSections: $('btn-sections'),
  btnJumpBookmark: $('btn-jump-bookmark'),
  sectionsModal: $('sections-modal'),
  sectionsModalTitle: $('sections-modal-title'),
  sectionsList: $('sections-list'),
  unsavedDot: $('unsaved-dot'),
  btnSave: $('btn-save'),
  btnSaveLabel: $('btn-save-label'),
  commitFilesList: $('commit-files-list'),

  panesContainer: $('panes-container'),
  paneEditor: $('pane-editor'),
  paneReview: $('pane-review'),
  paneSecondary: $('pane-secondary'),
  paneDiff: $('pane-diff'),
  paneVertical: $('pane-vertical'),

  editorTextarea: $('editor-textarea'),
  reviewParagraphs: $('review-paragraphs'),
  secondaryTextarea: $('secondary-textarea'),
  secondaryPreview: $('secondary-preview'),
  secondaryPreviewContent: $('secondary-preview-content'),
  secondaryFileLabel: $('secondary-file-label'),
  secondaryFileSelect: $('secondary-file-select'),

  splitFileControls: $('split-file-controls'),
  diffControls: $('diff-controls'),
  diffBaseSelect: $('diff-base-select'),
  diffHeadSelect: $('diff-head-select'),
  btnDiffOnlyChanges: $('btn-diff-only-changes'),
  btnDiffShowComments: $('btn-diff-show-comments'),
  btnDiffPrev: $('btn-diff-prev'),
  btnDiffNext: $('btn-diff-next'),
  diffHunkPos: $('diff-hunk-pos'),
  btnDiffLayout: $('btn-diff-layout'),
  btnRestoreBase: $('btn-restore-base'),
  diffSummary: $('diff-summary'),
  diffSectionsBar: $('diff-sections-bar'),
  diffView: $('diff-view'),

  btnVerticalToggle: $('btn-vertical-toggle'),
  btnSplitToggle: $('btn-split-toggle'),
  btnDiffToggle: $('btn-diff-toggle'),
  verticalContent: $('vertical-content'),

  commentsPanel: $('comments-panel'),
  commentsList: $('comments-list'),
  commentCountBadge: $('comment-count-badge'),
  filterCurrentFile: $('filter-current-file'),
  filterShowResolved: $('filter-show-resolved'),

  historyPanel: $('history-panel'),
  historyList: $('history-list'),

  searchBar: $('search-bar'),
  searchInput: $('search-input'),
  replaceInput: $('replace-input'),
  searchRegex: $('search-regex'),
  searchCount: $('search-count'),

  statChars: $('stat-chars'),
  statLines: $('stat-lines'),
  statSelection: $('stat-selection'),
  statusMessage: $('status-message'),

  commentModal: $('comment-modal'),
  commentQuotePreview: $('comment-quote-preview'),
  commentRangeLabel: $('comment-range-label'),
  commentLineInput: $('comment-line-input'),
  commentEndLineInput: $('comment-endline-input'),
  commentBodyInput: $('comment-body-input'),
  selectionCommentBar: $('selection-comment-bar'),
  selectionCommentMeta: $('selection-comment-meta'),
  btnSelectionCommentGo: $('btn-selection-comment-go'),
  modalPaneComment: $('modal-pane-comment'),
  modalPaneEditline: $('modal-pane-editline'),
  lineEditInput: $('line-edit-input'),
  btnCommentSubmit: $('btn-comment-submit'),
  btnLineEditSubmit: $('btn-line-edit-submit'),
  btnLineDelete: $('btn-line-delete'),
  btnSetBookmark: $('btn-set-bookmark'),
  commentStamps: $('comment-stamps'),
  btnAddStamp: $('btn-add-stamp'),

  commitModal: $('commit-modal'),
  commitMessageInput: $('commit-message-input'),

  newfileModal: $('newfile-modal'),
  newfilePathInput: $('newfile-path-input'),

  settingsModal: $('settings-modal'),
  cfgOwner: $('cfg-owner'),
  cfgRepo: $('cfg-repo'),
  cfgBranch: $('cfg-branch'),
  cfgCommentFile: $('cfg-comment-file'),
  cfgToken: $('cfg-token'),

  toastContainer: $('toast-container'),
};

// Utilities
function showToast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  els.toastContainer.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3400);
}

function setStatus(msg) {
  els.statusMessage.textContent = msg;
}

function isMobile() {
  return window.innerWidth <= 820;
}

function formatDateShort(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getLineFromOffset(text, offset) {
  return text.slice(0, Math.max(0, offset)).split('\n').length;
}

function getCursorLine(textarea) {
  return getLineFromOffset(textarea.value, textarea.selectionStart || 0);
}

function formatLineRange(line, endLine) {
  const s = line || 1;
  const e = endLine && endLine > s ? endLine : s;
  return e > s ? `L${s}-L${e}` : `L${s}`;
}

function trimQuoteForStorage(text) {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (cleaned.length <= 240) return cleaned;
  return `${cleaned.slice(0, 140)} …… ${cleaned.slice(-70)}`;
}

let pendingSelectionRange = null;

function findLineNumberFromNode(node, rootEl) {
  let cur = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  while (cur && cur !== rootEl) {
    if (cur.dataset && cur.dataset.line) {
      return parseInt(cur.dataset.line, 10) || null;
    }
    cur = cur.parentElement;
  }
  return null;
}

function updateFloatingSelectionBar() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !state.currentFile || !isPreviewVisible()) {
    pendingSelectionRange = null;
    els.selectionCommentBar?.classList.add('hidden');
    return;
  }
  const text = sel.toString().trim();
  if (!text) {
    pendingSelectionRange = null;
    els.selectionCommentBar?.classList.add('hidden');
    return;
  }
  const root = state.isVertical ? els.verticalContent : els.reviewParagraphs;
  const range = sel.getRangeAt(0);
  if (!root || !root.contains(range.commonAncestorContainer)) {
    pendingSelectionRange = null;
    els.selectionCommentBar?.classList.add('hidden');
    return;
  }

  // Collect all [data-line] elements intersecting the selection range for 100% accurate multi-paragraph bounds
  let minLine = Infinity;
  let maxLine = -Infinity;
  root.querySelectorAll('[data-line]').forEach((el) => {
    try {
      if (range.intersectsNode(el)) {
        const ln = parseInt(el.dataset.line, 10);
        if (!Number.isNaN(ln)) {
          if (ln < minLine) minLine = ln;
          if (ln > maxLine) maxLine = ln;
        }
      }
    } catch {
      // ignore
    }
  });

  if (minLine === Infinity) {
    const l1 = findLineNumberFromNode(sel.anchorNode, root);
    const l2 = findLineNumberFromNode(sel.focusNode, root);
    if (!l1 && !l2) {
      pendingSelectionRange = null;
      els.selectionCommentBar?.classList.add('hidden');
      return;
    }
    minLine = Math.min(l1 || l2, l2 || l1);
    maxLine = Math.max(l1 || l2, l2 || l1);
  }

  pendingSelectionRange = { startLine: minLine, endLine: maxLine, quote: trimQuoteForStorage(text) };
  if (els.selectionCommentMeta) {
    const charLen = text.replace(/\s+/g, '').length;
    els.selectionCommentMeta.textContent = `(${formatLineRange(minLine, maxLine)} / ${charLen}文字)`;
  }
  els.selectionCommentBar?.classList.remove('hidden');
}

// Revision Bookmarks (per repo + file, stored in localStorage)
function getBookmarkStorageKey() {
  if (state.isDemo) return `${STORAGE_KEY_BOOKMARKS_PREFIX}demo`;
  return `${STORAGE_KEY_BOOKMARKS_PREFIX}${state.config.owner}/${state.config.repo}/${state.config.branch}`;
}

function loadBookmarksMap() {
  try {
    const raw = localStorage.getItem(getBookmarkStorageKey());
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveBookmarksMap(map) {
  try {
    localStorage.setItem(getBookmarkStorageKey(), JSON.stringify(map));
  } catch {
    // ignore
  }
}

function getCurrentBookmarkLine() {
  if (!state.currentFile) return null;
  const map = loadBookmarksMap();
  const ln = map[state.currentFile.path];
  return typeof ln === 'number' && ln >= 1 ? ln : null;
}

function setCurrentBookmarkLine(lineNum) {
  if (!state.currentFile) return;
  const map = loadBookmarksMap();
  if (lineNum === null) {
    delete map[state.currentFile.path];
  } else {
    map[state.currentFile.path] = lineNum;
  }
  saveBookmarksMap(map);
  updateBookmarkJumpButton();
}

function updateBookmarkJumpButton() {
  if (!els.btnJumpBookmark) return;
  const bm = getCurrentBookmarkLine();
  if (bm) {
    els.btnJumpBookmark.textContent = `🔖 L${bm}へ`;
    els.btnJumpBookmark.classList.remove('hidden');
  } else {
    els.btnJumpBookmark.classList.add('hidden');
  }
}

// Section Progress (heading-level checkboxes for non-linear revision)
function getSectionsStorageKey() {
  if (state.isDemo) return `${STORAGE_KEY_SECTIONS_PREFIX}demo`;
  return `${STORAGE_KEY_SECTIONS_PREFIX}${state.config.owner}/${state.config.repo}/${state.config.branch}`;
}

function loadAllCheckedSections() {
  try {
    const raw = localStorage.getItem(getSectionsStorageKey());
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveAllCheckedSections(map) {
  try {
    localStorage.setItem(getSectionsStorageKey(), JSON.stringify(map));
  } catch {
    // ignore
  }
}

function getCheckedSectionsSetForCurrentFile() {
  if (!state.currentFile) return new Set();
  const all = loadAllCheckedSections();
  const arr = all[state.currentFile.path];
  return new Set(Array.isArray(arr) ? arr : []);
}

function setCheckedSectionsForCurrentFile(set) {
  if (!state.currentFile) return;
  const all = loadAllCheckedSections();
  if (set.size === 0) {
    delete all[state.currentFile.path];
  } else {
    all[state.currentFile.path] = Array.from(set);
  }
  saveAllCheckedSections(all);
  updateSectionsButton();
}

function parseSectionsFromContent(content) {
  if (!content) return [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let inFence = false;
  const seenCount = new Map();
  lines.forEach((raw, idx) => {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const m = raw.match(/^(#{1,4})\s+(.+?)\s*$/);
    if (!m) return;
    const level = m[1].length;
    const title = m[2].trim();
    const occ = (seenCount.get(title) || 0) + 1;
    seenCount.set(title, occ);
    sections.push({
      line: idx + 1,
      level,
      title,
      key: `${level}:${title}#${occ}`,
    });
  });
  return sections;
}

function updateSectionsButton() {
  if (!els.btnSections) return;
  if (!state.currentFile) {
    els.btnSections.classList.add('hidden');
    return;
  }
  const sections = parseSectionsFromContent(state.currentFile.content);
  if (sections.length === 0) {
    els.btnSections.classList.add('hidden');
    return;
  }
  const checked = getCheckedSectionsSetForCurrentFile();
  const doneCount = sections.filter((s) => checked.has(s.key)).length;
  els.btnSections.textContent = `📑 ${doneCount}/${sections.length}済`;
  els.btnSections.classList.remove('hidden');
}

function renderSectionsModal() {
  if (!state.currentFile || !els.sectionsList) return;
  const sections = parseSectionsFromContent(state.currentFile.content);
  const checked = getCheckedSectionsSetForCurrentFile();
  const doneCount = sections.filter((s) => checked.has(s.key)).length;

  if (els.sectionsModalTitle) {
    els.sectionsModalTitle.textContent = `セクション推敲進捗 (${doneCount}/${sections.length}済)`;
  }

  els.sectionsList.innerHTML = '';
  if (sections.length === 0) {
    els.sectionsList.innerHTML = '<div class="empty-state">見出し（# / ## / ###）が見つかりません</div>';
    return;
  }

  for (const s of sections) {
    const isDone = checked.has(s.key);
    const row = document.createElement('div');
    row.className = `section-item${isDone ? ' done' : ''}`;
    if (s.level > 1) {
      row.style.marginLeft = `${(s.level - 1) * 12}px`;
    }

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = isDone;
    cb.addEventListener('change', () => {
      const next = getCheckedSectionsSetForCurrentFile();
      if (cb.checked) next.add(s.key);
      else next.delete(s.key);
      setCheckedSectionsForCurrentFile(next);
      renderSectionsModal();
      if (isPreviewVisible()) {
        if (state.isVertical) renderVerticalView(false);
        else renderReviewView();
      }
    });

    const titleEl = document.createElement('span');
    titleEl.className = 'section-item-title';
    titleEl.textContent = s.title;
    titleEl.title = `クリックで L${s.line} へ移動`;
    titleEl.addEventListener('click', () => {
      els.sectionsModal?.classList.add('hidden');
      jumpToLine(s.line);
    });

    const lineEl = document.createElement('span');
    lineEl.className = 'section-item-line';
    lineEl.textContent = `L${s.line}`;

    row.appendChild(cb);
    row.appendChild(titleEl);
    row.appendChild(lineEl);
    els.sectionsList.appendChild(row);
  }
}

// Comment Stamps (customizable quick comment chips)
function loadStamps() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_STAMPS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [...DEFAULT_STAMPS];
}

function saveStamps(stamps) {
  try {
    localStorage.setItem(STORAGE_KEY_STAMPS, JSON.stringify(stamps));
  } catch {
    // ignore
  }
}

function renderStamps() {
  if (!els.commentStamps) return;
  const stamps = loadStamps();
  els.commentStamps.innerHTML = '';
  stamps.forEach((label, idx) => {
    const chip = document.createElement('span');
    chip.className = 'stamp-chip';
    chip.textContent = label;
    chip.addEventListener('click', () => {
      const cur = els.commentBodyInput.value;
      els.commentBodyInput.value = cur ? `${cur}${cur.endsWith('\n') ? '' : '、'}${label}` : label;
      els.commentBodyInput.focus();
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'stamp-chip-del';
    del.title = 'このスタンプを削除';
    del.textContent = '×';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = loadStamps().filter((_, i) => i !== idx);
      saveStamps(next);
      renderStamps();
    });

    chip.appendChild(del);
    els.commentStamps.appendChild(chip);
  });
}

function getLineText(content, lineNum) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  return lines[Math.max(0, Math.min(lines.length - 1, lineNum - 1))] || '';
}

function jumpToLine(lineNum) {
  if (!state.currentFile) return;
  const lines = els.editorTextarea.value.split('\n');
  let offset = 0;
  for (let i = 0; i < Math.min(lineNum - 1, lines.length); i++) {
    offset += lines[i].length + 1;
  }
  const lineLen = (lines[lineNum - 1] || '').length;
  if (state.view === 'preview') {
    const container = state.isVertical ? els.verticalContent : els.reviewParagraphs;
    const target = container.querySelector(`[data-line="${lineNum}"]`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      return;
    }
  }
  if (state.view === 'diff') {
    setView(isMobile() ? 'editor' : 'both');
  }
  els.editorTextarea.focus();
  els.editorTextarea.setSelectionRange(offset, offset + lineLen);
  const ratio = Math.max(0, (lineNum - 3) / Math.max(1, lines.length));
  els.editorTextarea.scrollTop = els.editorTextarea.scrollHeight * ratio;
  if (state.view === 'both') {
    const container = state.isVertical ? els.verticalContent : els.reviewParagraphs;
    const target = container.querySelector(`[data-line="${lineNum}"]`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
  }
}

// Theme
function initTheme() {
  const saved = localStorage.getItem(STORAGE_KEY_THEME) || 'dark';
  document.documentElement.setAttribute('data-theme', saved);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem(STORAGE_KEY_THEME, next);
}

// Drawers
function closeAllMobileDrawers() {
  if (isMobile()) {
    els.sidebar.classList.add('collapsed');
    els.commentsPanel.classList.add('hidden');
    els.historyPanel.classList.add('hidden');
    els.drawerBackdrop.classList.add('hidden');
  }
}

function updateBackdrop() {
  if (!isMobile()) {
    els.drawerBackdrop.classList.add('hidden');
    return;
  }
  const anyOpen =
    !els.sidebar.classList.contains('collapsed') ||
    !els.commentsPanel.classList.contains('hidden') ||
    !els.historyPanel.classList.contains('hidden');
  els.drawerBackdrop.classList.toggle('hidden', !anyOpen);
}

// Local Draft Persistence (Auto-save without polluting Git history)
function getDraftStorageKey() {
  if (state.isDemo) return `${STORAGE_KEY_DRAFTS_PREFIX}demo`;
  return `${STORAGE_KEY_DRAFTS_PREFIX}${state.config.owner}/${state.config.repo}/${state.config.branch}`;
}

function loadDraftsFromStorage() {
  state.draftFiles = new Map();
  state.commentsDirty = false;
  try {
    const raw = localStorage.getItem(getDraftStorageKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed.files && typeof parsed.files === 'object') {
      for (const [k, v] of Object.entries(parsed.files)) {
        state.draftFiles.set(k, v);
      }
    }
    if (Array.isArray(parsed.comments)) {
      state.commentsDirty = true;
      return {
        comments: parsed.comments,
        baseCommentsSha: parsed.baseCommentsSha || null,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function saveDraftsToStorage() {
  try {
    const filesObj = {};
    for (const [k, v] of state.draftFiles.entries()) {
      filesObj[k] = v;
    }
    const payload = {
      files: filesObj,
      comments: state.commentsDirty ? state.comments : null,
      baseCommentsSha: state.commentsDirty ? state.commentsSha : null,
      updatedAt: Date.now(),
    };
    if (Object.keys(filesObj).length === 0 && !state.commentsDirty) {
      localStorage.removeItem(getDraftStorageKey());
    } else {
      localStorage.setItem(getDraftStorageKey(), JSON.stringify(payload));
    }
  } catch (err) {
    console.error('Failed to save drafts locally:', err);
  }
}

function getPendingCommitFiles() {
  const map = new Map();
  for (const [path, content] of state.draftFiles.entries()) {
    map.set(path, content);
  }
  if (state.commentsDirty) {
    map.set(state.config.commentFile, serializeCommentsMarkdown(state.comments));
  }
  return Array.from(map.entries()).map(([path, content]) => ({ path, content }));
}

function totalPendingCount() {
  return getPendingCommitFiles().length;
}

function getLastStateStorageKey() {
  if (state.isDemo) return `${STORAGE_KEY_LAST_STATE_PREFIX}demo`;
  return `${STORAGE_KEY_LAST_STATE_PREFIX}${state.config.owner}/${state.config.repo}/${state.config.branch}`;
}

function loadLastOpenedState() {
  try {
    const raw = localStorage.getItem(getLastStateStorageKey());
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveLastOpenedState(patch) {
  try {
    const current = loadLastOpenedState();
    localStorage.setItem(getLastStateStorageKey(), JSON.stringify({ ...current, ...patch }));
  } catch {
    // ignore
  }
}

function pickInitialFile() {
  const last = loadLastOpenedState();
  // 1. Last opened file in this repo
  if (last.lastFile && state.files.some((f) => f.path === last.lastFile)) {
    return last.lastFile;
  }
  // 2. Any file that has unsynced local drafts
  for (const draftPath of state.draftFiles.keys()) {
    if (state.files.some((f) => f.path === draftPath)) {
      return draftPath;
    }
  }
  // 3. Fallback: skip hidden/config/README files and pick prose .md/.txt
  const isMetaFile = (p) =>
    p === state.config.commentFile ||
    /(^|\/)\./.test(p) ||
    /(^|\/)readme\.md$/i.test(p) ||
    /(^|\/)claude\.md$/i.test(p);

  const prose = state.files.find((f) => !isMetaFile(f.path) && /\.(md|txt)$/i.test(f.path));
  return (prose || state.files[0])?.path || null;
}

function expandParentFolders(filePath) {
  if (!filePath) return;
  const parts = filePath.split('/');
  let acc = '';
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i];
    state.openFolders.add(acc);
  }
}

// Config & Connection
function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CONFIG);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.owner && parsed.repo && parsed.token) {
        state.config = {
          owner: parsed.owner,
          repo: parsed.repo,
          branch: parsed.branch || 'main',
          token: parsed.token,
          commentFile: parsed.commentFile || 'REVIEW_COMMENTS.md',
        };
        state.isDemo = false;
        state.client = new GitHubClient(state.config);
        return true;
      }
    }
  } catch {
    // ignore corrupted storage
  }
  return false;
}

function openSettingsModal() {
  els.cfgOwner.value = state.config.owner || 'gaityu';
  els.cfgRepo.value = state.config.repo || 'novel';
  els.cfgBranch.value = state.config.branch || 'main';
  els.cfgCommentFile.value = state.config.commentFile || 'REVIEW_COMMENTS.md';
  els.cfgToken.value = state.config.token || '';
  els.settingsModal.classList.remove('hidden');
}

async function pullLatest() {
  if (totalPendingCount() > 0 && !confirm('ローカルの下書き（未Pushの変更）があります。下書きは保持したままGitHubの最新情報を取得しますか？')) {
    return;
  }
  const currentPath = state.currentFile?.path || null;
  const secondaryPath = state.secondaryFile?.path || null;

  if (state.isDemo) {
    await connectAndLoad();
    showToast('最新状態を読み込みました', 'success');
    return;
  }

  setStatus('GitHubから最新を取得中...');
  try {
    state.files = await state.client.listFiles();
    if (!state.commentsDirty || confirm('GitHub上の最新コメント（REVIEW_COMMENTS.md）も再取得しますか？（ローカルの未Pushコメント下書きは上書きされます）')) {
      state.commentsDirty = false;
      await loadCommentsFromRepo();
      saveDraftsToStorage();
    }
    renderFileTree();
    renderSecondaryFileOptions();
    renderComments();
    updateSaveIndicator();

    if (currentPath && state.files.some((f) => f.path === currentPath)) {
      await openFile(currentPath);
    } else {
      const preferred =
        state.files.find(
          (f) => f.path !== state.config.commentFile && /\.(md|txt)$/i.test(f.path)
        ) || state.files[0];
      if (preferred) {
        await openFile(preferred.path);
      }
    }

    if (secondaryPath && state.files.some((f) => f.path === secondaryPath)) {
      els.secondaryFileSelect.value = secondaryPath;
      await openSecondaryFile(secondaryPath);
    }

    showToast('GitHubから最新を取得しました (Pull)', 'success');
    setStatus('最新状態を取得完了');
  } catch (err) {
    console.error(err);
    showToast(`最新取得エラー: ${err.message}`, 'error');
    setStatus('最新取得失敗');
  }
}

async function connectAndLoad() {
  const draftCommentsData = loadDraftsFromStorage();

  if (state.isDemo) {
    els.repoBadge.textContent = 'デモモード（クリックでGitHub接続）';
    state.files = Object.keys(DEMO_FILES)
      .map((path) => ({ path, sha: 'demo' }))
      .sort((a, b) => a.path.localeCompare(b.path, 'ja'));
    state.comments =
      draftCommentsData?.comments || parseCommentsMarkdown(DEMO_FILES[state.config.commentFile] || '');
    renderFileTree();
    renderSecondaryFileOptions();
    renderComments();
    updateSaveIndicator();
    await openFile('chapters/01_prologue.md');
    setStatus('デモモードで起動しました');
    return;
  }

  els.repoBadge.textContent = `${state.config.owner}/${state.config.repo}`;
  setStatus('リポジトリを読み込み中...');
  try {
    state.files = await state.client.listFiles();
    await loadCommentsFromRepo();
    if (draftCommentsData) {
      const sameBase =
        draftCommentsData.baseCommentsSha &&
        state.commentsSha &&
        draftCommentsData.baseCommentsSha === state.commentsSha;
      if (sameBase) {
        // Remote REVIEW_COMMENTS.md has not changed since local draft was created
        state.comments = draftCommentsData.comments;
        state.commentsDirty = true;
      } else {
        // Remote REVIEW_COMMENTS.md was updated (e.g. by AI): keep remote as source of truth
        // and only merge brand-new local comments that do not exist on remote yet
        const remoteIds = new Set(state.comments.map((c) => c.id));
        const localOnly = draftCommentsData.comments.filter((c) => c.id && !remoteIds.has(c.id));
        if (localOnly.length > 0) {
          state.comments = [...state.comments, ...localOnly];
          state.commentsDirty = true;
          saveDraftsToStorage();
          showToast(`GitHubの最新コメントを読み込み、未Pushの新規コメント${localOnly.length}件を合流しました`);
        } else {
          state.commentsDirty = false;
          saveDraftsToStorage();
        }
      }
    }
    renderFileTree();
    renderSecondaryFileOptions();
    renderComments();
    updateSaveIndicator();

    // Open last viewed file (or best initial file)
    const initialPath = pickInitialFile();
    if (initialPath) {
      expandParentFolders(initialPath);
      await openFile(initialPath);
    }
    const lastState = loadLastOpenedState();
    if (lastState.lastSecondaryFile && state.files.some((f) => f.path === lastState.lastSecondaryFile)) {
      els.secondaryFileSelect.value = lastState.lastSecondaryFile;
    }
    if (totalPendingCount() > 0) {
      showToast(`前回のローカル下書き（${totalPendingCount()}件）を復元しました`);
    }
    setStatus('GitHubに接続しました');
  } catch (err) {
    console.error(err);
    showToast(`接続エラー: ${err.message}`, 'error');
    setStatus('接続エラー');
  }
}

async function loadCommentsFromRepo() {
  if (state.isDemo) {
    state.comments = parseCommentsMarkdown(DEMO_FILES[state.config.commentFile] || '');
    return;
  }
  const commentPath = state.config.commentFile;
  const exists = state.files.some((f) => f.path === commentPath);
  if (!exists) {
    state.comments = [];
    state.commentsSha = null;
    return;
  }
  try {
    const file = await state.client.getFile(commentPath);
    state.commentsSha = file.sha;
    state.comments = parseCommentsMarkdown(file.content);
  } catch (err) {
    if (err.status === 404) {
      state.comments = [];
      state.commentsSha = null;
    } else {
      throw err;
    }
  }
}

async function persistComments() {
  // Save comments locally as draft; committed together when user clicks "GitHub反映"
  state.commentsDirty = true;
  saveDraftsToStorage();
  updateSaveIndicator();
}

// File Tree Rendering
function buildTreeStructure(files) {
  const root = { name: '', folders: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const dir = parts[i];
      if (!node.folders.has(dir)) {
        node.folders.set(dir, { name: dir, folders: new Map(), files: [] });
      }
      node = node.folders.get(dir);
    }
    node.files.push({ name: parts[parts.length - 1], path: f.path });
  }
  return root;
}

function renderFileTree() {
  const filter = (els.fileFilter.value || '').trim().toLowerCase();
  const filtered = state.files.filter((f) => !filter || f.path.toLowerCase().includes(filter));
  const root = buildTreeStructure(filtered);

  const openCommentCounts = new Map();
  for (const c of state.comments) {
    if (getCommentStatus(c) !== 'resolved') {
      openCommentCounts.set(c.file, (openCommentCounts.get(c.file) || 0) + 1);
    }
  }

  els.fileTree.innerHTML = '';

  const renderNode = (node, container, parentPath = '') => {
    const folderNames = Array.from(node.folders.keys()).sort((a, b) => a.localeCompare(b, 'ja'));
    for (const dirName of folderNames) {
      const folderNode = node.folders.get(dirName);
      const folderPath = parentPath ? `${parentPath}/${dirName}` : dirName;
      const isOpen = Boolean(filter) || state.openFolders.has(folderPath);

      const wrapper = document.createElement('div');
      wrapper.className = isOpen ? 'tree-folder' : 'tree-folder closed';

      const header = document.createElement('div');
      header.className = 'tree-folder-header';
      header.innerHTML = `<span>${isOpen ? '▾' : '▸'}</span><span>📁 ${escapeHtml(dirName)}</span>`;
      header.addEventListener('click', () => {
        const nowClosed = wrapper.classList.toggle('closed');
        header.firstChild.textContent = nowClosed ? '▸' : '▾';
        if (nowClosed) {
          state.openFolders.delete(folderPath);
        } else {
          state.openFolders.add(folderPath);
        }
      });

      const children = document.createElement('div');
      children.className = 'tree-folder-children';
      renderNode(folderNode, children, folderPath);

      wrapper.appendChild(header);
      wrapper.appendChild(children);
      container.appendChild(wrapper);
    }

    for (const file of node.files) {
      const item = document.createElement('div');
      item.className = 'tree-file';
      if (state.currentFile && state.currentFile.path === file.path) {
        item.classList.add('active');
      }
      const count = openCommentCounts.get(file.path) || 0;
      const hasDraft = state.draftFiles.has(file.path);
      item.innerHTML = `
        <span class="tree-file-name" title="${escapeHtml(file.path)}">📄 ${escapeHtml(file.name)}</span>
        <span style="display:inline-flex;align-items:center;gap:4px;">
          ${hasDraft ? '<span class="tree-file-draft-dot" title="下書きあり(未Push)"></span>' : ''}
          ${count > 0 ? `<span class="tree-file-badge">${count}</span>` : ''}
        </span>
      `;
      item.addEventListener('click', async () => {
        await openFile(file.path);
        closeAllMobileDrawers();
      });
      container.appendChild(item);
    }
  };

  if (filtered.length === 0) {
    els.fileTree.innerHTML = '<div class="empty-state">ファイルが見つかりません</div>';
    return;
  }

  renderNode(root, els.fileTree);
}

function renderSecondaryFileOptions() {
  const prev = els.secondaryFileSelect.value;
  els.secondaryFileSelect.innerHTML = '<option value="">-- ファイルを選択 --</option>';
  for (const f of state.files) {
    const opt = document.createElement('option');
    opt.value = f.path;
    opt.textContent = f.path;
    els.secondaryFileSelect.appendChild(opt);
  }
  if (prev && state.files.some((f) => f.path === prev)) {
    els.secondaryFileSelect.value = prev;
  } else {
    const alt = state.files.find(
      (f) => (!state.currentFile || f.path !== state.currentFile.path) && /\.(md|txt)$/i.test(f.path)
    );
    if (alt) els.secondaryFileSelect.value = alt.path;
  }
}

// File Open & Save
function hasUnsavedChanges() {
  return Boolean(state.currentFile && state.currentFile.content !== state.currentFile.savedContent);
}

function updateSaveIndicator() {
  const pending = totalPendingCount();
  const currentDirty = hasUnsavedChanges();
  els.btnSave.disabled = pending === 0;
  els.unsavedDot.classList.toggle('hidden', pending === 0);
  const baseLabel = isMobile() ? '反映' : 'GitHub反映';
  els.btnSaveLabel.textContent = pending > 0 ? `${baseLabel}(${pending})` : baseLabel;
  els.fileStatusPill.classList.toggle('hidden', !currentDirty);
}

async function openFile(path) {
  setStatus(`${path} を読み込み中...`);
  try {
    let savedContent = '';
    let sha = 'demo';
    if (state.isDemo) {
      savedContent = DEMO_FILES[path] ?? '';
    } else {
      const data = await state.client.getFile(path);
      savedContent = data.content;
      sha = data.sha;
    }

    // Restore local draft if present
    const content = state.draftFiles.has(path) ? state.draftFiles.get(path) : savedContent;

    state.currentFile = {
      path,
      sha,
      savedContent,
      content,
    };
    state.diffBaseKey = 'saved';
    state.diffBaseContent = savedContent;
    state.diffHeadKey = 'current';
    state.diffHeadContent = content;
    saveLastOpenedState({ lastFile: path });

    els.currentFilePath.textContent = path;
    els.editorTextarea.value = content;
    updateSaveIndicator();
    updateSectionsButton();
    updateBookmarkJumpButton();
    updateStats();
    renderFileTree();
    renderComments();
    await loadCommitsForCurrentFile();
    renderActiveModeView();
    setStatus(state.draftFiles.has(path) ? `${path}（下書き復元済）` : `${path} を開きました`);
  } catch (err) {
    console.error(err);
    showToast(`読み込み失敗: ${err.message}`, 'error');
    setStatus('読み込み失敗');
  }
}

async function openSecondaryFile(path) {
  if (!path) {
    state.secondaryFile = null;
    els.secondaryFileLabel.textContent = '参照ファイル';
    els.secondaryTextarea.value = '';
    if (els.secondaryPreviewContent) els.secondaryPreviewContent.innerHTML = '';
    return;
  }
  try {
    let savedContent = '';
    let sha = 'demo';
    if (state.isDemo) {
      savedContent = DEMO_FILES[path] ?? '';
    } else {
      const data = await state.client.getFile(path);
      savedContent = data.content;
      sha = data.sha;
    }
    const content = state.draftFiles.has(path) ? state.draftFiles.get(path) : savedContent;
    state.secondaryFile = { path, sha, savedContent, content };
    saveLastOpenedState({ lastSecondaryFile: path });
    els.secondaryFileLabel.textContent = path;
    els.secondaryTextarea.value = content;
    renderSecondaryPane();
  } catch (err) {
    showToast(`比較ファイル読み込み失敗: ${err.message}`, 'error');
  }
}

async function pushAllDrafts(commitMessage) {
  const filesToCommit = getPendingCommitFiles();
  if (filesToCommit.length === 0) return;

  const defaultMsg =
    filesToCommit.length === 1
      ? `Update ${filesToCommit[0].path}`
      : `Update ${filesToCommit.length} files`;
  const msg = commitMessage || defaultMsg;
  setStatus('GitHubへ1コミットで反映中...');

  try {
    if (state.isDemo) {
      for (const f of filesToCommit) {
        DEMO_FILES[f.path] = f.content;
        if (!DEMO_HISTORY[f.path]) DEMO_HISTORY[f.path] = [];
        DEMO_HISTORY[f.path].unshift({
          sha: `demo_${Date.now()}`,
          shortSha: Math.random().toString(16).slice(2, 9),
          message: msg,
          date: new Date().toISOString(),
          author: 'You',
          content: f.content,
        });
      }
    } else {
      await state.client.commitFiles(filesToCommit, msg);
      // Refresh file list in case REVIEW_COMMENTS.md was newly created
      state.files = await state.client.listFiles();
    }

    // Clear all local drafts and sync saved state
    state.draftFiles.clear();
    state.commentsDirty = false;
    saveDraftsToStorage();

    if (state.currentFile) {
      state.currentFile.savedContent = state.currentFile.content;
      if (state.diffBaseKey === 'saved') {
        state.diffBaseContent = state.currentFile.content;
      }
    }
    if (state.secondaryFile) {
      state.secondaryFile.savedContent = state.secondaryFile.content;
    }

    updateSaveIndicator();
    renderFileTree();
    await loadCommitsForCurrentFile();
    renderActiveModeView();
    showToast(`${filesToCommit.length}ファイルを1コミットでGitHubへ反映しました`, 'success');
    setStatus('GitHub反映完了');
  } catch (err) {
    console.error(err);
    showToast(`反映エラー: ${err.message}`, 'error');
    setStatus('GitHub反映失敗');
  }
}

// Commits & History
async function loadCommitsForCurrentFile() {
  if (!state.currentFile) return;
  const path = state.currentFile.path;
  try {
    if (state.isDemo) {
      state.commits = DEMO_HISTORY[path] || [];
    } else {
      state.commits = await state.client.getCommits(path, 20);
    }
  } catch {
    state.commits = [];
  }
  renderDiffBaseOptions();
  renderHistoryPanel();
}

function renderDiffBaseOptions() {
  const prevBase = state.diffBaseKey;
  const prevHead = state.diffHeadKey;
  els.diffBaseSelect.innerHTML =
    '<option value="saved">最後に保存した内容（編集中との差分）</option>';
  if (els.diffHeadSelect) {
    els.diffHeadSelect.innerHTML =
      '<option value="current">現在の内容（最新/編集中）</option>';
  }

  state.commits.forEach((c) => {
    const label = `${formatDateShort(c.date)} ${c.message} (${c.shortSha})`;

    const optBase = document.createElement('option');
    optBase.value = c.sha;
    optBase.textContent = label;
    els.diffBaseSelect.appendChild(optBase);

    if (els.diffHeadSelect) {
      const optHead = document.createElement('option');
      optHead.value = c.sha;
      optHead.textContent = label;
      els.diffHeadSelect.appendChild(optHead);
    }
  });

  if (prevBase === 'saved' || state.commits.some((c) => c.sha === prevBase)) {
    els.diffBaseSelect.value = prevBase;
  } else {
    state.diffBaseKey = 'saved';
  }

  if (els.diffHeadSelect) {
    if (prevHead === 'current' || state.commits.some((c) => c.sha === prevHead)) {
      els.diffHeadSelect.value = prevHead;
    } else {
      state.diffHeadKey = 'current';
    }
  }
}

function renderHistoryPanel() {
  els.historyList.innerHTML = '';
  if (!state.commits.length) {
    els.historyList.innerHTML = '<div class="empty-state">コミット履歴がありません</div>';
    return;
  }
  for (const c of state.commits) {
    const item = document.createElement('div');
    item.className = 'history-item';
    item.innerHTML = `
      <div class="history-msg">${escapeHtml(c.message)}</div>
      <div class="history-meta">
        <span>${escapeHtml(c.shortSha)} · ${escapeHtml(c.author)}</span>
        <span>${escapeHtml(formatDateShort(c.date))}</span>
      </div>
    `;
    item.addEventListener('click', async () => {
      await selectDiffBase(c.sha);
      setView('diff');
      closeAllMobileDrawers();
    });
    els.historyList.appendChild(item);
  }
}

async function selectDiffBase(key) {
  if (!state.currentFile) return;
  state.diffBaseKey = key;
  els.diffBaseSelect.value = key;
  if (key === 'saved') {
    state.diffBaseContent = state.currentFile.savedContent;
    els.btnRestoreBase.classList.add('hidden');
  } else {
    setStatus('過去バージョンを取得中...');
    try {
      if (state.isDemo) {
        const hit = (DEMO_HISTORY[state.currentFile.path] || []).find((c) => c.sha === key);
        state.diffBaseContent = hit ? hit.content : '';
      } else {
        const file = await state.client.getFile(state.currentFile.path, key);
        state.diffBaseContent = file.content;
      }
      els.btnRestoreBase.classList.remove('hidden');
      setStatus('過去バージョンを読み込みました');
    } catch (err) {
      showToast(`履歴取得エラー: ${err.message}`, 'error');
      return;
    }
  }
  renderDiffView();
}

async function selectDiffHead(key) {
  if (!state.currentFile) return;
  state.diffHeadKey = key;
  if (els.diffHeadSelect) els.diffHeadSelect.value = key;
  if (key === 'current') {
    state.diffHeadContent = state.currentFile.content;
  } else {
    setStatus('比較先バージョンを取得中...');
    try {
      if (state.isDemo) {
        const hit = (DEMO_HISTORY[state.currentFile.path] || []).find((c) => c.sha === key);
        state.diffHeadContent = hit ? hit.content : '';
      } else {
        const file = await state.client.getFile(state.currentFile.path, key);
        state.diffHeadContent = file.content;
      }
      setStatus('比較先バージョンを読み込みました');
    } catch (err) {
      showToast(`比較先取得エラー: ${err.message}`, 'error');
      return;
    }
  }
  renderDiffView();
}

// Unified View Switching (splitEnabled & diffEnabled are independent of base editor/preview)
function isPreviewVisible() {
  if (state.diffEnabled) return false;
  if (state.splitEnabled) return state.view === 'preview';
  return state.view === 'both' || state.view === 'preview';
}

function renderSecondaryPane() {
  const isPrev = state.secondaryMode === 'preview';
  document.querySelectorAll('.seg-btn[data-sec-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.secMode === state.secondaryMode);
  });
  els.secondaryTextarea?.classList.toggle('hidden', isPrev);
  els.secondaryPreview?.classList.toggle('hidden', !isPrev);
  if (isPrev && els.secondaryPreviewContent) {
    renderMarkdownReadOnly(els.secondaryPreviewContent, state.secondaryFile?.content || '');
  }
}

function updateLayout() {
  const activeBase = state.diffEnabled ? '' : state.view;
  document.querySelectorAll('.seg-btn[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === activeBase);
  });
  els.btnVerticalToggle?.classList.toggle('active', state.isVertical && isPreviewVisible());
  els.btnSplitToggle?.classList.toggle('active', state.splitEnabled);
  els.btnDiffToggle?.classList.toggle('active', state.diffEnabled);

  els.splitFileControls?.classList.toggle('hidden', !state.splitEnabled);
  els.diffControls?.classList.toggle('hidden', !state.diffEnabled);

  els.paneEditor?.classList.add('hidden');
  els.paneReview?.classList.add('hidden');
  els.paneSecondary?.classList.add('hidden');
  els.paneDiff?.classList.add('hidden');
  els.paneVertical?.classList.add('hidden');

  if (els.panesContainer) {
    const layoutClass = state.diffEnabled
      ? 'view-diff'
      : state.splitEnabled
        ? 'view-split-file'
        : `view-${state.view}`;
    els.panesContainer.className = `panes-container ${layoutClass}`;
  }

  if (state.diffEnabled) {
    els.paneDiff?.classList.remove('hidden');
  } else if (state.splitEnabled) {
    // Left pane: primary file in editor or preview (supports vertical too)
    if (state.view === 'preview') {
      if (state.isVertical) els.paneVertical?.classList.remove('hidden');
      else els.paneReview?.classList.remove('hidden');
    } else {
      els.paneEditor?.classList.remove('hidden');
    }
    // Right pane: secondary file in its own editor or preview mode
    els.paneSecondary?.classList.remove('hidden');
    if (!state.secondaryFile && els.secondaryFileSelect?.value) {
      openSecondaryFile(els.secondaryFileSelect.value);
    } else {
      renderSecondaryPane();
    }
  } else {
    if (state.view === 'both' || state.view === 'editor') {
      els.paneEditor?.classList.remove('hidden');
    }
    if (state.view === 'both' || state.view === 'preview') {
      if (state.isVertical) els.paneVertical?.classList.remove('hidden');
      else els.paneReview?.classList.remove('hidden');
    }
  }

  renderActiveModeView();
}

function setView(view) {
  if (view === 'diff') {
    state.diffEnabled = true;
    state.splitEnabled = false;
  } else if (view === 'split-file') {
    state.splitEnabled = true;
    state.diffEnabled = false;
    if (state.view === 'both') state.view = 'editor';
  } else {
    state.diffEnabled = false;
    if (view === 'both') {
      state.splitEnabled = false;
    }
    state.view = view;
  }
  updateLayout();
}

function renderActiveModeView() {
  if (isPreviewVisible()) {
    if (state.isVertical) {
      renderVerticalView(true);
    } else {
      renderReviewView();
    }
  } else if (state.diffEnabled) {
    renderDiffView();
  }
}

// Markdown Inline Renderer (for Review mode)
function renderInlineMarkdown(raw) {
  let html = escapeHtml(raw);
  // Inline code (protect first with placeholders)
  const codeSlots = [];
  html = html.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  // Japanese ruby: ｜漢字《かんじ》 or 漢字《かんじ》
  html = html.replace(/[｜|]([^《\n]+)《([^》\n]+)》/g, '<ruby>$1<rt>$2</rt></ruby>');
  html = html.replace(/([一-龥々ヶ]+)《([^》\n]+)》/g, '<ruby>$1<rt>$2</rt></ruby>');
  // Links [text](url)
  html = html.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  // Bold & Strikethrough & Italic
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  html = html.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  html = html.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
  // Restore code slots
  html = html.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSlots[Number(i)]);
  return html;
}

function isMarkdownTableRow(line) {
  const t = line.trim();
  return t.startsWith('|') && t.endsWith('|') && t.length >= 3;
}

function isMarkdownTableSep(line) {
  return /^\|[\s:|-]+\|$/.test(line.trim());
}

function splitTableCells(line) {
  return line
    .trim()
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
}

function renderMarkdownReadOnly(container, content) {
  if (!content) {
    container.innerHTML = '<div class="empty-state">比較するファイルを選択してください</div>';
    return;
  }
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const frag = document.createDocumentFragment();
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    if (/^\s*```/.test(text)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (!inCodeFence && isMarkdownTableRow(text) && i + 1 < lines.length && isMarkdownTableSep(lines[i + 1])) {
      const tableWrap = document.createElement('div');
      tableWrap.className = 'review-md-table-wrap';
      const table = document.createElement('table');
      table.className = 'review-md-table';
      const thead = document.createElement('thead');
      const hTr = document.createElement('tr');
      splitTableCells(text).forEach((cell) => {
        const th = document.createElement('th');
        th.innerHTML = renderInlineMarkdown(cell);
        hTr.appendChild(th);
      });
      thead.appendChild(hTr);
      table.appendChild(thead);
      i += 2;
      const tbody = document.createElement('tbody');
      while (i < lines.length && isMarkdownTableRow(lines[i])) {
        const tr = document.createElement('tr');
        splitTableCells(lines[i]).forEach((cell) => {
          const td = document.createElement('td');
          td.innerHTML = renderInlineMarkdown(cell);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
        i++;
      }
      i--;
      table.appendChild(tbody);
      tableWrap.appendChild(table);
      frag.appendChild(tableWrap);
      continue;
    }
    const div = document.createElement('div');
    div.className = 'review-line';
    div.style.cursor = 'default';
    div.style.paddingLeft = '10px';
    div.style.paddingRight = '10px';
    if (inCodeFence) {
      div.classList.add('review-md-codeblock');
      div.textContent = text || ' ';
    } else if (/^\s*$/.test(text)) {
      div.classList.add('review-md-empty');
    } else if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(text)) {
      const hr = document.createElement('hr');
      hr.className = 'review-md-hr';
      div.appendChild(hr);
    } else if (/^(#{1,4})\s+(.+)$/.test(text)) {
      const m = text.match(/^(#{1,4})\s+(.+)$/);
      div.classList.add(`review-md-h${m[1].length}`);
      div.innerHTML = renderInlineMarkdown(m[2]);
    } else if (/^\s*>\s?(.*)$/.test(text)) {
      const m = text.match(/^\s*>\s?(.*)$/);
      div.classList.add('review-md-quote');
      div.innerHTML = renderInlineMarkdown(m[1] || ' ');
    } else if (/^(\s*)([-*+]|\d+\.)\s+(.+)$/.test(text)) {
      const m = text.match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/);
      const indentPx = Math.min(4, Math.floor(m[1].length / 2)) * 18;
      div.classList.add('review-md-list');
      if (indentPx > 0) div.style.paddingLeft = `${10 + indentPx}px`;
      const bullet = document.createElement('span');
      bullet.className = 'review-md-bullet';
      bullet.textContent = /^\d+\.$/.test(m[2]) ? m[2] : '•';
      const contentSpan = document.createElement('span');
      contentSpan.innerHTML = renderInlineMarkdown(m[3]);
      div.appendChild(bullet);
      div.appendChild(contentSpan);
    } else {
      div.innerHTML = renderInlineMarkdown(text);
    }
    frag.appendChild(div);
  }
  container.innerHTML = '';
  container.appendChild(frag);
}

// Review View (Markdown-rendered, tap any line/block to comment)
function renderReviewView() {
  if (!state.currentFile) {
    els.reviewParagraphs.innerHTML = '<div class="empty-state">ファイルを選択してください</div>';
    return;
  }
  const lines = state.currentFile.content.replace(/\r\n/g, '\n').split('\n');
  const fileComments = state.comments.filter(
    (c) => c.file === state.currentFile.path && getCommentStatus(c) !== 'resolved'
  );
  // Track which lines are highlighted (start..end) and where cards attach (at endLine)
  const highlightedLines = new Set();
  const cardsByEndLine = new Map();
  for (const c of fileComments) {
    const s = c.line || 1;
    const e = c.endLine && c.endLine >= s ? c.endLine : s;
    for (let ln = s; ln <= e; ln++) highlightedLines.add(ln);
    if (!cardsByEndLine.has(e)) cardsByEndLine.set(e, []);
    cardsByEndLine.get(e).push(c);
  }

  const createInlineCommentsEl = (commentsForLine) => {
    if (!commentsForLine || commentsForLine.length === 0) return null;
    const wrap = document.createElement('div');
    wrap.className = 'inline-comment-list';
    for (const c of commentsForLine) {
      const st = getCommentStatus(c);
      const isFromAi = c.author === 'ai';
      const item = document.createElement('div');
      item.className = `inline-comment-item${st === 'ai_resolved' ? ' ai-resolved' : ''}${isFromAi ? ' from-ai' : ''}`;

      const textEl = document.createElement('div');
      textEl.className = 'inline-comment-text';
      const rangeStr = formatLineRange(c.line, c.endLine);
      const authorBadge = isFromAi ? '<span class="ai-author-badge">🤖 AIコメント</span>' : '';
      const statusPrefix =
        st === 'ai_resolved'
          ? '<span class="diff-comment-badge-ai">[🤖 AI修正済]</span> '
          : '';
      const targetLine = c.quote ? `${rangeStr} 「${c.quote.replace(/\n/g, ' ')}」` : rangeStr;
      textEl.innerHTML = `<div class="inline-comment-target">${authorBadge}${statusPrefix}${escapeHtml(targetLine)}</div><div>💬 ${escapeHtml(c.body)}</div>`;

      const actions = document.createElement('div');
      actions.className = 'inline-comment-actions';

      const btnEdit = document.createElement('button');
      btnEdit.className = 'small-btn';
      btnEdit.textContent = '編集';
      btnEdit.addEventListener('click', (e) => {
        e.stopPropagation();
        openEditCommentModal(c);
      });

      const btnResolve = document.createElement('button');
      btnResolve.className = st === 'ai_resolved' ? 'small-btn ok-outline' : 'small-btn';
      btnResolve.textContent = st === 'ai_resolved' ? '✓ OK' : '✓ 完了';
      btnResolve.addEventListener('click', async (e) => {
        e.stopPropagation();
        await updateCommentStatus(c, 'resolved');
      });

      actions.appendChild(btnEdit);
      actions.appendChild(btnResolve);

      if (st === 'ai_resolved') {
        const btnReopen = document.createElement('button');
        btnReopen.className = 'small-btn';
        btnReopen.textContent = '↩ 戻す';
        btnReopen.title = '未解決に戻してAIに再修正を依頼';
        btnReopen.addEventListener('click', async (e) => {
          e.stopPropagation();
          await updateCommentStatus(c, 'open');
        });
        actions.appendChild(btnReopen);
      }

      const btnDel = document.createElement('button');
      btnDel.className = 'small-btn danger-outline';
      btnDel.textContent = '削除';
      btnDel.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm('このコメントを削除しますか？')) return;
        state.comments = state.comments.filter((x) => x.id !== c.id);
        renderComments();
        renderFileTree();
        renderReviewView();
        await persistComments();
      });

      actions.appendChild(btnDel);
      item.appendChild(textEl);
      item.appendChild(actions);
      wrap.appendChild(item);
    }
    return wrap;
  };

  const frag = document.createDocumentFragment();
  const bookmarkLine = getCurrentBookmarkLine();
  const checkedSections = getCheckedSectionsSetForCurrentFile();
  const sectionLineToDone = new Map();
  for (const s of parseSectionsFromContent(state.currentFile.content)) {
    if (checkedSections.has(s.key)) sectionLineToDone.set(s.line, true);
  }
  let inCodeFence = false;

  const attachLineClick = (el, lineNum, rawText) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('a') || e.target.closest('.review-line-edit-btn') || e.target.closest('.inline-edit-box')) {
        return;
      }
      // If user is selecting text (pinpoint sentence or multi-paragraph), let the floating button handle it
      const sel = window.getSelection()?.toString().trim();
      if (sel) return;
      openCommentModal(lineNum, rawText.trim());
    });
  };

  const openInlineLineEdit = (targetEl, lineNum) => {
    if (!state.currentFile) return;
    const allLines = state.currentFile.content.replace(/\r\n/g, '\n').split('\n');
    const originalText = allLines[lineNum - 1] ?? '';

    const box = document.createElement('div');
    box.className = 'inline-edit-box';
    const ta = document.createElement('textarea');
    ta.className = 'inline-edit-input';
    ta.rows = Math.max(2, Math.min(6, Math.ceil(originalText.length / 40)));
    ta.value = originalText;

    const actions = document.createElement('div');
    actions.className = 'inline-edit-actions';
    const btnDelLine = document.createElement('button');
    btnDelLine.className = 'small-btn danger-outline';
    btnDelLine.textContent = 'この行を削除';
    const btnCancel = document.createElement('button');
    btnCancel.className = 'small-btn';
    btnCancel.textContent = 'キャンセル';
    const btnApply = document.createElement('button');
    btnApply.className = 'primary-btn';
    btnApply.textContent = 'この行を反映';

    const applyEdit = () => {
      const updated = state.currentFile.content.replace(/\r\n/g, '\n').split('\n');
      updated[lineNum - 1] = ta.value;
      els.editorTextarea.value = updated.join('\n');
      onEditorInput();
      renderReviewView();
    };

    btnDelLine.addEventListener('click', () => deleteLineAt(lineNum));
    btnCancel.addEventListener('click', () => renderReviewView());
    btnApply.addEventListener('click', applyEdit);
    ta.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        applyEdit();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        renderReviewView();
      }
    });

    actions.appendChild(btnDelLine);
    actions.appendChild(btnCancel);
    actions.appendChild(btnApply);
    box.appendChild(ta);
    box.appendChild(actions);
    targetEl.replaceWith(box);
    ta.focus();
  };

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    const lineNum = i + 1;
    const lineComments = cardsByEndLine.get(lineNum) || [];
    const isHighlighted = highlightedLines.has(lineNum);
    const count = lineComments.length;

    // Code fence toggle
    if (/^\s*```/.test(text)) {
      inCodeFence = !inCodeFence;
      continue;
    }

    // Markdown table block
    if (!inCodeFence && isMarkdownTableRow(text) && i + 1 < lines.length && isMarkdownTableSep(lines[i + 1])) {
      const tableWrap = document.createElement('div');
      tableWrap.className = 'review-md-table-wrap';
      const table = document.createElement('table');
      table.className = 'review-md-table';
      const tableComments = [];

      // Header row
      const thead = document.createElement('thead');
      const hTr = document.createElement('tr');
      const hComments = cardsByEndLine.get(lineNum) || [];
      const hCount = hComments.length;
      if (highlightedLines.has(lineNum)) {
        hTr.classList.add('has-comment');
      }
      if (hCount > 0) tableComments.push(...hComments);
      hTr.dataset.line = String(lineNum);
      const headerCells = splitTableCells(text);
      headerCells.forEach((cell, idx) => {
        const th = document.createElement('th');
        th.innerHTML =
          renderInlineMarkdown(cell) +
          (idx === headerCells.length - 1 && hCount > 0
            ? `<span class="review-line-badge">💬 ${hCount}</span>`
            : '');
        hTr.appendChild(th);
      });
      attachLineClick(hTr, lineNum, text);
      thead.appendChild(hTr);
      table.appendChild(thead);

      // Skip separator row
      i += 2;
      const tbody = document.createElement('tbody');
      while (i < lines.length && isMarkdownTableRow(lines[i])) {
        const rowLineNum = i + 1;
        const rowText = lines[i];
        const rComments = cardsByEndLine.get(rowLineNum) || [];
        const rCount = rComments.length;
        const tr = document.createElement('tr');
        tr.dataset.line = String(rowLineNum);
        if (highlightedLines.has(rowLineNum)) {
          tr.classList.add('has-comment');
        }
        if (rCount > 0) tableComments.push(...rComments);
        const cells = splitTableCells(rowText);
        cells.forEach((cell, idx) => {
          const td = document.createElement('td');
          td.innerHTML =
            renderInlineMarkdown(cell) +
            (idx === cells.length - 1 && rCount > 0
              ? `<span class="review-line-badge">💬 ${rCount}</span>`
              : '');
          tr.appendChild(td);
        });
        attachLineClick(tr, rowLineNum, rowText);
        tbody.appendChild(tr);
        i++;
      }
      i--; // compensate for loop increment
      table.appendChild(tbody);
      tableWrap.appendChild(table);
      frag.appendChild(tableWrap);
      const tableInlineComments = createInlineCommentsEl(tableComments);
      if (tableInlineComments) frag.appendChild(tableInlineComments);
      continue;
    }

    const div = document.createElement('div');
    div.className = `review-line${isHighlighted ? ' has-comment' : ''}`;
    div.dataset.line = String(lineNum);

    const numSpan = document.createElement('span');
    numSpan.className = 'review-line-num';
    numSpan.textContent = String(lineNum);
    div.appendChild(numSpan);

    if (inCodeFence) {
      div.classList.add('review-md-codeblock');
      const span = document.createElement('span');
      span.textContent = text || ' ';
      div.appendChild(span);
    } else if (/^\s*$/.test(text)) {
      div.classList.add('review-md-empty');
    } else if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(text)) {
      const hr = document.createElement('hr');
      hr.className = 'review-md-hr';
      div.appendChild(hr);
    } else if (/^(#{1,4})\s+(.+)$/.test(text)) {
      const m = text.match(/^(#{1,4})\s+(.+)$/);
      div.classList.add(`review-md-h${m[1].length}`);
      const contentSpan = document.createElement('span');
      contentSpan.innerHTML =
        renderInlineMarkdown(m[2]) +
        (sectionLineToDone.has(lineNum) ? '<span class="heading-done-badge">✓ 済</span>' : '');
      div.appendChild(contentSpan);
    } else if (/^\s*>\s?(.*)$/.test(text)) {
      const m = text.match(/^\s*>\s?(.*)$/);
      div.classList.add('review-md-quote');
      const contentSpan = document.createElement('span');
      contentSpan.innerHTML = renderInlineMarkdown(m[1] || ' ');
      div.appendChild(contentSpan);
    } else if (/^(\s*)([-*+]|\d+\.)\s+(.+)$/.test(text)) {
      const m = text.match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/);
      const indentPx = Math.min(4, Math.floor(m[1].length / 2)) * 18;
      div.classList.add('review-md-list');
      if (indentPx > 0) div.style.paddingLeft = `${36 + indentPx}px`;
      const bullet = document.createElement('span');
      bullet.className = 'review-md-bullet';
      bullet.textContent = /^\d+\.$/.test(m[2]) ? m[2] : '•';
      const contentSpan = document.createElement('span');
      contentSpan.innerHTML = renderInlineMarkdown(m[3]);
      div.appendChild(bullet);
      div.appendChild(contentSpan);
    } else {
      const contentSpan = document.createElement('span');
      contentSpan.innerHTML = renderInlineMarkdown(text);
      div.appendChild(contentSpan);
    }

    if (count > 0) {
      const badge = document.createElement('span');
      badge.className = 'review-line-badge';
      badge.textContent = `💬 ${count}`;
      div.appendChild(badge);
    }

    const editBtn = document.createElement('button');
    editBtn.className = 'review-line-edit-btn';
    editBtn.title = 'この行をその場で編集';
    editBtn.textContent = '✎';
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openInlineLineEdit(div, lineNum);
    });
    div.appendChild(editBtn);

    attachLineClick(div, lineNum, text);
    frag.appendChild(div);
    const inlineCommentsEl = createInlineCommentsEl(lineComments);
    if (inlineCommentsEl) frag.appendChild(inlineCommentsEl);
    if (bookmarkLine === lineNum) {
      const bmDiv = document.createElement('div');
      bmDiv.className = 'bookmark-divider';
      bmDiv.textContent = `🔖 ここまで推敲済 (L${lineNum})`;
      frag.appendChild(bmDiv);
    }
  }

  els.reviewParagraphs.innerHTML = '';
  els.reviewParagraphs.appendChild(frag);
}

// Diff View (with change-only filter, hunk navigation, and version-aware inline comments)
function parseCommentDateMs(str) {
  if (!str) return null;
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
}

function resolveCommentVersionLabel(c) {
  if (!state.commits || state.commits.length === 0) {
    return c.commitSha ? `@${c.commitSha.slice(0, 7)}` : '';
  }
  // 1. Exact SHA match
  if (c.commitSha) {
    const cm = state.commits.find((item) => item.sha.startsWith(c.commitSha));
    if (cm) {
      return `${formatDateShort(cm.date)} ${cm.message}`;
    }
  }
  // 2. Match by timestamp: find the latest commit at or before comment creation time
  const cMs = parseCommentDateMs(c.createdAt);
  if (cMs) {
    for (let i = 0; i < state.commits.length; i++) {
      const cm = state.commits[i];
      const cmMs = cm.date ? new Date(cm.date).getTime() : null;
      if (cmMs && cmMs <= cMs + 2 * 60 * 1000) {
        return `${formatDateShort(cm.date)} ${cm.message}`;
      }
    }
  }
  return c.commitSha ? `@${c.commitSha.slice(0, 7)}` : '';
}

async function updateCommentStatus(comment, nextStatus) {
  comment.status = nextStatus;
  comment.resolved = nextStatus === 'resolved';
  renderComments();
  renderFileTree();
  if (state.diffEnabled) {
    renderDiffView(true);
  } else if (isPreviewVisible()) {
    if (state.isVertical) renderVerticalView(false);
    else renderReviewView();
  }
  await persistComments();
  if (nextStatus === 'resolved') {
    showToast('✓ OK（確認済）にしました', 'success');
  } else if (nextStatus === 'open') {
    showToast('未解決に戻しました');
  }
}

function buildDiffCommentHtml(commentsForRow) {
  if (!commentsForRow || commentsForRow.length === 0) return '';
  return commentsForRow
    .map((c) => {
      const st = getCommentStatus(c);
      const isFromAi = c.author === 'ai';
      const boxCls =
        (st === 'resolved'
          ? 'diff-comment-box resolved'
          : st === 'ai_resolved'
            ? 'diff-comment-box ai-resolved'
            : 'diff-comment-box') + (isFromAi ? ' from-ai' : '');
      const authorBadge = isFromAi ? '<span class="ai-author-badge">🤖 AIコメント</span>' : '';
      const statusBadge =
        st === 'resolved'
          ? '<span class="diff-comment-badge-resolved">[✓ OK済]</span>'
          : st === 'ai_resolved'
            ? '<span class="diff-comment-badge-ai">[🤖 AI修正済]</span>'
            : '<span class="diff-comment-badge-open">[未解決]</span>';
      const rangeStr = formatLineRange(c.line, c.endLine);
      const verLabel = resolveCommentVersionLabel(c);
      const verStr = verLabel ? ` · 版: ${escapeHtml(verLabel)}` : '';
      const timeStr = c.createdAt ? ` (${escapeHtml(c.createdAt)})` : '';
      const quoteStr = c.quote ? ` 「${escapeHtml(c.quote.replace(/\n/g, ' '))}」` : '';
      const okBtn =
        st !== 'resolved'
          ? `<button class="small-btn ok-outline" type="button" data-diff-comment-action="ok" data-comment-id="${escapeHtml(c.id)}">✓ OK</button>`
          : '';
      const reopenBtn =
        st !== 'open'
          ? `<button class="small-btn" type="button" data-diff-comment-action="reopen" data-comment-id="${escapeHtml(c.id)}">↩ 戻す</button>`
          : '';
      return `<div class="${boxCls}">
        <div class="diff-comment-header">
          <div class="diff-comment-meta">${authorBadge}${statusBadge} ${escapeHtml(rangeStr)}${verStr}${timeStr}${quoteStr}</div>
          <div style="display:inline-flex;gap:4px;flex-shrink:0;">${okBtn}${reopenBtn}</div>
        </div>
        <div>💬 ${escapeHtml(c.body)}</div>
      </div>`;
    })
    .join('');
}

function jumpToDiffHunk(index) {
  if (state.diffHunkCount <= 0) return;
  const n = state.diffHunkCount;
  state.diffHunkCursor = ((index % n) + n) % n;
  if (els.diffHunkPos) {
    els.diffHunkPos.textContent = `${state.diffHunkCursor + 1}/${n}`;
  }
  els.diffView.querySelectorAll('.diff-hunk-active').forEach((el) => el.classList.remove('diff-hunk-active'));
  const target = els.diffView.querySelector(`[data-hunk-idx="${state.diffHunkCursor}"]`);
  if (target) {
    target.classList.add('diff-hunk-active');
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function renderDiffView(preserveScroll = false) {
  if (!state.currentFile) {
    els.diffSummary.textContent = '';
    els.diffView.innerHTML = '<div class="empty-state">ファイルを選択してください</div>';
    return;
  }
  const prevScrollTop = preserveScroll ? els.diffView.scrollTop : 0;

  const baseText = state.diffBaseKey === 'saved' ? state.currentFile.savedContent : state.diffBaseContent;
  const isComparingCurrent = state.diffHeadKey === 'current';
  const currentText = isComparingCurrent ? state.currentFile.content : state.diffHeadContent;
  const oldLinesRaw = baseText.replace(/\r\n/g, '\n').split('\n');
  const newLinesRaw = currentText.replace(/\r\n/g, '\n').split('\n');
  const { rows, added, deleted } = buildDiff(baseText, currentText);

  els.btnDiffLayout.textContent = state.diffLayout === 'side-by-side' ? '左右並列' : '縦並び(統合)';
  els.btnDiffOnlyChanges?.classList.toggle('active', state.diffOnlyChanges);
  if (els.btnDiffShowComments) {
    els.btnDiffShowComments.classList.toggle('active', state.diffCommentMode !== 'off');
    els.btnDiffShowComments.textContent =
      state.diffCommentMode === 'all'
        ? '💬全件'
        : state.diffCommentMode === 'open'
          ? '💬未確認'
          : '💬OFF';
  }

  // Filter comments for this file according to diffCommentMode ('all' | 'open' | 'off')
  const allFileComments = state.comments.filter((c) => c.file === state.currentFile.path);
  const fileComments =
    state.diffCommentMode === 'off'
      ? []
      : state.diffCommentMode === 'open'
        ? allFileComments.filter((c) => getCommentStatus(c) !== 'resolved')
        : allFileComments;

  const commentsByRowIdx = new Map();
  const unplacedComments = [];

  if (state.diffCommentMode !== 'off' && fileComments.length > 0) {
    const addAtRow = (rowIdx, c) => {
      if (!commentsByRowIdx.has(rowIdx)) commentsByRowIdx.set(rowIdx, []);
      commentsByRowIdx.get(rowIdx).push(c);
    };

    for (const c of fileComments) {
      let placedRow = -1;
      const quoteKey = (c.quote || '').replace(/\r\n/g, '\n').split('\n')[0].trim().slice(0, 24);
      if (quoteKey.length >= 3) {
        // Search in old (pre-edit) lines first, then new lines
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          const oldTxt = r.oldLn ? (oldLinesRaw[r.oldLn - 1] || '') : '';
          if (oldTxt.includes(quoteKey)) {
            placedRow = i;
            break;
          }
        }
        if (placedRow < 0) {
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const newTxt = r.newLn ? (newLinesRaw[r.newLn - 1] || '') : '';
            if (newTxt.includes(quoteKey)) {
              placedRow = i;
              break;
            }
          }
        }
      }

      if (placedRow < 0) {
        const targetLn = c.endLine && c.endLine >= c.line ? c.endLine : c.line || 1;
        for (let i = 0; i < rows.length; i++) {
          if (rows[i].oldLn === targetLn || rows[i].newLn === targetLn) {
            placedRow = i;
            break;
          }
        }
      }

      if (placedRow >= 0) {
        addAtRow(placedRow, c);
      } else {
        unplacedComments.push(c);
      }
    }
  }

  // Identify hunks (contiguous changed blocks)
  const hunkStartAtRow = new Map();
  let hunkCount = 0;
  for (let i = 0; i < rows.length; i++) {
    const isChanged = rows[i].type !== 'equal';
    const prevChanged = i > 0 && rows[i - 1].type !== 'equal';
    if (isChanged && !prevChanged) {
      hunkStartAtRow.set(i, hunkCount++);
    }
  }
  state.diffHunkCount = hunkCount;
  state.diffHunkCursor = hunkCount > 0 ? 0 : -1;
  if (els.diffHunkPos) {
    els.diffHunkPos.textContent = hunkCount > 0 ? `0/${hunkCount}` : '0/0';
  }

  const baseCommitObj =
    state.diffBaseKey === 'saved'
      ? null
      : state.commits.find((c) => c.sha === state.diffBaseKey) || null;
  const oldLabel =
    state.diffBaseKey === 'saved'
      ? '最後に保存した内容（GitHub最新）'
      : baseCommitObj
        ? `${baseCommitObj.shortSha} (${formatDateShort(baseCommitObj.date)}) ${baseCommitObj.message}`
        : state.diffBaseKey.slice(0, 7);
  const headCommitObj =
    isComparingCurrent
      ? state.commits[0] || null
      : state.commits.find((c) => c.sha === state.diffHeadKey) || null;
  const newLabel = isComparingCurrent
    ? hasUnsavedChanges()
      ? '現在の編集内容（未Push下書き）'
      : headCommitObj
        ? `最新: ${headCommitObj.shortSha} (${formatDateShort(headCommitObj.date)}) ${headCommitObj.message}`
        : '現在のファイル内容'
    : headCommitObj
      ? `${headCommitObj.shortSha} (${formatDateShort(headCommitObj.date)}) ${headCommitObj.message}`
      : state.diffHeadKey.slice(0, 7);

  const totalCommentsForFile = fileComments.length;
  els.diffSummary.innerHTML = `
    <span class="diff-compare-pill">旧: ${escapeHtml(oldLabel)} → 新: ${escapeHtml(newLabel)}</span>
    <span class="diff-stat-add">+${added} 行</span>
    <span class="diff-stat-del">-${deleted} 行</span>
    <span>(${hunkCount}箇所)</span>
    ${totalCommentsForFile > 0 ? `<button id="btn-diff-jump-comment" class="small-btn" type="button">💬 ${totalCommentsForFile}件へ</button>` : ''}
    ${added === 0 && deleted === 0 ? '<span>（差分はありません）</span>' : ''}
  `;
  const jumpCommentBtn = $('btn-diff-jump-comment');
  if (jumpCommentBtn) {
    jumpCommentBtn.addEventListener('click', () => {
      const firstBox = els.diffView.querySelector('.diff-comment-box');
      if (firstBox) firstBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  // Detect section headings across diff rows so users always know which section changed
  const diffSections = []; // [{ rowIdx, title, hunkCount }]
  const rowToSectionIdx = new Array(rows.length).fill(-1);
  let activeSecIdx = -1;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const rawLine = r.newLn ? (newLinesRaw[r.newLn - 1] || '') : (r.oldLn ? (oldLinesRaw[r.oldLn - 1] || '') : '');
    const hm = rawLine.match(/^(#{1,4})\s+(.+?)\s*$/);
    if (hm) {
      activeSecIdx = diffSections.length;
      diffSections.push({ rowIdx: i, title: hm[2].trim(), hunkCount: 0 });
    }
    rowToSectionIdx[i] = activeSecIdx;
    if (hunkStartAtRow.has(i) && activeSecIdx >= 0) {
      diffSections[activeSecIdx].hunkCount++;
    }
  }

  // Render section jump bar for sections that actually have changes
  if (els.diffSectionsBar) {
    const changedSections = diffSections
      .map((s, idx) => ({ ...s, idx }))
      .filter((s) => s.hunkCount > 0);
    if (changedSections.length > 0) {
      els.diffSectionsBar.classList.remove('hidden');
      els.diffSectionsBar.innerHTML =
        '<span style="font-size:11px;color:var(--text-muted);">変更セクション:</span>' +
        changedSections
          .map(
            (s) =>
              `<button class="diff-sec-chip" type="button" data-jump-sec="${s.idx}">${escapeHtml(s.title)}<span class="diff-sec-count">${s.hunkCount}</span></button>`
          )
          .join('');
      els.diffSectionsBar.querySelectorAll('[data-jump-sec]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = els.diffView.querySelector(`[data-diff-sec-idx="${btn.dataset.jumpSec}"]`);
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      });
    } else {
      els.diffSectionsBar.classList.add('hidden');
      els.diffSectionsBar.innerHTML = '';
    }
  }

  // Determine which rows to show when diffOnlyChanges is enabled (context = 2 lines + owning section heading)
  const visibleMask = new Array(rows.length).fill(true);
  if (state.diffOnlyChanges && (hunkCount > 0 || commentsByRowIdx.size > 0)) {
    visibleMask.fill(false);
    const context = 2;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].type !== 'equal' || commentsByRowIdx.has(i)) {
        for (let k = Math.max(0, i - context); k <= Math.min(rows.length - 1, i + context); k++) {
          visibleMask[k] = true;
        }
        const secIdx = rowToSectionIdx[i];
        if (secIdx >= 0) {
          visibleMask[diffSections[secIdx].rowIdx] = true;
        }
      }
    }
  }

  const sectionRowIndexToSecIdx = new Map();
  diffSections.forEach((s, idx) => sectionRowIndexToSecIdx.set(s.rowIdx, idx));

  const unplacedBannerHtml =
    unplacedComments.length > 0
      ? `<div style="padding:6px 8px;margin-bottom:8px;">${buildDiffCommentHtml(unplacedComments)}</div>`
      : '';

  if (state.diffLayout === 'side-by-side') {
    let html =
      unplacedBannerHtml +
      `<table class="diff-table">
      <colgroup>
        <col style="width: 44px;" />
        <col />
        <col style="width: 44px;" />
        <col />
      </colgroup>
      <thead><tr>
        <th colspan="2" class="diff-th-old" title="${escapeHtml(oldLabel)}">修正前: ${escapeHtml(oldLabel)}</th>
        <th colspan="2" class="diff-th-new" title="${escapeHtml(newLabel)}">修正後: ${escapeHtml(newLabel)}</th>
      </tr></thead><tbody>`;
    let skipped = 0;
    for (let i = 0; i < rows.length; i++) {
      if (!visibleMask[i]) {
        skipped++;
        continue;
      }
      if (skipped > 0) {
        html += `<tr class="diff-sep-row"><td colspan="4">・・・ ${skipped} 行省略 ・・・</td></tr>`;
        skipped = 0;
      }
      const r = rows[i];
      const hunkAttr = hunkStartAtRow.has(i) ? ` data-hunk-idx="${hunkStartAtRow.get(i)}"` : '';
      const secAttr = sectionRowIndexToSecIdx.has(i) ? ` data-diff-sec-idx="${sectionRowIndexToSecIdx.get(i)}"` : '';
      const oldClass =
        r.type === 'delete' || r.type === 'change'
          ? 'diff-cell-del'
          : r.type === 'insert'
            ? 'diff-cell-empty'
            : '';
      const newClass =
        r.type === 'insert' || r.type === 'change'
          ? 'diff-cell-add'
          : r.type === 'delete'
            ? 'diff-cell-empty'
            : '';
      const canEdit = isComparingCurrent && r.newLn;
      const newEditAttr = canEdit ? ` data-diff-new-line="${r.newLn}" title="クリックしてこの行を編集・コメント"` : '';
      const newEditClass = canEdit ? `${newClass} diff-editable` : newClass;
      html += `<tr${hunkAttr}${secAttr}>
        <td class="diff-ln ${oldClass}">${r.oldLn ?? ''}</td>
        <td class="${oldClass}">${r.oldHtml || '&nbsp;'}</td>
        <td class="diff-ln ${newClass}">${r.newLn ?? ''}</td>
        <td class="${newEditClass}"${newEditAttr}>${r.newHtml || '&nbsp;'}</td>
      </tr>`;
      const rowComments = commentsByRowIdx.get(i) || [];
      if (rowComments.length > 0) {
        html += `<tr class="diff-comment-row"><td colspan="4">${buildDiffCommentHtml(rowComments)}</td></tr>`;
      }
    }
    if (skipped > 0) {
      html += `<tr class="diff-sep-row"><td colspan="4">・・・ ${skipped} 行省略 ・・・</td></tr>`;
    }
    html += '</tbody></table>';
    els.diffView.innerHTML = html;
  } else {
    let html = unplacedBannerHtml;
    let skipped = 0;
    for (let i = 0; i < rows.length; i++) {
      if (!visibleMask[i]) {
        skipped++;
        continue;
      }
      if (skipped > 0) {
        html += `<div class="diff-sep-unified">・・・ ${skipped} 行省略 ・・・</div>`;
        skipped = 0;
      }
      const r = rows[i];
      const hunkAttr = hunkStartAtRow.has(i) ? ` data-hunk-idx="${hunkStartAtRow.get(i)}"` : '';
      const secAttr = sectionRowIndexToSecIdx.has(i) ? ` data-diff-sec-idx="${sectionRowIndexToSecIdx.get(i)}"` : '';
      const canEdit = isComparingCurrent && r.newLn;
      const newEditAttr = canEdit ? ` data-diff-new-line="${r.newLn}" title="タップしてこの行を編集・コメント"` : '';
      const editCls = canEdit ? ' diff-editable' : '';
      if (r.type === 'equal') {
        html += `<div class="diff-unified-row${editCls}"${hunkAttr}${secAttr}${newEditAttr}><span class="diff-unified-sign"> </span><span>${r.newHtml || '&nbsp;'}</span></div>`;
      } else if (r.type === 'delete') {
        html += `<div class="diff-unified-row diff-cell-del"${hunkAttr}${secAttr}><span class="diff-unified-sign">-</span><span>${r.oldHtml || '&nbsp;'}</span></div>`;
      } else if (r.type === 'insert') {
        html += `<div class="diff-unified-row diff-cell-add${editCls}"${hunkAttr}${secAttr}${newEditAttr}><span class="diff-unified-sign">+</span><span>${r.newHtml || '&nbsp;'}</span></div>`;
      } else {
        html += `<div class="diff-unified-row diff-cell-del"${hunkAttr}${secAttr}><span class="diff-unified-sign">-</span><span>${r.oldHtml || '&nbsp;'}</span></div>`;
        html += `<div class="diff-unified-row diff-cell-add${editCls}"${newEditAttr}><span class="diff-unified-sign">+</span><span>${r.newHtml || '&nbsp;'}</span></div>`;
      }
      const rowComments = commentsByRowIdx.get(i) || [];
      if (rowComments.length > 0) {
        html += `<div style="padding:4px 8px;">${buildDiffCommentHtml(rowComments)}</div>`;
      }
    }
    if (skipped > 0) {
      html += `<div class="diff-sep-unified">・・・ ${skipped} 行省略 ・・・</div>`;
    }
    els.diffView.innerHTML = html;
  }

  if (preserveScroll) {
    els.diffView.scrollTop = prevScrollTop;
  }
}

// Vertical Novel Preview (Japanese Bunko / Kindle style with ruby & tatechuyoko)
function formatNovelLineHtml(rawLine) {
  let html = escapeHtml(rawLine);
  // Explicit ruby: ｜漢字《かんじ》 or |漢字《かんじ》
  html = html.replace(/[｜|]([^《\n]+)《([^》\n]+)》/g, '<ruby>$1<rt>$2</rt></ruby>');
  // Implicit kanji ruby: 漢字《かんじ》
  html = html.replace(/([一-龥々ヶ]+)《([^》\n]+)》/g, '<ruby>$1<rt>$2</rt></ruby>');
  // Bold markdown
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Tatechuyoko for !?, !!, ?? and 2-digit numbers (outside HTML tags)
  html = html.replace(/(<[^>]+>)|([!?！？]{2}|(?<![0-9A-Za-z])[0-9]{2}(?![0-9A-Za-z]))/g, (m, tag, tcy) => {
    if (tag) return tag;
    return `<span class="tcy">${tcy}</span>`;
  });
  return html || '&nbsp;';
}

function renderVerticalView(resetScroll = false) {
  if (!state.currentFile) {
    els.verticalContent.innerHTML = '';
    return;
  }
  const prevScroll = els.paneVertical.scrollLeft;
  const lines = state.currentFile.content.replace(/\r\n/g, '\n').split('\n');
  const fileComments = state.comments.filter(
    (c) => c.file === state.currentFile.path && getCommentStatus(c) !== 'resolved'
  );
  const highlightedLines = new Set();
  const cardsByEndLine = new Map();
  for (const c of fileComments) {
    const s = c.line || 1;
    const e = c.endLine && c.endLine >= s ? c.endLine : s;
    for (let ln = s; ln <= e; ln++) highlightedLines.add(ln);
    if (!cardsByEndLine.has(e)) cardsByEndLine.set(e, []);
    cardsByEndLine.get(e).push(c);
  }

  const frag = document.createDocumentFragment();
  const bookmarkLine = getCurrentBookmarkLine();
  const checkedSections = getCheckedSectionsSetForCurrentFile();
  const sectionLineToDone = new Map();
  for (const s of parseSectionsFromContent(state.currentFile.content)) {
    if (checkedSections.has(s.key)) sectionLineToDone.set(s.line, true);
  }

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    const lineComments = cardsByEndLine.get(lineNum) || [];
    const isHighlighted = highlightedLines.has(lineNum);
    const isBlank = /^\s*$/.test(line);

    let el;
    if (isBlank) {
      el = document.createElement('p');
      el.className = `v-blank${isHighlighted ? ' has-comment' : ''}`;
      el.dataset.line = String(lineNum);
      el.innerHTML = '&nbsp;';
    } else {
      let tag = 'p';
      let bodyText = line;
      if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(line)) {
        bodyText = '　　　＊　　　＊　　　＊';
      } else if (line.startsWith('### ')) {
        tag = 'h3';
        bodyText = line.slice(4);
      } else if (line.startsWith('## ')) {
        tag = 'h2';
        bodyText = line.slice(3);
      } else if (line.startsWith('# ')) {
        tag = 'h1';
        bodyText = line.slice(2);
      }

      el = document.createElement(tag);
      el.dataset.line = String(lineNum);
      if (isHighlighted) el.classList.add('has-comment');
      el.innerHTML =
        formatNovelLineHtml(bodyText) +
        (sectionLineToDone.has(lineNum) ? '<span class="heading-done-badge">✓</span>' : '');
    }

    el.addEventListener('click', () => {
      const sel = window.getSelection()?.toString().trim();
      if (sel) return;
      openCommentModal(lineNum, line.trim());
    });
    frag.appendChild(el);

    for (const c of lineComments) {
      const st = getCommentStatus(c);
      const isFromAi = c.author === 'ai';
      const note = document.createElement('div');
      note.className = `vertical-comment-note${st === 'ai_resolved' ? ' ai-resolved' : ''}${isFromAi ? ' from-ai' : ''}`;

      const textSpan = document.createElement('span');
      const authorTag = isFromAi ? '[🤖AI] ' : '';
      const statusTag = st === 'ai_resolved' ? '[AI済] ' : '';
      const rangePrefix = c.endLine && c.endLine > c.line ? `[${formatLineRange(c.line, c.endLine)}] ` : '';
      textSpan.textContent = `💬 ${authorTag}${statusTag}${rangePrefix}${c.body}`;

      const actions = document.createElement('span');
      actions.className = 'vertical-comment-actions';

      const btnEdit = document.createElement('button');
      btnEdit.className = 'small-btn';
      btnEdit.textContent = '編集';
      btnEdit.addEventListener('click', (e) => {
        e.stopPropagation();
        openEditCommentModal(c);
      });

      const btnResolve = document.createElement('button');
      btnResolve.className = st === 'ai_resolved' ? 'small-btn ok-outline' : 'small-btn';
      btnResolve.textContent = st === 'ai_resolved' ? '✓ OK' : '✓ 完了';
      btnResolve.addEventListener('click', async (e) => {
        e.stopPropagation();
        await updateCommentStatus(c, 'resolved');
      });

      actions.appendChild(btnEdit);
      actions.appendChild(btnResolve);

      if (st === 'ai_resolved') {
        const btnReopen = document.createElement('button');
        btnReopen.className = 'small-btn';
        btnReopen.textContent = '↩';
        btnReopen.title = '未解決に戻す';
        btnReopen.addEventListener('click', async (e) => {
          e.stopPropagation();
          await updateCommentStatus(c, 'open');
        });
        actions.appendChild(btnReopen);
      }

      const btnDel = document.createElement('button');
      btnDel.className = 'small-btn danger-outline';
      btnDel.textContent = '削除';
      btnDel.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm('このコメントを削除しますか？')) return;
        state.comments = state.comments.filter((x) => x.id !== c.id);
        renderComments();
        renderFileTree();
        renderVerticalView(false);
        await persistComments();
      });

      actions.appendChild(btnDel);
      note.appendChild(textSpan);
      note.appendChild(actions);
      frag.appendChild(note);
    }

    if (bookmarkLine === lineNum) {
      const bmEl = document.createElement('div');
      bmEl.className = 'vertical-bookmark-line';
      bmEl.textContent = `🔖 ここまで推敲済 (L${lineNum})`;
      frag.appendChild(bmEl);
    }
  });

  els.verticalContent.innerHTML = '';
  els.verticalContent.appendChild(frag);
  els.paneVertical.scrollLeft = resetScroll ? 0 : prevScroll;
}

// Comments & Inline Line Edit Modal
function setCommentModalTab(tab) {
  const isEdit = tab === 'editline';
  document.querySelectorAll('[data-modal-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.modalTab === tab);
  });
  els.modalPaneComment?.classList.toggle('hidden', isEdit);
  els.modalPaneEditline?.classList.toggle('hidden', !isEdit);
  els.btnCommentSubmit?.classList.toggle('hidden', isEdit);
  els.btnLineEditSubmit?.classList.toggle('hidden', !isEdit);
  els.btnLineDelete?.classList.toggle('hidden', !isEdit);
  if (!isEdit) {
    renderStamps();
  }
  setTimeout(() => {
    if (isEdit) els.lineEditInput?.focus();
    else els.commentBodyInput?.focus();
  }, 40);
}

function updateModalBookmarkButton(lineNum) {
  if (!els.btnSetBookmark) return;
  const currentBm = getCurrentBookmarkLine();
  els.btnSetBookmark.textContent =
    currentBm === lineNum ? '🔖 しおりを解除' : '🔖 ここまで推敲済';
}

function openCommentModal(lineNum, quote, defaultTab = 'editline', endLineNum = null) {
  if (!state.currentFile) {
    showToast('先にファイルを開いてください', 'error');
    return;
  }
  const endL = endLineNum && endLineNum >= lineNum ? endLineNum : lineNum;
  state.editingCommentId = null;
  if (els.btnCommentSubmit) els.btnCommentSubmit.textContent = 'コメントを保存';
  els.commentLineInput.value = String(lineNum);
  if (els.commentEndLineInput) els.commentEndLineInput.value = String(endL);
  if (els.commentRangeLabel) els.commentRangeLabel.textContent = `(${formatLineRange(lineNum, endL)})`;
  els.commentQuotePreview.textContent = quote || `(${formatLineRange(lineNum, endL)})`;
  els.commentBodyInput.value = '';
  if (els.lineEditInput) {
    els.lineEditInput.value = getLineText(state.currentFile.content, lineNum);
  }
  updateModalBookmarkButton(lineNum);
  els.commentModal.classList.remove('hidden');
  setCommentModalTab(defaultTab);
}

function deleteLineAt(lineNum) {
  if (!state.currentFile) return;
  const lines = state.currentFile.content.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= 1) {
    lines[0] = '';
  } else {
    lines.splice(lineNum - 1, 1);
  }
  els.editorTextarea.value = lines.join('\n');
  onEditorInput();

  // Adjust comment line numbers below deleted line
  let commentsShifted = false;
  for (const c of state.comments) {
    if (c.file !== state.currentFile.path) continue;
    if (c.line > lineNum) {
      c.line--;
      commentsShifted = true;
    }
    if (c.endLine && c.endLine > lineNum) {
      c.endLine--;
      commentsShifted = true;
    } else if (c.endLine && c.endLine < c.line) {
      c.endLine = c.line;
    }
  }
  if (commentsShifted) {
    persistComments();
    renderComments();
  }

  // Adjust bookmark line if needed
  const bm = getCurrentBookmarkLine();
  if (bm && bm > lineNum) {
    setCurrentBookmarkLine(bm - 1);
  } else if (bm === lineNum) {
    setCurrentBookmarkLine(Math.max(1, lineNum - 1));
  }

  els.commentModal.classList.add('hidden');
  if (state.diffEnabled) {
    renderDiffView(true);
  } else if (isPreviewVisible()) {
    if (state.isVertical) renderVerticalView(false);
    else renderReviewView();
  }
  showToast(`L${lineNum} を削除しました（下書き自動保存済）`, 'success');
}

function openEditCommentModal(comment) {
  const startL = comment.line || 1;
  const endL = comment.endLine && comment.endLine >= startL ? comment.endLine : startL;
  state.editingCommentId = comment.id;
  if (els.btnCommentSubmit) els.btnCommentSubmit.textContent = 'コメントを更新';
  els.commentLineInput.value = String(startL);
  if (els.commentEndLineInput) els.commentEndLineInput.value = String(endL);
  if (els.commentRangeLabel) els.commentRangeLabel.textContent = `(${formatLineRange(startL, endL)})`;
  els.commentQuotePreview.textContent = comment.quote || `(${formatLineRange(startL, endL)})`;
  els.commentBodyInput.value = comment.body || '';
  if (els.lineEditInput && state.currentFile && state.currentFile.path === comment.file) {
    els.lineEditInput.value = getLineText(state.currentFile.content, startL);
  }
  els.commentModal.classList.remove('hidden');
  setCommentModalTab('comment');
}

function submitLineEditFromModal() {
  if (!state.currentFile || !els.lineEditInput) return;
  const lineNum = parseInt(els.commentLineInput.value, 10) || 1;
  const lines = state.currentFile.content.replace(/\r\n/g, '\n').split('\n');
  lines[lineNum - 1] = els.lineEditInput.value;
  els.editorTextarea.value = lines.join('\n');
  onEditorInput();
  els.commentModal.classList.add('hidden');
  if (state.diffEnabled) {
    renderDiffView(true);
  } else if (isPreviewVisible()) {
    if (state.isVertical) renderVerticalView(false);
    else renderReviewView();
  }
  showToast('該当行を反映しました（下書き自動保存済）', 'success');
}

async function submitComment() {
  const body = els.commentBodyInput.value.trim();
  if (!body) {
    showToast('コメント内容を入力してください', 'error');
    return;
  }

  let toastMsg = 'コメントを下書き保存しました（「GitHub反映」でまとめてPush）';
  if (state.editingCommentId) {
    const target = state.comments.find((c) => c.id === state.editingCommentId);
    if (target) {
      target.body = body;
      toastMsg = 'コメントを更新しました（下書き保存済）';
    }
    state.editingCommentId = null;
  } else {
    const line = parseInt(els.commentLineInput.value, 10) || 1;
    const endLine = parseInt(els.commentEndLineInput?.value, 10) || line;
    const quote = els.commentQuotePreview.textContent.trim();
    state.comments.push({
      id: generateCommentId(),
      file: state.currentFile.path,
      line,
      endLine: endLine >= line ? endLine : line,
      quote,
      body,
      status: 'open',
      resolved: false,
      createdAt: formatTimestamp(),
      commitSha: state.commits[0]?.shortSha || '',
    });
  }

  els.commentModal.classList.add('hidden');
  renderComments();
  renderFileTree();
  if (state.diffEnabled) {
    renderDiffView(true);
  } else if (isPreviewVisible()) {
    if (state.isVertical) renderVerticalView(false);
    else renderReviewView();
  }

  setStatus('コメントを下書き保存しました');
  try {
    await persistComments();
    showToast(toastMsg, 'success');
  } catch (err) {
    showToast(`コメント保存エラー: ${err.message}`, 'error');
  }
}

function renderComments() {
  const onlyCurrent = els.filterCurrentFile.checked;
  const showResolved = els.filterShowResolved.checked;

  const openTotal = state.comments.filter((c) => getCommentStatus(c) !== 'resolved').length;
  els.commentCountBadge.textContent = String(openTotal);
  els.commentCountBadge.classList.toggle('hidden', openTotal === 0);

  const visible = state.comments.filter((c) => {
    const st = getCommentStatus(c);
    if (!showResolved && st === 'resolved') return false;
    if (onlyCurrent && state.currentFile && c.file !== state.currentFile.path) return false;
    return true;
  });

  els.commentsList.innerHTML = '';
  if (visible.length === 0) {
    els.commentsList.innerHTML = '<div class="empty-state">表示するコメントはありません</div>';
    return;
  }

  for (const c of visible) {
    const st = getCommentStatus(c);
    const isFromAi = c.author === 'ai';
    const card = document.createElement('div');
    card.className = `comment-card${st === 'resolved' ? ' resolved' : st === 'ai_resolved' ? ' ai-resolved' : ''}${isFromAi ? ' from-ai' : ''}`;
    const verLabel =
      state.currentFile && c.file === state.currentFile.path
        ? resolveCommentVersionLabel(c)
        : c.commitSha
          ? `@${c.commitSha.slice(0, 7)}`
          : '';
    const authorBadge = isFromAi ? '<span class="ai-author-badge">🤖 AIコメント</span>' : '';
    const statusBadge =
      st === 'resolved'
        ? '<span class="diff-comment-badge-resolved">[✓ OK済]</span>'
        : st === 'ai_resolved'
          ? '<span class="diff-comment-badge-ai">[🤖 AI修正済]</span>'
          : '<span class="diff-comment-badge-open">[未解決]</span>';
    card.innerHTML = `
      <div class="comment-card-meta">
        <span>${authorBadge}${statusBadge} ${escapeHtml(c.file)} : ${formatLineRange(c.line, c.endLine)}</span>
        <span>${escapeHtml(c.createdAt)}</span>
      </div>
      ${verLabel ? `<div class="comment-card-meta"><span>版: ${escapeHtml(verLabel)}</span></div>` : ''}
      <div class="comment-card-quote" title="クリックして該当行へ移動">${escapeHtml(c.quote || '(引用なし)')}</div>
      <div class="comment-card-body">${escapeHtml(c.body)}</div>
      <div class="comment-card-actions">
        <button class="small-btn btn-edit-comment">編集</button>
        ${st !== 'resolved' ? `<button class="small-btn ok-outline btn-ok-comment">${st === 'ai_resolved' ? '✓ OK' : '✓ 完了'}</button>` : ''}
        ${st !== 'open' ? '<button class="small-btn btn-reopen-comment">↩ 戻す</button>' : ''}
        <button class="small-btn danger-outline btn-delete-comment">削除</button>
      </div>
    `;

    card.querySelector('.btn-edit-comment').addEventListener('click', () => {
      openEditCommentModal(c);
    });

    card.querySelector('.comment-card-quote').addEventListener('click', async () => {
      if (!state.currentFile || state.currentFile.path !== c.file) {
        await openFile(c.file);
      }
      jumpToLine(c.line);
      closeAllMobileDrawers();
    });

    card.querySelector('.btn-ok-comment')?.addEventListener('click', async () => {
      try {
        await updateCommentStatus(c, 'resolved');
      } catch (err) {
        showToast(`更新エラー: ${err.message}`, 'error');
      }
    });

    card.querySelector('.btn-reopen-comment')?.addEventListener('click', async () => {
      try {
        await updateCommentStatus(c, 'open');
      } catch (err) {
        showToast(`更新エラー: ${err.message}`, 'error');
      }
    });

    card.querySelector('.btn-delete-comment').addEventListener('click', async () => {
      if (!confirm('このコメントを削除しますか？')) return;
      state.comments = state.comments.filter((item) => item.id !== c.id);
      renderComments();
      renderFileTree();
      if (state.diffEnabled) {
        renderDiffView(true);
      } else if (isPreviewVisible()) {
        if (state.isVertical) renderVerticalView(false);
        else renderReviewView();
      }
      try {
        await persistComments();
        showToast('コメントを削除しました');
      } catch (err) {
        showToast(`削除エラー: ${err.message}`, 'error');
      }
    });

    els.commentsList.appendChild(card);
  }
}

// Search & Replace
function buildSearchRegex(query, useRegex) {
  if (!query) return null;
  try {
    const pattern = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(pattern, 'g');
  } catch {
    return null;
  }
}

function updateSearchMatches(jump = false) {
  const query = els.searchInput.value;
  const text = els.editorTextarea.value;
  const regex = buildSearchRegex(query, els.searchRegex.checked);
  state.searchMatches = [];
  if (regex) {
    let m;
    while ((m = regex.exec(text)) !== null) {
      if (m[0].length === 0) {
        regex.lastIndex++;
        continue;
      }
      state.searchMatches.push({ start: m.index, end: m.index + m[0].length });
    }
  }
  els.searchCount.textContent = `${state.searchMatches.length}件`;
  if (state.searchMatches.length === 0) {
    state.searchIndex = -1;
    return;
  }
  if (jump) {
    state.searchIndex = 0;
    focusSearchMatch(0);
  }
}

function focusSearchMatch(index) {
  if (state.searchMatches.length === 0) return;
  const len = state.searchMatches.length;
  state.searchIndex = ((index % len) + len) % len;
  const hit = state.searchMatches[state.searchIndex];
  if (state.view !== 'editor' && state.view !== 'both' && state.view !== 'split-file') {
    setView(isMobile() ? 'editor' : 'both');
  }
  els.editorTextarea.focus();
  els.editorTextarea.setSelectionRange(hit.start, hit.end);
  els.searchCount.textContent = `${state.searchIndex + 1}/${len}件`;
}

function replaceCurrentMatch() {
  if (state.searchIndex < 0 || !state.searchMatches[state.searchIndex]) {
    updateSearchMatches(true);
    return;
  }
  const hit = state.searchMatches[state.searchIndex];
  const rep = els.replaceInput.value;
  const val = els.editorTextarea.value;
  els.editorTextarea.value = val.slice(0, hit.start) + rep + val.slice(hit.end);
  onEditorInput();
  updateSearchMatches(false);
  if (state.searchMatches.length > 0) {
    focusSearchMatch(state.searchIndex);
  }
}

function replaceAllMatches() {
  const regex = buildSearchRegex(els.searchInput.value, els.searchRegex.checked);
  if (!regex) return;
  const rep = els.replaceInput.value;
  const count = state.searchMatches.length;
  if (count === 0) return;
  els.editorTextarea.value = els.editorTextarea.value.replace(regex, rep);
  onEditorInput();
  updateSearchMatches(false);
  showToast(`${count}件を置換しました`, 'success');
}

// Editor Stats & Input
function updateStats() {
  const text = els.editorTextarea.value || '';
  const charsNoNewline = text.replace(/\r?\n/g, '').length;
  const lines = text ? text.split('\n').length : 0;
  els.statChars.textContent = `${charsNoNewline.toLocaleString()} 文字`;
  els.statLines.textContent = `${lines.toLocaleString()} 行`;

  const selLen = Math.abs(els.editorTextarea.selectionEnd - els.editorTextarea.selectionStart);
  if (selLen > 0) {
    els.statSelection.textContent = `| 選択: ${selLen} 文字`;
    els.statSelection.classList.remove('hidden');
  } else {
    els.statSelection.classList.add('hidden');
  }
}

let previewSyncTimer = null;

function onEditorInput() {
  if (!state.currentFile) return;
  const { path, savedContent } = state.currentFile;
  state.currentFile.content = els.editorTextarea.value;
  if (state.currentFile.content !== savedContent) {
    state.draftFiles.set(path, state.currentFile.content);
  } else {
    state.draftFiles.delete(path);
  }
  saveDraftsToStorage();
  updateSaveIndicator();
  updateStats();
  setStatus('下書き自動保存済');
  if (state.view === 'both') {
    clearTimeout(previewSyncTimer);
    previewSyncTimer = setTimeout(() => {
      if (state.isVertical) {
        renderVerticalView(false);
      } else {
        renderReviewView();
      }
    }, 120);
  }
}

// Event Bindings
function bindEvents() {
  // Unified view switcher
  document.querySelectorAll('.seg-btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  // Sidebar toggle
  $('btn-toggle-sidebar').addEventListener('click', () => {
    els.sidebar.classList.toggle('collapsed');
    updateBackdrop();
  });

  els.drawerBackdrop.addEventListener('click', closeAllMobileDrawers);
  els.repoBadge.addEventListener('click', openSettingsModal);
  els.repoBadge.style.cursor = 'pointer';

  // File filter & refresh
  els.fileFilter.addEventListener('input', renderFileTree);
  $('btn-refresh-tree').addEventListener('click', pullLatest);
  $('btn-pull').addEventListener('click', pullLatest);
  $('btn-collapse-all').addEventListener('click', () => {
    state.openFolders.clear();
    renderFileTree();
  });

  // Editor events
  els.editorTextarea.addEventListener('input', onEditorInput);
  els.editorTextarea.addEventListener('select', updateStats);
  els.editorTextarea.addEventListener('keyup', updateStats);
  els.editorTextarea.addEventListener('mouseup', updateStats);

  // Secondary file
  els.secondaryFileSelect.addEventListener('change', (e) => {
    openSecondaryFile(e.target.value);
  });

  els.secondaryTextarea.addEventListener('input', () => {
    if (!state.secondaryFile) return;
    const { path, savedContent } = state.secondaryFile;
    state.secondaryFile.content = els.secondaryTextarea.value;
    if (state.secondaryFile.content !== savedContent) {
      state.draftFiles.set(path, state.secondaryFile.content);
    } else {
      state.draftFiles.delete(path);
    }
    saveDraftsToStorage();
    updateSaveIndicator();
    setStatus('下書き自動保存済');
  });

  $('btn-swap-panes').addEventListener('click', async () => {
    if (!state.currentFile || !state.secondaryFile) return;
    const oldLeft = state.currentFile.path;
    const oldRight = state.secondaryFile.path;
    await openFile(oldRight);
    els.secondaryFileSelect.value = oldLeft;
    await openSecondaryFile(oldLeft);
  });

  // Diff controls & click-to-edit / OK buttons inside diff view
  els.diffView?.addEventListener('click', async (e) => {
    const actionBtn = e.target.closest('[data-diff-comment-action]');
    if (actionBtn) {
      e.stopPropagation();
      const cid = actionBtn.dataset.commentId;
      const targetComment = state.comments.find((c) => c.id === cid);
      if (targetComment) {
        const nextSt = actionBtn.dataset.diffCommentAction === 'ok' ? 'resolved' : 'open';
        await updateCommentStatus(targetComment, nextSt);
      }
      return;
    }
    const sel = window.getSelection()?.toString().trim();
    if (sel) return;
    const target = e.target.closest('[data-diff-new-line]');
    if (!target || !state.currentFile) return;
    const lineNum = parseInt(target.dataset.diffNewLine, 10);
    if (Number.isNaN(lineNum)) return;
    const rawText = getLineText(state.currentFile.content, lineNum).trim();
    openCommentModal(lineNum, rawText, 'editline');
  });
  els.diffBaseSelect.addEventListener('change', (e) => selectDiffBase(e.target.value));
  els.diffHeadSelect?.addEventListener('change', (e) => selectDiffHead(e.target.value));
  els.btnDiffOnlyChanges?.addEventListener('click', () => {
    state.diffOnlyChanges = !state.diffOnlyChanges;
    renderDiffView();
  });
  els.btnDiffShowComments?.addEventListener('click', () => {
    const order = ['all', 'open', 'off'];
    const next = order[(order.indexOf(state.diffCommentMode) + 1) % order.length];
    state.diffCommentMode = next;
    renderDiffView(true);
  });
  els.btnDiffPrev?.addEventListener('click', () => {
    const nextIdx = state.diffHunkCursor <= 0 ? state.diffHunkCount - 1 : state.diffHunkCursor - 1;
    jumpToDiffHunk(nextIdx);
  });
  els.btnDiffNext?.addEventListener('click', () => {
    const nextIdx = state.diffHunkCursor < 0 ? 0 : state.diffHunkCursor + 1;
    jumpToDiffHunk(nextIdx);
  });
  els.btnDiffLayout.addEventListener('click', () => {
    state.diffLayout = state.diffLayout === 'side-by-side' ? 'unified' : 'side-by-side';
    renderDiffView();
  });
  els.btnRestoreBase.addEventListener('click', () => {
    if (!state.currentFile || state.diffBaseKey === 'saved') return;
    if (!confirm('選択中の過去バージョンの内容をエディタに復元しますか？（まだ自動保存はされません）')) return;
    els.editorTextarea.value = state.diffBaseContent;
    onEditorInput();
    setView(isMobile() ? 'editor' : 'both');
    showToast('過去バージョンを復元しました。「GitHub反映」を押すと確定します', 'success');
  });

  // Secondary pane editor/preview toggle
  document.querySelectorAll('.seg-btn[data-sec-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.secondaryMode = btn.dataset.secMode;
      renderSecondaryPane();
    });
  });

  // View option toggles (same granularity: 縦書き / 2ファイル / 差分)
  els.btnVerticalToggle?.addEventListener('click', () => {
    if (!isPreviewVisible()) {
      state.isVertical = true;
      state.diffEnabled = false;
      if (state.splitEnabled) {
        state.view = 'preview';
      } else {
        state.view = isMobile() ? 'preview' : 'both';
      }
      updateLayout();
    } else {
      state.isVertical = !state.isVertical;
      updateLayout();
    }
  });
  els.btnSplitToggle?.addEventListener('click', () => {
    state.splitEnabled = !state.splitEnabled;
    if (state.splitEnabled) {
      state.diffEnabled = false;
      if (state.view === 'both') state.view = 'editor';
    }
    updateLayout();
  });
  els.btnDiffToggle?.addEventListener('click', async () => {
    state.diffEnabled = !state.diffEnabled;
    if (state.diffEnabled) {
      state.splitEnabled = false;
      // When there are no local drafts, auto-select the previous commit so AI edits diff immediately
      if (!hasUnsavedChanges() && state.diffBaseKey === 'saved' && state.commits.length >= 2) {
        updateLayout();
        await selectDiffBase(state.commits[1].sha);
        return;
      }
    }
    updateLayout();
  });
  els.paneVertical.addEventListener(
    'wheel',
    (e) => {
      if (e.deltaY !== 0 && Math.abs(e.deltaX) < Math.abs(e.deltaY)) {
        e.preventDefault();
        els.paneVertical.scrollLeft -= e.deltaY;
      }
    },
    { passive: false }
  );
  $('btn-font-inc').addEventListener('click', () => {
    state.fontSize = Math.min(26, state.fontSize + 2);
    document.documentElement.style.setProperty('--editor-font-size', `${state.fontSize}px`);
  });
  $('btn-font-dec').addEventListener('click', () => {
    state.fontSize = Math.max(12, state.fontSize - 2);
    document.documentElement.style.setProperty('--editor-font-size', `${state.fontSize}px`);
  });

  // Comment button (auto-quotes selection or cursor line, supporting multi-line ranges)
  $('btn-add-comment-selection').addEventListener('click', () => {
    if (!state.currentFile) return;
    if (pendingSelectionRange) {
      const { startLine, endLine, quote } = pendingSelectionRange;
      window.getSelection()?.removeAllRanges();
      els.selectionCommentBar?.classList.add('hidden');
      pendingSelectionRange = null;
      openCommentModal(startLine, quote, 'comment', endLine);
      return;
    }
    const start = els.editorTextarea.selectionStart;
    const end = els.editorTextarea.selectionEnd;
    const startLine = getLineFromOffset(els.editorTextarea.value, start);
    const endLine = start !== end ? getLineFromOffset(els.editorTextarea.value, Math.max(start, end - 1)) : startLine;
    const selectedText = start !== end ? trimQuoteForStorage(els.editorTextarea.value.slice(start, end)) : '';
    const quote = selectedText || getLineText(els.editorTextarea.value, startLine).trim();
    openCommentModal(startLine, quote, 'comment', endLine);
  });

  // Floating selection comment button (for pinpoint sentence or multi-paragraph selection in preview/vertical)
  document.addEventListener('selectionchange', updateFloatingSelectionBar);
  els.btnSelectionCommentGo?.addEventListener('click', () => {
    if (!pendingSelectionRange) return;
    const { startLine, endLine, quote } = pendingSelectionRange;
    window.getSelection()?.removeAllRanges();
    els.selectionCommentBar?.classList.add('hidden');
    pendingSelectionRange = null;
    openCommentModal(startLine, quote, 'comment', endLine);
  });

  // Comment / Line Edit modal
  document.querySelectorAll('[data-modal-tab]').forEach((btn) => {
    btn.addEventListener('click', () => setCommentModalTab(btn.dataset.modalTab));
  });
  $('btn-comment-modal-close').addEventListener('click', () => els.commentModal.classList.add('hidden'));
  $('btn-comment-cancel').addEventListener('click', () => els.commentModal.classList.add('hidden'));
  $('btn-comment-submit').addEventListener('click', submitComment);
  els.btnLineEditSubmit?.addEventListener('click', submitLineEditFromModal);
  els.btnLineDelete?.addEventListener('click', () => {
    const lineNum = parseInt(els.commentLineInput.value, 10) || 1;
    deleteLineAt(lineNum);
  });
  els.btnSetBookmark?.addEventListener('click', () => {
    const lineNum = parseInt(els.commentLineInput.value, 10) || 1;
    const currentBm = getCurrentBookmarkLine();
    if (currentBm === lineNum) {
      setCurrentBookmarkLine(null);
      showToast('推敲しおりを解除しました');
    } else {
      setCurrentBookmarkLine(lineNum);
      showToast(`L${lineNum} に「ここまで推敲済」しおりを挟みました`, 'success');
    }
    els.commentModal.classList.add('hidden');
    if (isPreviewVisible()) {
      if (state.isVertical) renderVerticalView(false);
      else renderReviewView();
    }
  });
  els.btnJumpBookmark?.addEventListener('click', () => {
    const bm = getCurrentBookmarkLine();
    if (bm) jumpToLine(bm);
  });
  els.btnSections?.addEventListener('click', () => {
    renderSectionsModal();
    els.sectionsModal?.classList.remove('hidden');
  });
  $('btn-sections-modal-close')?.addEventListener('click', () => els.sectionsModal?.classList.add('hidden'));
  $('btn-sections-done')?.addEventListener('click', () => els.sectionsModal?.classList.add('hidden'));
  $('btn-sections-clear')?.addEventListener('click', () => {
    if (!confirm('このファイルのセクション推敲済チェックをすべて解除しますか？')) return;
    setCheckedSectionsForCurrentFile(new Set());
    renderSectionsModal();
    if (isPreviewVisible()) {
      if (state.isVertical) renderVerticalView(false);
      else renderReviewView();
    }
  });
  els.btnAddStamp?.addEventListener('click', () => {
    const label = prompt('よく使うコメントスタンプを追加してください（例：比喩を足す）');
    if (!label || !label.trim()) return;
    const stamps = loadStamps();
    if (!stamps.includes(label.trim())) {
      stamps.push(label.trim());
      saveStamps(stamps);
      renderStamps();
    }
  });
  els.lineEditInput?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      submitLineEditFromModal();
    }
  });

  // Right drawers
  $('btn-comments').addEventListener('click', () => {
    els.historyPanel.classList.add('hidden');
    els.commentsPanel.classList.toggle('hidden');
    updateBackdrop();
  });
  $('btn-close-comments').addEventListener('click', () => {
    els.commentsPanel.classList.add('hidden');
    updateBackdrop();
  });
  els.filterCurrentFile.addEventListener('change', renderComments);
  els.filterShowResolved.addEventListener('change', renderComments);

  $('btn-copy-ai-prompt').addEventListener('click', async () => {
    const fileFilter = els.filterCurrentFile.checked && state.currentFile ? state.currentFile.path : null;
    const prompt = buildAiPrompt(state.comments, fileFilter);
    if (!prompt) {
      showToast('未解決のコメントがありません', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(prompt);
      showToast('AIへの修正指示プロンプトをコピーしました', 'success');
    } catch {
      showToast('クリップボードへのコピーに失敗しました', 'error');
    }
  });

  $('btn-history').addEventListener('click', () => {
    els.commentsPanel.classList.add('hidden');
    els.historyPanel.classList.toggle('hidden');
    updateBackdrop();
  });
  $('btn-close-history').addEventListener('click', () => {
    els.historyPanel.classList.add('hidden');
    updateBackdrop();
  });
  $('btn-refresh-history').addEventListener('click', loadCommitsForCurrentFile);

  // Save / Commit modal (batch all drafts into 1 commit)
  els.btnSave.addEventListener('click', () => {
    const pending = getPendingCommitFiles();
    if (pending.length === 0) return;
    els.commitFilesList.innerHTML = pending
      .map((f) => `<li>${escapeHtml(f.path)}</li>`)
      .join('');
    els.commitMessageInput.value = '';
    els.commitModal.classList.remove('hidden');
    setTimeout(() => els.commitMessageInput.focus(), 50);
  });
  $('btn-commit-modal-close').addEventListener('click', () => els.commitModal.classList.add('hidden'));
  $('btn-commit-cancel').addEventListener('click', () => els.commitModal.classList.add('hidden'));
  $('btn-commit-confirm').addEventListener('click', async () => {
    const msg = els.commitMessageInput.value.trim();
    els.commitModal.classList.add('hidden');
    await pushAllDrafts(msg);
  });
  $('btn-discard-drafts').addEventListener('click', async () => {
    if (!confirm('すべてのローカル下書き（未Pushの編集・コメント）を破棄してGitHubの最新に戻しますか？')) {
      return;
    }
    state.draftFiles.clear();
    state.commentsDirty = false;
    saveDraftsToStorage();
    els.commitModal.classList.add('hidden');
    await pullLatest();
    showToast('下書きを破棄してGitHub版に戻しました');
  });

  // New File modal
  $('btn-new-file').addEventListener('click', () => {
    els.newfilePathInput.value = '';
    els.newfileModal.classList.remove('hidden');
    setTimeout(() => els.newfilePathInput.focus(), 50);
  });
  $('btn-newfile-modal-close').addEventListener('click', () => els.newfileModal.classList.add('hidden'));
  $('btn-newfile-cancel').addEventListener('click', () => els.newfileModal.classList.add('hidden'));
  $('btn-newfile-confirm').addEventListener('click', async () => {
    const path = els.newfilePathInput.value.trim().replace(/^\/+/, '');
    if (!path) return;
    els.newfileModal.classList.add('hidden');
    try {
      if (state.isDemo) {
        DEMO_FILES[path] = `# ${path}\n\n`;
      } else {
        await state.client.saveFile(path, `# ${path}\n\n`, `Create ${path}`);
      }
      state.files.push({ path, sha: 'new' });
      state.files.sort((a, b) => a.path.localeCompare(b.path, 'ja'));
      renderFileTree();
      renderSecondaryFileOptions();
      await openFile(path);
      showToast(`${path} を作成しました`, 'success');
    } catch (err) {
      showToast(`作成エラー: ${err.message}`, 'error');
    }
  });

  // Search bar
  $('btn-search').addEventListener('click', () => {
    els.searchBar.classList.toggle('hidden');
    if (!els.searchBar.classList.contains('hidden')) {
      els.searchInput.focus();
      updateSearchMatches(false);
    }
  });
  $('btn-search-close').addEventListener('click', () => els.searchBar.classList.add('hidden'));
  els.searchInput.addEventListener('input', () => updateSearchMatches(true));
  els.searchRegex.addEventListener('change', () => updateSearchMatches(true));
  $('btn-search-next').addEventListener('click', () => focusSearchMatch(state.searchIndex + 1));
  $('btn-search-prev').addEventListener('click', () => focusSearchMatch(state.searchIndex - 1));
  $('btn-replace-one').addEventListener('click', replaceCurrentMatch);
  $('btn-replace-all').addEventListener('click', replaceAllMatches);

  // Settings, Zen & Theme
  const setZenMode = (enabled) => {
    els.appShell.classList.toggle('zen-mode', enabled);
    els.btnExitZen.classList.toggle('hidden', !enabled);
    if (enabled) {
      els.commentsPanel.classList.add('hidden');
      els.historyPanel.classList.add('hidden');
      els.drawerBackdrop.classList.add('hidden');
    }
  };
  $('btn-zen').addEventListener('click', () => setZenMode(true));
  els.btnExitZen.addEventListener('click', () => setZenMode(false));
  $('btn-theme').addEventListener('click', toggleTheme);
  $('btn-settings').addEventListener('click', openSettingsModal);
  $('btn-settings-modal-close').addEventListener('click', () => els.settingsModal.classList.add('hidden'));
  $('btn-settings-cancel').addEventListener('click', () => els.settingsModal.classList.add('hidden'));

  $('btn-use-demo').addEventListener('click', async () => {
    state.isDemo = true;
    state.client = null;
    els.settingsModal.classList.add('hidden');
    await connectAndLoad();
  });

  $('btn-settings-save').addEventListener('click', async () => {
    const owner = els.cfgOwner.value.trim();
    const repo = els.cfgRepo.value.trim();
    const branch = els.cfgBranch.value.trim() || 'main';
    const commentFile = els.cfgCommentFile.value.trim() || 'REVIEW_COMMENTS.md';
    const token = els.cfgToken.value.trim();

    if (!owner || !repo || !token) {
      showToast('ユーザー名・リポジトリ名・トークンを入力してください', 'error');
      return;
    }

    state.config = { owner, repo, branch, commentFile, token };
    localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(state.config));
    state.isDemo = false;
    state.client = new GitHubClient(state.config);
    els.settingsModal.classList.add('hidden');
    await connectAndLoad();
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveDraftsToStorage();
      showToast('下書きをブラウザに保存しました（GitHubへ反映するには右上の「GitHub反映」を押してください）', 'success');
    } else if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      els.searchBar.classList.remove('hidden');
      els.searchInput.focus();
      els.searchInput.select();
    } else if (e.key === 'Escape') {
      if (els.appShell.classList.contains('zen-mode')) {
        els.appShell.classList.remove('zen-mode');
        els.btnExitZen.classList.add('hidden');
      }
      els.commentModal.classList.add('hidden');
      els.sectionsModal?.classList.add('hidden');
      els.commitModal.classList.add('hidden');
      els.newfileModal.classList.add('hidden');
      els.settingsModal.classList.add('hidden');
      els.searchBar.classList.add('hidden');
    }
  });

  // Auto-save handles persistence across reloads; no blocking beforeunload dialog needed
}

// Init
async function init() {
  initTheme();
  if (isMobile()) {
    els.sidebar.classList.add('collapsed');
  }
  bindEvents();
  setView(state.view);
  const configured = loadConfig();
  await connectAndLoad();
  if (!configured) {
    // Let user try demo immediately without blocking modal
    showToast('デモモードで起動中。右上の⚙からGitHubリポジトリに接続できます');
  }
}

init();
