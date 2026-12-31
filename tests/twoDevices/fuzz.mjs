// Random concurrent sessions of two devices, with dropped requests, lost responses, 423 and latency.
import { pair, digest } from './harness.mjs';
import { capture, move, complete, replace } from './operations.mjs';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
export async function fuzz({ rounds, seed, faults, ids }) {
  let state = seed;
  const random = (n) => { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; return (state >>> 8) % n; };
  const result = { rounds, clean: 0, conflicts: 0, spurious: 0, lost: [], duplicates: [], diverged: [], stuck: 0 };
  for (let round = 0; round < rounds; round++) {
    const line = (n) => `Item #${n}#${ids ? ` id:i${n}` : ''}\n`;
    const start = { 'inbox.txt': [1, 2, 3, 4].map(line).join(''), 'todo.txt': [5, 6, 7, 8, 9].map(line).join('') };
    const env = await pair(start);
    const tokens = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const touched = { A: new Set(), B: new Set() };
    let next = 10;
    const edits = [];
    for (const device of [env.a, env.b]) {
      for (let count = 1 + random(3); count > 0; count--) {
        const collection = device.read().snapshot.collection;
        const open = readRecords(collection).filter(({ file, record }) => file !== 'done.txt' && record.status === 'open');
        const kind = random(4);
        if (kind === 0) { const n = next++; tokens.add(n); await device.edit(capture(`Item #${n}#`)); touched[device.name].add(n); continue; }
        const inbox = open.filter(({ file }) => file === 'inbox.txt');
        const row = kind === 1 ? inbox[random(inbox.length || 1)] : open[random(open.length)];
        if (!row) continue;
        const n = Number(/#(\d+)#/u.exec(row.raw)[1]);
        touched[device.name].add(n);
        if (kind === 1) await device.edit(move(`#${n}#`));
        else if (kind === 2 && row.file === 'todo.txt') await device.edit(complete(`#${n}#`));
        else { await device.edit(replace(row.file, `#${n}#`, `#${n}# edited-${device.name}`)); edits.push([n, device.name]); }
      }
    }
    let budget = faults ? 2 : 0;
    env.server.hook = async (entry) => {
      await new Promise((resolve) => setTimeout(resolve, random(3)));
      if (budget && entry.method === 'PUT' && !random(4)) { budget--; return [423, 'drop-before', 'drop-after'][random(3)]; }
    };
    await Promise.all([env.a.trySync(), env.b.trySync()]);
    env.server.hook = undefined;
    for (let settle = 0; settle < 4; settle++) { await env.a.trySync(); await env.b.trySync(); }
    const server = Object.fromEntries([...env.server.files].map(([file, { text }]) => [file, text]));
    const statuses = [env.a.status(), env.b.status()];
    const conflicted = statuses.some(({ conflict }) => conflict);
    const everywhere = [...Object.values(server), ...[env.a, env.b].flatMap((device) => Object.values(device.read().snapshot.collection))].join('\n');
    const describe = () => ({ round, touched: [[...touched.A], [...touched.B]], statuses, server: { inbox: server['inbox.txt'], todo: server['todo.txt'], done: server['done.txt'] } });
    for (const n of tokens) if (!everywhere.includes(`#${n}#`)) result.lost.push({ n, ...describe() });
    for (const [n, name] of edits) if (!everywhere.split('\n').some((text) => text.includes(`#${n}#`) && text.includes(`edited-${name}`))) result.lost.push({ n, edit: name, ...describe() });
    if (conflicted) {
      result.conflicts++;
      if (![...touched.A].some((n) => touched.B.has(n))) { result.spurious++; result.example ??= describe(); }
    } else {
      if (statuses.some(({ pending }) => pending)) result.stuck++;
      else result.clean++;
      for (const n of tokens) {
        const copies = Object.values(server).join('\n').split(`#${n}#`).length - 1;
        if (copies > 1) result.duplicates.push({ n, ...describe() });
      }
      const views = [env.a, env.b].map((device) => digest(JSON.stringify(Object.entries(device.read().snapshot.collection).sort())));
      if (views[0] !== views[1] || views[0] !== digest(JSON.stringify(Object.entries(server).sort()))) result.diverged.push(describe());
    }
    await env.server.close();
  }
  return result;
}
