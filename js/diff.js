/**
 * Line-level and character-level diff utilities for Japanese prose
 */

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Compute LCS-based diff on arrays of items
 */
function computeArrayDiff(a, b) {
  const n = a.length;
  const m = b.length;

  // Trim common prefix and suffix for speed on large novels
  let start = 0;
  while (start < n && start < m && a[start] === b[start]) start++;

  let endA = n - 1;
  let endB = m - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const prefix = [];
  for (let i = 0; i < start; i++) {
    prefix.push({ type: 'equal', value: a[i] });
  }

  const suffix = [];
  for (let i = endA + 1; i < n; i++) {
    suffix.push({ type: 'equal', value: a[i] });
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const lenA = midA.length;
  const lenB = midB.length;

  // Guard against huge O(N*M) allocations
  if (lenA * lenB > 1_200_000) {
    const fallback = [];
    for (const v of midA) fallback.push({ type: 'delete', value: v });
    for (const v of midB) fallback.push({ type: 'insert', value: v });
    return [...prefix, ...fallback, ...suffix];
  }

  const dp = Array.from({ length: lenA + 1 }, () => new Int32Array(lenB + 1));
  for (let i = lenA - 1; i >= 0; i--) {
    for (let j = lenB - 1; j >= 0; j--) {
      if (midA[i] === midB[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const mid = [];
  let i = 0;
  let j = 0;
  while (i < lenA && j < lenB) {
    if (midA[i] === midB[j]) {
      mid.push({ type: 'equal', value: midA[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      mid.push({ type: 'delete', value: midA[i] });
      i++;
    } else {
      mid.push({ type: 'insert', value: midB[j] });
      j++;
    }
  }
  while (i < lenA) {
    mid.push({ type: 'delete', value: midA[i++] });
  }
  while (j < lenB) {
    mid.push({ type: 'insert', value: midB[j++] });
  }

  return [...prefix, ...mid, ...suffix];
}

/**
 * Character-level inline diff for two modified lines
 */
function renderInlineDiff(oldLine, newLine) {
  if (oldLine.length * newLine.length > 160_000) {
    return {
      oldHtml: `<span class="diff-word-del">${escapeHtml(oldLine)}</span>`,
      newHtml: `<span class="diff-word-add">${escapeHtml(newLine)}</span>`,
    };
  }
  const ops = computeArrayDiff(Array.from(oldLine), Array.from(newLine));
  let oldHtml = '';
  let newHtml = '';
  for (const op of ops) {
    const escaped = escapeHtml(op.value);
    if (op.type === 'equal') {
      oldHtml += escaped;
      newHtml += escaped;
    } else if (op.type === 'delete') {
      oldHtml += `<span class="diff-word-del">${escaped}</span>`;
    } else if (op.type === 'insert') {
      newHtml += `<span class="diff-word-add">${escaped}</span>`;
    }
  }
  return { oldHtml, newHtml };
}

/**
 * Build aligned side-by-side rows and stats
 */
export function buildDiff(oldText, newText) {
  const oldLines = oldText.replace(/\r\n/g, '\n').split('\n');
  const newLines = newText.replace(/\r\n/g, '\n').split('\n');
  const ops = computeArrayDiff(oldLines, newLines);

  const rows = [];
  let oldLn = 1;
  let newLn = 1;
  let added = 0;
  let deleted = 0;

  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx].type === 'equal') {
      rows.push({
        type: 'equal',
        oldLn: oldLn++,
        newLn: newLn++,
        oldHtml: escapeHtml(ops[idx].value),
        newHtml: escapeHtml(ops[idx].value),
      });
      idx++;
      continue;
    }

    // Collect contiguous delete/insert block to pair them nicely
    const dels = [];
    const ins = [];
    while (idx < ops.length && ops[idx].type !== 'equal') {
      if (ops[idx].type === 'delete') dels.push(ops[idx].value);
      else ins.push(ops[idx].value);
      idx++;
    }

    added += ins.length;
    deleted += dels.length;

    const maxLen = Math.max(dels.length, ins.length);
    for (let k = 0; k < maxLen; k++) {
      const hasOld = k < dels.length;
      const hasNew = k < ins.length;
      if (hasOld && hasNew) {
        const { oldHtml, newHtml } = renderInlineDiff(dels[k], ins[k]);
        rows.push({
          type: 'change',
          oldLn: oldLn++,
          newLn: newLn++,
          oldHtml,
          newHtml,
        });
      } else if (hasOld) {
        rows.push({
          type: 'delete',
          oldLn: oldLn++,
          newLn: null,
          oldHtml: escapeHtml(dels[k]),
          newHtml: '',
        });
      } else {
        rows.push({
          type: 'insert',
          oldLn: null,
          newLn: newLn++,
          oldHtml: '',
          newHtml: escapeHtml(ins[k]),
        });
      }
    }
  }

  return { rows, added, deleted };
}
