/**
 * Line-by-line unified diff helper for redacted EverOS TOML previews.
 */

export interface TomlDiffLine {
  type: 'context' | 'add' | 'remove';
  line: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

export interface TomlDiffSummary {
  hasChanges: boolean;
  addedCount: number;
  removedCount: number;
  lines: TomlDiffLine[];
}

export function computeTomlLineDiff(currentText: string, proposedText: string): TomlDiffSummary {
  const oldLines = currentText.replace(/\r\n/g, '\n').split('\n');
  const newLines = proposedText.replace(/\r\n/g, '\n').split('\n');
  if (oldLines.length > 0 && oldLines[oldLines.length - 1] === '') oldLines.pop();
  if (newLines.length > 0 && newLines[newLines.length - 1] === '') newLines.pop();

  const m = oldLines.length;
  const n = newLines.length;

  // LCS dynamic programming table (everos.toml is tiny: < 200 lines)
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const lines: TomlDiffLine[] = [];
  let i = 0;
  let j = 0;
  let addedCount = 0;
  let removedCount = 0;

  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      lines.push({ type: 'context', line: oldLines[i], oldLineNo: i + 1, newLineNo: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'remove', line: oldLines[i], oldLineNo: i + 1, newLineNo: null });
      removedCount++;
      i++;
    } else {
      lines.push({ type: 'add', line: newLines[j], oldLineNo: null, newLineNo: j + 1 });
      addedCount++;
      j++;
    }
  }
  while (i < m) {
    lines.push({ type: 'remove', line: oldLines[i], oldLineNo: i + 1, newLineNo: null });
    removedCount++;
    i++;
  }
  while (j < n) {
    lines.push({ type: 'add', line: newLines[j], oldLineNo: null, newLineNo: j + 1 });
    addedCount++;
    j++;
  }

  return {
    hasChanges: addedCount > 0 || removedCount > 0,
    addedCount,
    removedCount,
    lines,
  };
}
