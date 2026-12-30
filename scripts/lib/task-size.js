// タスクの切り方の目安。数が多すぎるときに、1つにまとめられそうなタスクの候補を出す（止めずに、警告で知らせる）。
const MAX_TASKS = 20; // 1機能のタスクの数の目安
const MAX_ACS = 10; // まとめたあとの、1タスクの AC と SPEC の数の目安（どちらもこの数まで）

// まとまりどうしの依存が循環しないか。groupOf は タスクの ID → まとまりの番号。
function acyclic(tasks, groupOf) {
  const deps = new Map();
  for (const t of tasks) {
    const g = groupOf.get(t.id);
    if (!deps.has(g)) deps.set(g, new Set());
    for (const d of t.deps) if (groupOf.has(d) && groupOf.get(d) !== g) deps.get(g).add(groupOf.get(d));
  }
  // 依存のなくなったものから消していき、全部消えれば循環はない。
  while (deps.size) {
    const free = [...deps.keys()].filter((g) => [...deps.get(g)].every((d) => !deps.has(d)));
    if (!free.length) return false;
    for (const g of free) deps.delete(g);
  }
  return true;
}

// まとめられそうなタスクの組を返す。前のタスクに直接続き、主なテストのファイルが同じで、まとめても大きすぎず、循環しないもの。
function mergeGroups(tasks) {
  const groupOf = new Map(tasks.map((t, i) => [t.id, i]));
  const members = new Map(tasks.map((t, i) => [i, [t]]));
  const total = (list, key) => new Set(list.flatMap((t) => t[key])).size;
  for (const t of tasks) {
    for (const dep of t.deps) {
      const from = groupOf.get(dep);
      const now = groupOf.get(t.id);
      if (from === undefined || from === now) continue;
      const merged = [...members.get(from), ...members.get(now)];
      const file = t.testFiles[0];
      if (!file || merged.some((x) => x.testFiles[0] !== file)) continue;
      if (total(merged, "acs") > MAX_ACS || total(merged, "specs") > MAX_ACS) continue;
      const next = new Map(groupOf);
      for (const x of merged) next.set(x.id, from);
      if (!acyclic(tasks, next)) continue;
      for (const x of merged) groupOf.set(x.id, from);
      members.set(from, merged);
      members.delete(now);
    }
  }
  return [...members.values()].filter((g) => g.length > 1).map((g) => g.map((t) => t.id));
}

// タスクが目安より多いときの警告。少なければ null。
function warning(tasks) {
  if (tasks.length <= MAX_TASKS) return null;
  const groups = mergeGroups(tasks);
  const after = tasks.length - groups.reduce((n, g) => n + g.length - 1, 0);
  const hint = groups.length ? `まとめられそうな組（まとめると${after}個）: ${groups.map((g) => g.join("＋")).join("、")}` : "同じテストのファイルで続くタスクはありません。このままでよい理由を「並べ方の理由」に書いてください";
  return `タスクが${tasks.length}個あります（目安は${MAX_TASKS}個まで。1個ごとに AI の呼び出しとテストの時間がかかります）。${hint}`;
}

module.exports = { warning, mergeGroups, MAX_TASKS, MAX_ACS };
