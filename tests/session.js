#!/usr/bin/env node
/* YiMoku — 断点续局测试（需要 devDependency：jsdom；未安装时跳过）
 * 覆盖：页面加载自动读档、落子/悔棋自动写档、畸形存档逐项拒绝、
 * 重开清空存档、非法状态不污染页面。 */
'use strict';
const fs = require('fs');
const path = require('path');
let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require('jsdom'));
} catch (e) {
  console.warn('SKIP: tests/session.js 需要 jsdom —— 先运行 `npm install` 再重试。');
  process.exit(0);
}

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
let pass = 0;
const failures = [];
const ok = (name, cond, extra) => {
  if (cond) { pass++; return; }
  failures.push(name + (extra ? ' — ' + extra : ''));
};
const KEY = 'yimoku:session';

function boot(session, prefs, setup) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(html, {
    url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) {
      w.localStorage.setItem('yimoku:seenHelp', '1');   // 跳过首次玩法弹窗
      if (session !== undefined) w.localStorage.setItem(KEY, JSON.stringify(session));
      for (const k in (prefs || {})) w.localStorage.setItem('yimoku:' + k, prefs[k]);
      if (setup) setup(w);
    }
  });
  return { w: dom.window, d: dom.window.document, errors, close: () => dom.window.close() };
}
const moveCount = d => parseInt((d.getElementById('mCount').textContent || '').trim(), 10);
const stones = d => [d.querySelectorAll('.cell.on1').length, d.querySelectorAll('.cell.on2').length];
const clickCell = (w, d, x, y) => {
  const el = d.querySelector(`.cell[data-x="${x}"][data-y="${y}"]`);
  el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
};

/* 1) 合法存档：自动恢复棋盘、棋谱、计时与设置 */
{
  const { w, d, errors, close } = boot({
    v: 1, mode: 'pvp', diff: 'hard', side: 1,
    moves: [[7, 7], [8, 8], [7, 8], [8, 7]], acc: 65000
  });
  ok('合法存档：无脚本异常', errors.length === 0, errors.join(' | '));
  ok('合法存档：恢复 4 手', moveCount(d) === 4, String(moveCount(d)));
  ok('合法存档：恢复 2 黑 2 白', stones(d)[0] === 2 && stones(d)[1] === 2, JSON.stringify(stones(d)));
  ok('合法存档：恢复计时 01:05', /01:05/.test(d.getElementById('timeVal').textContent),
     d.getElementById('timeVal').textContent);
  ok('合法存档：双人模式药丸选中', !!d.querySelector('[data-mode="pvp"].on'));
  ok('合法存档：困难难度药丸选中', !!d.querySelector('[data-diff="hard"].on'));
  ok('合法存档：最后一手有标记', d.querySelectorAll('.cell.last').length === 1);
  ok('合法存档：重读后仍持久化', JSON.parse(w.localStorage.getItem(KEY)).moves.length === 4);
  close();
}

/* 2) 落子/悔棋/重开的自动写档 */
{
  const { w, d, close } = boot();
  w.eval('setMode("pvp")');
  clickCell(w, d, 7, 7);
  clickCell(w, d, 8, 8);
  const saved = JSON.parse(w.localStorage.getItem(KEY));
  ok('落子后自动写档', saved && saved.v === 1 && saved.moves.length === 2, JSON.stringify(saved));
  w.eval('undo()');
  const afterUndo = JSON.parse(w.localStorage.getItem(KEY));
  /* 双人模式悔棋只撤 1 手（人机模式才撤一对），所以从 2 手变为 1 手。 */
  ok('悔棋后同步写档', afterUndo && afterUndo.moves.length === 1, JSON.stringify(afterUndo));
  clickCell(w, d, 7, 7);
  d.getElementById('restartBtn').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const raw = w.localStorage.getItem(KEY);
  ok('重开后清空存档', raw === 'null' || raw === null, String(raw));
  close();
}

/* 2b) 离开页面时补写计时：最后一手之后的思考用时不能丢 */
{
  const { w, close } = boot({
    v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7], [8, 8]], acc: 65000
  });
  w.eval('S.t0 -= 5000');                            // 模拟又过了 5 秒
  w.dispatchEvent(new w.Event('pagehide'));
  const saved = JSON.parse(w.localStorage.getItem(KEY));
  ok('pagehide 补写计时', saved && saved.acc >= 70000, JSON.stringify(saved));
  w.eval('S.t0 -= 2000');
  Object.defineProperty(w.document, 'visibilityState', { value: 'hidden', configurable: true });
  w.document.dispatchEvent(new w.Event('visibilitychange'));
  const hidden = JSON.parse(w.localStorage.getItem(KEY));
  ok('visibilitychange 连续补写计时', hidden && hidden.acc >= 72000, JSON.stringify(hidden));
  close();
}

/* 2b-2) 后台标签页只能补写自己的存档，不能覆盖另一标签页的新局面或删除操作。 */
{
  const { w, d, close } = boot();
  const other = JSON.stringify({ v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: 5000 });
  w.localStorage.setItem(KEY, other);                  // 模拟另一标签页开始对局
  w.dispatchEvent(new w.Event('pagehide'));
  ok('空白标签页离开：不清除其他对局', w.localStorage.getItem(KEY) === other);
  Object.defineProperty(d, 'visibilityState', { value: 'hidden', configurable: true });
  d.dispatchEvent(new w.Event('visibilitychange'));
  ok('空白标签页转入后台：不清除其他对局', w.localStorage.getItem(KEY) === other);
  close();
}
{
  const { w, d, close } = boot();
  w.eval('setMode("pvp")');
  for (const [x, y] of [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [2, 1], [3, 0], [3, 1], [4, 0]]) clickCell(w, d, x, y);
  const other = JSON.stringify({ v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: 5000 });
  w.localStorage.setItem(KEY, other);                  // 终局后另一标签页开始对局
  w.dispatchEvent(new w.Event('pagehide'));
  ok('终局标签页离开：不清除其他对局', w.localStorage.getItem(KEY) === other);
  close();
}
{
  const first = { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: 5000 };
  const { w, d, close } = boot(first);
  const newer = JSON.stringify({ ...first, moves: [[7, 7], [8, 8]], acc: 6000 });
  w.localStorage.setItem(KEY, newer);                  // 模拟另一标签页继续落子
  w.eval('S.t0 -= 5000');
  w.dispatchEvent(new w.Event('pagehide'));
  ok('旧标签页离开：不覆盖较新的棋谱', w.localStorage.getItem(KEY) === newer);
  Object.defineProperty(d, 'visibilityState', { value: 'hidden', configurable: true });
  d.dispatchEvent(new w.Event('visibilitychange'));
  ok('旧标签页转入后台：不覆盖较新的棋谱', w.localStorage.getItem(KEY) === newer);
  w.localStorage.removeItem(KEY);                       // 模拟另一标签页删除存档
  w.dispatchEvent(new w.Event('pagehide'));
  ok('旧标签页离开：不恢复已删除的存档', w.localStorage.getItem(KEY) === null);
  clickCell(w, d, 9, 9);                              // 用户主动继续此局，可以重新写档
  w.eval('S.t0 -= 5000');
  w.dispatchEvent(new w.Event('pagehide'));
  const resumed = JSON.parse(w.localStorage.getItem(KEY));
  ok('主动落子后：重新写档并补写计时', resumed && resumed.moves.length === 2 && resumed.acc >= 15000,
     JSON.stringify(resumed));
  close();
}

/* 读取失败时写入仍可能成功，启动不能把未读到的存档当成空盘。 */
{
  const session = { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[1, 1]], acc: 5000 };
  const { w, d, close } = boot(session, {}, w => {
    const get = w.Storage.prototype.getItem;
    w.Storage.prototype.getItem = function (key) {
      if (key === KEY) throw new Error('denied');
      return get.call(this, key);
    };
    w.readSession = () => get.call(w.localStorage, KEY);
  });
  ok('启动读取失败：保留原存档', w.readSession() === JSON.stringify(session));
  clickCell(w, d, 2, 2);
  ok('启动读取失败：主动落子后仍可写档', JSON.parse(w.readSession())?.moves[0].join() === '2,2');
  close();
}

/* 读档和重放之间，另一个标签页可能已换局或删除存档。 */
{
  const first = { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[1, 1]], acc: 5000 };
  const newer = JSON.stringify({ ...first, moves: [[2, 2]] });
  for (const initial of [first, { v: 0 }, undefined]) {
    for (const replacement of [newer, null]) {
      if (!initial && replacement === null) continue;
      const { w, d, close } = boot(initial, {}, w => {
        const get = w.Storage.prototype.getItem;
        w.Storage.prototype.getItem = function (key) {
          const value = get.call(this, key);
          if (key === KEY) {
            w.Storage.prototype.getItem = get;
            if (replacement === null) this.removeItem(KEY);
            else this.setItem(KEY, replacement);
          }
          return value;
        };
      });
      const label = `读档期间（v=${initial && initial.v}）${replacement ? '换局' : '删除'}`;
      ok(label + '：不回写旧状态', w.localStorage.getItem(KEY) === replacement);
      w.dispatchEvent(new w.Event('pagehide'));
      ok(label + '：不接管新存档的计时', w.localStorage.getItem(KEY) === replacement);
      clickCell(w, d, 3, 3);
      ok(label + '：主动落子后可写档', JSON.parse(w.localStorage.getItem(KEY))?.moves.at(-1).join() === '3,3');
      close();
    }
  }
}

/* 读档时别页已改设置并换局，旧棋局只在本页恢复。 */
for (const changed of [false, true]) {
  const session = { v: 1, mode: 'pvp', diff: 'hard', side: 2, moves: [[1,1]], acc: 5000 };
  const { w, close } = boot(session, {}, w => {
    const get = w.Storage.prototype.getItem;
    w.Storage.prototype.getItem = function (key) {
      const value = get.call(this, key);
      if (changed && key === KEY) {
        w.Storage.prototype.getItem = get;
        this.setItem('yimoku:mode', 'ai');
        this.setItem('yimoku:diff', 'expert');
        this.setItem('yimoku:side', '1');
        this.setItem(KEY, 'null');
      }
      return value;
    };
  });
  const prefs = ['mode', 'diff', 'side'].map(k => w.localStorage.getItem('yimoku:' + k)).join();
  ok('本页按原存档恢复设置', w.eval('S.mode === "pvp" && S.diff === "hard" && S.side === 2'));
  ok(changed ? '换局后不覆盖别页设置' : '存档未变时同步设置', prefs === (changed ? 'ai,expert,1' : 'pvp,hard,2'));
  close();
}

/* 读不到战绩不等于战绩已删除；无法核对快照时也不能写回。 */
for (const denied of [true, false]) {
  const records = JSON.stringify({ total: 3, pvp: { w: 3 } });
  const { w, d, close } = boot(undefined, { mode: 'pvp', records });
  const key = 'yimoku:records', get = w.Storage.prototype.getItem;
  if (denied) {
    w.localStorage.setItem(key, JSON.stringify({ total: 4, pvp: { w: 4 } }));
    w.Storage.prototype.getItem = function (k) {
      if (k === key) throw new Error('denied');
      return get.call(this, k);
    };
  } else w.localStorage.removeItem(key);
  const before = get.call(w.localStorage, key);
  [[0,0],[0,1],[1,0],[1,1],[2,0],[2,1],[3,0],[3,1],[4,0]].forEach(([x,y]) => clickCell(w, d, x, y));
  if (denied) {
    ok('战绩读取失败：按内存战绩结算', w.eval('S.records.pvp.w === 3 && S.records.pvp.b === 1'));
    ok('战绩读取失败：结算不覆盖别页战绩', get.call(w.localStorage, key) === before);
    w.eval('undo()');
    ok('战绩读取失败：悔棋只回滚本页', w.eval('S.records.total === 3') && get.call(w.localStorage, key) === before);
  } else ok('战绩已删除：从零开始结算', JSON.parse(w.localStorage.getItem(key)).total === 1);
  close();
}

/* 启动时已写入空档，之后存储被禁用：本局没有可供重放的棋谱。 */
{
  const { w, d, close } = boot();
  ok('启动时已写入空档', w.localStorage.getItem(KEY) === 'null');
  Object.defineProperty(w, 'localStorage', { configurable: true, value: {
    getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }
  } });
  for (let x = 0; x < 5; x++) {
    clickCell(w, d, x, x % 2 + 3);
    w.eval(`cancelAI(); doMove(${x}, 1, true)`);
  }
  ok('未存下任何一手时 AI 胜局仍计入内存', w.eval('S.over && S.records.ai.lose === 1 && S.records.total === 1'));
  w.eval('undo()');
  ok('悔棋回滚内存中的 AI 胜局', w.eval('!S.over && S.records.total === 0 && S.moves.length === 8'));
  close();
}

/* 两页恢复同一盘待 AI 应手的棋，先结算的一页已清档。 */
{
  const pending = { v: 1, mode: 'ai', side: 1, diff: 'easy', acc: 5000,
    moves: [[0,0],[0,1],[1,0],[1,1],[2,0],[2,1],[3,0],[3,1],[6,7]] };
  const first = boot(pending), second = boot(pending);
  const finish = w => w.eval('cancelAI(); doMove(4, 1, true)');
  finish(first.w);
  const key = 'yimoku:records', records = first.w.localStorage.getItem(key);
  ok('首个 AI 终局正常计分', JSON.parse(records)?.ai.lose === 1);
  const { w } = second;
  w.localStorage.setItem(KEY, first.w.localStorage.getItem(KEY));
  w.localStorage.setItem(key, records);
  finish(w);
  ok('重复 AI 终局仍显示结果', w.eval('S.over && S.winner === 2'));
  ok('重复 AI 终局不再计分', w.localStorage.getItem(key) === records && w.eval('S.records.total === 1'));
  w.eval('undo()');
  ok('旧页面悔棋不撤销别页结算', w.localStorage.getItem(key) === records);
  const third = boot(pending);
  const page = third.w;
  page.localStorage.setItem(KEY, first.w.localStorage.getItem(KEY));
  page.localStorage.setItem(key, records);
  const get = page.Storage.prototype.getItem;
  page.Storage.prototype.getItem = function (k) {
    if (k === KEY) throw new Error('denied');
    return get.call(this, k);
  };
  finish(page);
  ok('无法核实存档时仍展示 AI 终局', page.eval('S.over && S.winner === 2'));
  ok('无法核实存档时不重复计分或取得回滚快照',
     page.localStorage.getItem(key) === records && page.eval('S.lastRecordSnapshot === null'));
  first.close(); second.close(); third.close();

  const blocked = boot(pending), tab = blocked.w;
  const set = tab.Storage.prototype.setItem;
  tab.Storage.prototype.setItem = function (k, value) {
    if (k === KEY) throw new Error('denied');
    return set.call(this, k, value);
  };
  finish(tab);
  ok('清档失败：保留待应手棋局，不提前计分', tab.eval('S.over') &&
     tab.localStorage.getItem('yimoku:records') === null && tab.localStorage.getItem(KEY) !== null);
  const replay = boot(JSON.parse(tab.localStorage.getItem(KEY)));
  finish(replay.w);
  ok('重新加载后只结算一次', JSON.parse(replay.w.localStorage.getItem(key))?.ai.lose === 1);
  blocked.close(); replay.close();
}

/* 玩家落下制胜一手，清档失败但战绩仍可写时，重载可再次落下同一手。 */
for (const mode of ['ai', 'pvp']) {
  const pending = { v: 1, mode, side: 1, diff: 'easy', acc: 5000,
    moves: [[0,0],[0,1],[1,0],[1,1],[2,0],[2,1],[3,0],[3,1]] };
  const { w, d, close } = boot(pending);
  const set = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = function (k, value) {
    if (k === KEY) throw new Error('denied');
    return set.call(this, k, value);
  };
  clickCell(w, d, 4, 0);
  const records = w.localStorage.getItem('yimoku:records');
  ok(mode + ' 清档失败仍显示胜负，不提前结算', w.eval('S.over && S.winner === 1 && S.lastRecordSnapshot === null') && !records);
  const replay = boot(JSON.parse(w.localStorage.getItem(KEY)), records ? { records } : {});
  clickCell(replay.w, replay.d, 4, 0);
  ok(mode + ' 重新加载后只计一次玩家胜利', replay.w.eval('S.records.total === 1'));
  close(); replay.close();
}

/* 异步 storage 事件尚未送达时，结算和悔棋也不能覆盖别的标签页战绩。 */
{
  const { w, d, close } = boot();
  w.eval('setMode("pvp")');
  const seq = [[0,0],[0,1],[1,0],[1,1],[2,0],[2,1],[3,0],[3,1],[4,0]];
  seq.slice(0, -1).forEach(([x,y]) => clickCell(w, d, x, y));
  const other = { total: 1, ai: { win: 0, lose: 0, draw: 0 }, pvp: { b: 0, w: 1, draw: 0 }, best: null };
  w.localStorage.setItem('yimoku:records', JSON.stringify(other)); // 模拟另一页结算，事件还在队列里
  clickCell(w, d, ...seq[seq.length - 1]);
  const saved = JSON.parse(w.localStorage.getItem('yimoku:records'));
  ok('结算前读取最新战绩', saved.total === 2 && saved.pvp.b === 1 && saved.pvp.w === 1, JSON.stringify(saved));
  close();
}
{
  const { w, d, close } = boot();
  w.eval('setMode("pvp")');
  [[0,0],[0,1],[1,0],[1,1],[2,0],[2,1],[3,0],[3,1],[4,0]].forEach(([x,y]) => clickCell(w, d, x, y));
  const newer = { total: 2, ai: { win: 0, lose: 0, draw: 0 }, pvp: { b: 1, w: 1, draw: 0 }, best: null };
  const raw = JSON.stringify(newer);
  w.localStorage.setItem('yimoku:records', raw);
  w.eval('undo()');
  ok('旧终局悔棋不能覆盖尚未通知的其他战绩', w.localStorage.getItem('yimoku:records') === raw);
  ok('旧终局悔棋后界面采用最新战绩', d.getElementById('recTotal').textContent === '2 局');
  close();
}
{
  const { w, d, close } = boot();
  w.eval('setMode("pvp")');
  [[0,0],[0,1],[1,0],[1,1],[2,0],[2,1],[3,0],[3,1],[4,0]].forEach(([x,y]) => clickCell(w, d, x, y));
  w.dispatchEvent(new w.StorageEvent('storage', { key: 'yimoku:records' })); // 已过期的通知，不代表记录被改动
  w.eval('undo()');
  ok('过期通知不应取消仍有效的终局回滚', JSON.parse(w.localStorage.getItem('yimoku:records')).total === 0);
  close();
}
{
  const { w, d, close } = boot();
  w.eval('setMode("pvp")');
  const original = w.Storage.prototype.setItem;
  let interleaved = false;
  w.Storage.prototype.setItem = function(key, value) {
    original.call(this, key, value);
    if (key === 'yimoku:records' && !interleaved) {
      interleaved = true;
      const newer = JSON.parse(value);
      newer.total++; newer.pvp.w++;
      original.call(this, key, JSON.stringify(newer)); // 别页紧接着写入
    }
  };
  [[0,0],[0,1],[1,0],[1,1],[2,0],[2,1],[3,0],[3,1],[4,0]].forEach(([x,y]) => clickCell(w, d, x, y));
  const raw = w.localStorage.getItem('yimoku:records');
  w.eval('undo()');
  ok('写入后立即被别页更新：悔棋不覆盖新战绩', JSON.parse(raw).total === 2 && w.localStorage.getItem('yimoku:records') === raw);
  close();
}
{
  const { w, d, close } = boot();
  Object.defineProperty(w, 'localStorage', { configurable: true, value: {
    getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }
  } });
  w.eval('setMode("pvp")');
  const win = () => [[0,0],[0,1],[1,0],[1,1],[2,0],[2,1],[3,0],[3,1],[4,0]].forEach(([x,y]) => clickCell(w, d, x, y));
  win(); w.eval('restartGame()'); win();
  ok('存储被禁用时保留内存中的战绩', w.eval('S.records.total') === 2);
  close();
}
{
  const { w, d, close } = boot({ v: 1, mode: "pvp", diff: "easy", side: 1, moves: [[7, 7]], acc: 5000 });
  const origSet = w.Storage.prototype.setItem;
  let blockOnce = true;
  w.Storage.prototype.setItem = function(k, v) {
    if (k === KEY && blockOnce) { blockOnce = false; throw new Error("QuotaExceededError"); }
    return origSet.call(this, k, v);
  };
  clickCell(w, d, 8, 8);
  w.dispatchEvent(new w.Event("pagehide"));
  const saved = JSON.parse(w.localStorage.getItem(KEY));
  ok("偶发写档失败后 pagehide 仍能补写最新棋谱", saved && saved.moves.length === 2, JSON.stringify(saved));
  close();
}

/* 2c) 损坏的战绩 / 配色偏好不得渗入界面（NaN、负数、非法配色） */
{
  const { w, d, errors, close } = boot(undefined, {
    records: JSON.stringify({ total: -3, ai: { win: 'x', lose: 2.9, draw: null }, pvp: { b: 1e999, w: 1, draw: 0 },
      best: { moves: 12, ms: 'oops', diff: 'godlike' } }),
    accent: 'not-a-colour',
  });
  const text = ['rAI', 'rPVP', 'rBest', 'recTotal', 'recAI', 'recPVP', 'recBest']
    .map(id => d.getElementById(id).textContent).join('|');
  ok('损坏战绩：无脚本异常', errors.length === 0, errors.join(' | '));
  ok('损坏战绩：界面无 NaN/Infinity', !/NaN|Infinity|undefined/.test(text));
  ok('损坏战绩：负数/非数字归零', d.getElementById('recTotal').textContent === '0 局',
    d.getElementById('recTotal').textContent);
  ok('损坏战绩：小数向下取整', d.getElementById('recAI').textContent === '0 胜 2 负 0 和',
    d.getElementById('recAI').textContent);
  ok('损坏战绩：最快取胜时长回落为 00:00', /12 手 · 00:00（人机）/.test(d.getElementById('recBest').textContent),
    d.getElementById('recBest').textContent);
  ok('非法配色回落为紫罗兰', d.documentElement.dataset.accent === 'purple', d.documentElement.dataset.accent);
  ok('非法配色：色块选中状态正常', d.querySelectorAll('.swatch.on').length === 1);
  close();
}

/* 有限但超出安全整数范围的计数相加会溢出，且无法逐局累加。 */
{
  const { d, close } = boot(undefined, { records: JSON.stringify({
    total: 2 ** 53, ai: { win: '1e308', lose: 2 }, pvp: { b: 1e308, w: 1e308, draw: 3 },
    best: { moves: 9, ms: 1e308, diff: 'easy' },
  }) });
  const text = id => d.getElementById(id).textContent;
  ok('超大计数归零，保留正常字段', text('recTotal') === '0 局' && text('rPVP') === '3 局' &&
    text('rAI') === '0 胜 2 负 · 0%');
  ok('超大最佳用时按无效用时处理', text('rBest') === '9 手 · 00:00');
  close();
}

/* 2d) localStorage 是不可信输入：原型键和无法转换为数字的对象也不得破坏启动。 */
{
  const hostile = { toString: null, valueOf: null };
  const records = [
    ['总局数', { total: hostile }],
    ['AI 胜场', { ai: { win: hostile } }],
    ['双人胜场', { pvp: { b: hostile } }],
    ['最快取胜手数', { best: { moves: hostile } }],
    ['最快取胜时间', { best: { moves: 9, ms: hostile } }],
    ['最快取胜难度', { best: { moves: 9, ms: 100, diff: hostile } }],
  ];
  for (const [name, record] of records) {
    const { d, errors, close } = boot(undefined, { records: JSON.stringify(record) });
    ok(`畸形战绩「${name}」：棋盘可用`, d.querySelectorAll('.cell').length === 225);
    ok(`畸形战绩「${name}」：无脚本异常`, errors.length === 0, errors.join(' | '));
    close();
  }
  for (const diff of ['__proto__', 'constructor', 'toString']) {
    const { d, errors, close } = boot(undefined, {
      diff,
      records: JSON.stringify({ best: { moves: 9, ms: 100, diff } }),
    });
    ok(`原型难度「${diff}」：偏好回退为简单`,
      d.getElementById('titleSub').textContent === '人机对战 · 简单' &&
      !!d.querySelector('[data-diff="easy"].on'));
    ok(`原型难度「${diff}」：战绩回退为人机`, /（人机）/.test(d.getElementById('recBest').textContent));
    ok(`原型难度「${diff}」：无脚本异常`, errors.length === 0, errors.join(' | '));
    close();
  }
  const { d, close } = boot(undefined, {
    records: JSON.stringify({ ai: { win: [3], lose: true, draw: '2' } }),
  });
  ok('畸形战绩：只接受数字或数字字符串', d.getElementById('recAI').textContent === '0 胜 0 负 2 和');
  close();
}

/* 3) 畸形存档必须被拒绝，且页面仍停在空盘 */
const bad = [
  ['版本号不符', { v: 2, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: 0 }],
  ['空棋谱', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [], acc: 0 }],
  ['非法模式', { v: 1, mode: 'ai-ultra', diff: 'easy', side: 1, moves: [[7, 7]], acc: 0 }],
  ['非法难度', { v: 1, mode: 'pvp', diff: 'godlike', side: 1, moves: [[7, 7]], acc: 0 }],
  ['原型难度', { v: 1, mode: 'pvp', diff: '__proto__', side: 1, moves: [[7, 7]], acc: 0 }],
  ['数组难度', { v: 1, mode: 'pvp', diff: ['easy'], side: 1, moves: [[7, 7]], acc: 0 }],
  ['空计时', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: null }],
  ['空串计时', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: '' }],
  ['空白串计时', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: '   ' }],
  ['数组计时', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: [5] }],
  ['布尔计时', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: true }],
  ['非法执子', { v: 1, mode: 'pvp', diff: 'easy', side: 9, moves: [[7, 7]], acc: 0 }],
  ['坐标多余字段', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7, 1]], acc: 0 }],
  ['坐标为小数', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7.5, 7]], acc: 0 }],
  ['坐标越界', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[99, 7]], acc: 0 }],
  ['重复落点', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7], [7, 7]], acc: 0 }],
  ['负计时', { v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: -5 }],
  ["超大计时", { v: 1, mode: "pvp", diff: "easy", side: 1, moves: [[7, 7]], acc: "1e308" }],
  ['中途已分胜负', { v: 1, mode: 'pvp', diff: 'easy', side: 1,
    moves: [[3, 3], [10, 10], [4, 3], [11, 11], [5, 3], [12, 12], [6, 3], [13, 13], [7, 3]], acc: 0 }],
];
for (const [name, session] of bad) {
  const { d, errors, close } = boot(session);
  ok(`畸形存档「${name}」：空盘`, moveCount(d) === 0, String(moveCount(d)));
  ok(`畸形存档「${name}」：无脚本异常`, errors.length === 0, errors.join(' | '));
  close();
}

/* 2e) <head> 预初始化脚本：首帧前就拒绝非法配色，且白名单必须与应用层 ACCENTS 保持一致 */
{
  const head = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const app = html.match(/const ACCENTS = \[([^\]]*)\]/)[1].match(/'([a-z]+)'/g).map(x => x.slice(1, -1));
  const pre = head.match(/\[((?:'[a-z]+',?\s*)+)\]\.includes\(a\)/);
  ok('预初始化脚本：含配色白名单', !!pre);
  ok('预初始化脚本：白名单与应用层 ACCENTS 一致',
     !!pre && JSON.stringify(pre[1].match(/'([a-z]+)'/g).map(x => x.slice(1, -1))) === JSON.stringify(app),
     pre && pre[1]);
  const preInit = stored => {
    const dom = new JSDOM('<!DOCTYPE html><html><head><meta name="theme-color" content="#F5F3F8"></head><body></body></html>', {
      url: 'http://localhost/', runScripts: 'outside-only',
      beforeParse(w) { if (stored !== null) w.localStorage.setItem('yimoku:accent', stored); }
    });
    dom.window.eval(head);
    const v = dom.window.document.documentElement.dataset.accent;
    dom.window.close();
    return v;
  };
  for (const a of app) ok(`预初始化脚本：合法配色 ${a} 原样保留`, preInit(a) === a, preInit(a));
  for (const bad of ['not-a-colour', '', 'PURPLE', '__proto__', 'constructor'])
    ok(`预初始化脚本：非法配色「${bad}」回落为紫罗兰`, preInit(bad) === 'purple', preInit(bad));
  ok('预初始化脚本：无偏好时为紫罗兰', preInit(null) === 'purple', preInit(null));
  {
    const dom = new JSDOM('<!DOCTYPE html><html><head><meta name="theme-color" content="#F5F3F8"></head><body></body></html>', {
      url: 'http://localhost/', runScripts: 'outside-only',
      beforeParse(w) {
        Object.defineProperty(w, 'localStorage', { get() { throw new Error('SecurityError'); } });
        w.matchMedia = q => ({ matches: q.includes('dark') });
      }
    });
    dom.window.eval(head);
    const root = dom.window.document.documentElement;
    const meta = dom.window.document.querySelector('meta[name="theme-color"]');
    ok('预初始化脚本：localStorage 抛错时仍跟随系统深色', root.dataset.theme === 'dark', root.dataset.theme);
    ok('预初始化脚本：localStorage 抛错时深色同步 theme-color', meta.getAttribute('content') === '#100D16', meta.getAttribute('content'));
    ok('预初始化脚本：localStorage 抛错时配色回落紫罗兰', root.dataset.accent === 'purple', root.dataset.accent);
    dom.window.close();
  }
}

/* 2f) 撤销到空盘后，上一手标记状态必须同步清空（markLast(-1) 不得残留 prevLast） */
{
  const { w, d, errors, close } = boot({ v: 1, mode: 'pvp', diff: 'easy', side: 1, moves: [[7, 7]], acc: 0 });
  ok('撤销到空盘：恢复时有 1 手且有标记', moveCount(d) === 1 && d.querySelectorAll('.cell.last').length === 1);
  w.eval('undo()');
  ok('撤销到空盘：棋盘为空', moveCount(d) === 0 && stones(d)[0] === 0 && stones(d)[1] === 0);
  ok('撤销到空盘：无「上一手」标记', d.querySelectorAll('.cell.last').length === 0);
  ok('撤销到空盘：prevLast 复位为 -1', w.eval('S.prevLast') === -1, String(w.eval('S.prevLast')));
  clickCell(w, d, 3, 3);
  ok('撤销后再落子：标记落在新一手', d.querySelectorAll('.cell.last').length === 1 &&
     d.querySelector('.cell[data-x="3"][data-y="3"]').classList.contains('last'));
  ok('撤销到空盘：无脚本异常', errors.length === 0, errors.join(' | '));
  close();
}

/* 2g) 读档期间不得把 yimoku:session 临时覆写为 null，也不得为执白存档误排开局 AI */
{
  const writes = [];
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(html, {
    url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) {
      w.localStorage.setItem('yimoku:seenHelp', '1');
      w.localStorage.setItem(KEY, JSON.stringify({
        v: 1, mode: 'ai', diff: 'easy', side: 2, moves: [[7, 7]], acc: 3000
      }));
      const origSet = w.Storage.prototype.setItem;
      w.Storage.prototype.setItem = function (k, v) {
        if (k === KEY) writes.push(v);
        return origSet.call(this, k, v);
      };
    }
  });
  ok('执白读档：无脚本异常', errors.length === 0, errors.join(' | '));
  ok('执白读档：恢复 1 手且不把存档临时写成 null',
     moveCount(dom.window.document) === 1 && !writes.includes('null'),
     JSON.stringify(writes));
  ok('执白读档：重放前不误排开局 AI 任务', dom.window.eval('!S.aiThinking && S.aiTimer === null && S.aiReqId === 1'));
  dom.window.close();
}

if (failures.length) {
  console.error('session: FAIL');
  for (const f of failures) console.error('  x ' + f);
  process.exit(1);
}
console.log(`session: ${pass} passed, 0 failed`);
