// Line diff (LCS) used to show agent proposals as reviewable diffs.

export function diffLines(before, after) {
  const lines = (t) => (t === '' ? [] : t.replace(/\n$/, '').split('\n'));
  const a = lines(before);
  const b = lines(after);
  // Trim common prefix/suffix first: keeps the LCS table small for typical edits.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const ops = [];
  for (let i = 0; i < pre; i++) ops.push({ type: 'eq', text: a[i] });
  if (am.length * bm.length > 4_000_000) {
    am.forEach((t) => ops.push({ type: 'del', text: t }));
    bm.forEach((t) => ops.push({ type: 'add', text: t }));
  } else {
    const n = am.length, m = bm.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i][j] = am[i] === bm[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) { ops.push({ type: 'eq', text: am[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ type: 'del', text: am[i++] }); }
      else { ops.push({ type: 'add', text: bm[j++] }); }
    }
    while (i < n) ops.push({ type: 'del', text: am[i++] });
    while (j < m) ops.push({ type: 'add', text: bm[j++] });
  }
  for (let i = a.length - suf; i < a.length; i++) ops.push({ type: 'eq', text: a[i] });
  return ops;
}

export function diffStats(ops) {
  let added = 0, removed = 0;
  for (const o of ops) {
    if (o.type === 'add') added++;
    else if (o.type === 'del') removed++;
  }
  return { added, removed };
}
