/**
 * Structured Markdown comment store (human + AI readable)
 * Format stored in REVIEW_COMMENTS.md automatically by the app.
 */

export function generateCommentId() {
  return `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function getCommentStatus(c) {
  if (c.status === 'open' || c.status === 'ai_resolved' || c.status === 'resolved') {
    return c.status;
  }
  return c.resolved ? 'resolved' : 'open';
}

export function serializeCommentsMarkdown(comments) {
  const lines = [
    '# 小説レビューコメント',
    '',
    '> このファイルは Novel Studio により自動管理されています。',
    '> ステータス: `[open]` 未対応 / `[ai_resolved]` AI修正済（作者確認待ち） / `[resolved]` 作者確認済（OK）',
    '> AIが提案・質問コメントを追記する場合は `### [open][AI] Lxx | YYYY-MM-DD HH:MM` のように `[AI]` を付けてください。',
    '> AIに修正を依頼する際は「`REVIEW_COMMENTS.md` の `[open]` コメントを該当ファイルに反映し、`[ai_resolved]` に更新してください」と伝えてください。',
    '',
  ];

  // Group by file
  const byFile = new Map();
  for (const c of comments) {
    if (!byFile.has(c.file)) byFile.set(c.file, []);
    byFile.get(c.file).push(c);
  }

  const sortedFiles = Array.from(byFile.keys()).sort((a, b) => a.localeCompare(b, 'ja'));
  for (const file of sortedFiles) {
    lines.push(`## ${file}`, '');
    const list = byFile.get(file).slice().sort((a, b) => (a.line || 0) - (b.line || 0));
    for (const c of list) {
      const status = getCommentStatus(c);
      const authorTag = c.author === 'ai' ? '[AI]' : '';
      const startL = c.line || 1;
      const endL = c.endLine && c.endLine > startL ? c.endLine : null;
      const lineStr = endL ? `L${startL}-L${endL}` : `L${startL}`;
      const revSuffix = c.commitSha ? ` @${c.commitSha}` : '';
      lines.push(`### [${status}]${authorTag} ${lineStr} | ${c.createdAt || ''}${revSuffix} <!-- id:${c.id} -->`);
      if (c.quote) {
        for (const qLine of c.quote.replace(/\r\n/g, '\n').split('\n')) {
          lines.push(`> ${qLine}`);
        }
        lines.push('');
      }
      lines.push((c.body || '').trim(), '');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function parseCommentsMarkdown(mdText) {
  if (!mdText || !mdText.trim()) return [];
  const lines = mdText.replace(/\r\n/g, '\n').split('\n');
  const comments = [];
  let currentFile = null;
  let current = null;
  let bodyLines = [];
  let quoteLines = [];
  let readingQuote = false;

  const flush = () => {
    if (!current) return;
    current.quote = quoteLines.join('\n').trim();
    current.body = bodyLines.join('\n').trim();
    comments.push(current);
    current = null;
    bodyLines = [];
    quoteLines = [];
    readingQuote = false;
  };

  for (const rawLine of lines) {
    const fileMatch = rawLine.match(/^##\s+(.+?)\s*$/);
    if (fileMatch) {
      flush();
      currentFile = fileMatch[1].trim();
      continue;
    }

    const headerMatch = rawLine.match(
      /^###\s+\[(open|ai_resolved|resolved)\]\s*(?:\[(AI|ai)\])?\s+L(\d+)(?:-L(\d+))?\s*\|\s*([^<]*?)\s*(?:<!--\s*id:([^\s>]+)\s*-->)?\s*$/
    );
    if (headerMatch && currentFile) {
      flush();
      const status = headerMatch[1];
      const author = headerMatch[2] ? 'ai' : 'user';
      const startL = parseInt(headerMatch[3], 10) || 1;
      const endL = headerMatch[4] ? parseInt(headerMatch[4], 10) : startL;
      const rawMeta = headerMatch[5].trim();
      const revMatch = rawMeta.match(/\s+@([0-9a-f]{6,40})$/i);
      const commitSha = revMatch ? revMatch[1] : '';
      const createdAt = revMatch ? rawMeta.slice(0, revMatch.index).trim() : rawMeta;
      current = {
        id: headerMatch[6] || generateCommentId(),
        file: currentFile,
        status,
        author,
        resolved: status === 'resolved',
        line: startL,
        endLine: endL >= startL ? endL : startL,
        createdAt,
        commitSha,
        quote: '',
        body: '',
      };
      readingQuote = true;
      continue;
    }

    if (!current) continue;

    if (readingQuote && rawLine.startsWith('>')) {
      quoteLines.push(rawLine.replace(/^>\s?/, ''));
    } else if (readingQuote && rawLine.trim() === '' && quoteLines.length > 0) {
      readingQuote = false;
    } else {
      readingQuote = false;
      bodyLines.push(rawLine);
    }
  }

  flush();
  return comments;
}

export function buildAiPrompt(comments, filterFile = null) {
  const openComments = comments.filter(
    (c) => getCommentStatus(c) === 'open' && (!filterFile || c.file === filterFile)
  );
  if (openComments.length === 0) return '';

  const lines = [
    '以下のレビューコメントを該当の小説ファイルに反映して修正し、反映したコメントのステータスを [ai_resolved] に更新してください。',
    '',
  ];

  const byFile = new Map();
  for (const c of openComments) {
    if (!byFile.has(c.file)) byFile.set(c.file, []);
    byFile.get(c.file).push(c);
  }

  for (const [file, list] of byFile.entries()) {
    lines.push(`【ファイル: ${file}】`);
    for (const c of list.sort((a, b) => a.line - b.line)) {
      const rangeLabel = c.endLine && c.endLine > c.line ? `${c.line}〜${c.endLine}行目` : `${c.line}行目付近`;
      lines.push(`- ${rangeLabel}`);
      if (c.quote) {
        lines.push(`  対象文: 「${c.quote.replace(/\n/g, ' / ')}」`);
      }
      lines.push(`  修正指示: ${c.body}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}
