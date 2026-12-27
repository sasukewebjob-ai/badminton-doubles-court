// KALIDIAコート割統合版：組み合わせの計算だけの部品（画面・通信・保存は持たない）。2026-12-24〜
//
// 1つのグループ（分けない日は全員、分ける日はコートごと）につき1つの「表」を作る。面の数は1〜4。
//   mode 'random' … ペアが毎節替わる。番号は人。matches は [[1,2],[3,4]]（1・2 対 3・4）
//   mode 'pairs'  … ペア固定の総当たり。番号はペア。matches は [1,2]（1番ペア 対 2番ペア）
//
// ランダムのルール（守る順）
//   1. 休みの回数の差は1回まで（途中のどの節でも）。休み指定はこれより優先
//   2. 1周する（全員と1回ずつ組む）まで、同じ人と2回目を組まない。2周目以降も同じ
//   3. 同じ相手と何度も当たらない
//   4. 同じコートに偏らない
//   以前の計算（index.html の assignCourts）は1節ずつ決めていたので、少人数の表では後ろの節で 2 が崩れていた。
//   ここでは全部の節を並べてから、入れ替えながら良くしていく（improve）。
//
// 使い方：createTable（作る）→ changeTable（来た・帰る・面の数。終わった節は変えない）。validTable は届いた表の形を確かめる。
// 休み順（generateRestSchedule）・ペア固定（buildSession）・ペアの組み直し（planDay）は、singles.html の計算をそのまま写した。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CourtEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const FACES = ['A', 'B', 'C', 'D'];
const ROUND_OPTIONS = [10, 15, 20, 25, 30];
const MAX_NO = 99;        // 番号の上限（途中から来た人・組み直したペアに新しい番号を付けるので、同時にいる数より大きい）
const MAX_PEOPLE = 26;    // ランダムの1つの表に同時に入れる人数
const MAX_PAIRS = 12;     // ペア固定の1つの表に同時に入れるペア数
const MAX_NAME = 20;

// ── 小さな道具 ──
let rnd = Math.random;
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// seed を渡すと同じ表になる。渡さなければ毎回変わる
function withSeed(seed, fn) {
  const before = rnd;
  rnd = seeded(seed === undefined ? Math.floor(rnd() * 4294967296) : seed);
  try { return fn(); } finally { rnd = before; }
}
const own = (table, k) => table && Object.prototype.hasOwnProperty.call(table, k) ? table[k] : undefined;
const key = (a,b) => a < b ? `${a}-${b}` : `${b}-${a}`;
const sequence = n => Array.from({length:n}, (_,i) => i+1);
const isInt = (n,min,max) => Number.isInteger(n) && n >= min && n <= max;
function shuffled(list) {
  const out = list.slice();
  for (let i=out.length-1;i>0;i--) { const j=Math.floor(rnd()*(i+1)); [out[i],out[j]]=[out[j],out[i]]; }
  return out;
}
const perCourt = mode => mode === 'random' ? 4 : 2;
const maxPlayers = mode => mode === 'random' ? MAX_PEOPLE : MAX_PAIRS;
const unit = mode => mode === 'random' ? '人' : 'ペア';
// その人数（ペア数）で回せる面の数
const courtsFor = (mode, count, faces) => Math.min(faces, Math.floor(count / perCourt(mode)));

function validPlayers(players, mode) {
  return Array.isArray(players) && players.length >= perCourt(mode) && players.length <= maxPlayers(mode) &&
    players.every((p,i) => isInt(p,1,MAX_NO) && (!i || p > players[i-1]));   // 小さい順（並びが違うと、lapEnds が別の顔ぶれとみなす）
}
const okName = s => typeof s === 'string' && s.trim().length > 0 && s.length <= MAX_NAME && s !== '__proto__';   // 名前を見出しにした表（男女・休み指定）で、特別な意味になる言葉は断る
function validNames(names, mode) {
  if (!names || typeof names !== 'object' || Array.isArray(names)) return false;
  return Object.entries(names).every(([k, v]) => /^[1-9]\d*$/.test(k) && isInt(Number(k),1,MAX_NO) &&
    (mode === 'pairs' ? Array.isArray(v) && v.length === 2 && v.every(okName) && v[0] !== v[1] : okName(v))) &&
    (mode !== 'pairs' || new Set(Object.values(names).map(twoOf)).size === Object.keys(names).length);   // 同じ2人のペアに番号は1つ（帰って戻ったときに番号が変わらないように）
}
const twoOf = pair => JSON.stringify(pair.slice().sort());
// ペア固定の人の情報（planDay に渡す）。late：遅れて来る人、wait：組む相手を待っている人、orig：元のペア、g：男女。
// here：いま表に入っている人、known：これまでに表に入った人。表に入っている人が待ち・遅れにも居る、同じ人が2か所に居る、は断る
function validInfo(info, here, known) {
  if (!info || typeof info !== 'object' || Array.isArray(info) || Object.keys(info).some(k => !['late','wait','orig','g'].includes(k))) return false;
  const people = MAX_PAIRS * 2, list = l => Array.isArray(l) && l.length <= people && l.every(okName);
  if (!list(info.late) || !list(info.wait) || !Array.isArray(info.orig) || info.orig.length > people) return false;
  const out = here.concat(info.late, info.wait);
  if (new Set(out).size !== out.length || here.length + info.wait.length > people) return false;   // 待っている人も、次に組み直すと表に入る
  if (info.orig.some(o => !Array.isArray(o) || o.length !== 2 || !o.every(okName))) return false;
  const orig = info.orig.flat();
  if (new Set(orig).size !== orig.length) return false;
  // 元のペアは、どちらかが遅れて来る人で、2人ともこの表の人だけ（知らない人を書いておくと、その名前の人が来たときに今のペアがほどけてしまう）
  if (info.orig.some(o => !o.some(nm => info.late.includes(nm)) || !o.every(nm => out.includes(nm)))) return false;
  if (!info.g || typeof info.g !== 'object' || Array.isArray(info.g)) return false;
  const all = new Set(known.concat(info.late, info.wait));
  return Object.entries(info.g).every(([name, x]) => all.has(name) && (x === 'M' || x === 'F'));
}
// この表に入ったことのある人・待っている人・遅れて来る人
const everyName = t => Object.values(t.names).flat().concat(t.info ? t.info.late.concat(t.info.wait) : []);
// 休み指定 { 節: [名前,…] }。番号は組み替えや出入りで変わるので、名前で持つ
function validForced(forced, totalRounds, known) {
  return !!forced && typeof forced === 'object' && !Array.isArray(forced) && Object.entries(forced).every(([rn, who]) =>
    /^[1-9]\d*$/.test(rn) && isInt(Number(rn), 1, totalRounds) && Array.isArray(who) && who.length <= MAX_PEOPLE && who.every(nm => known.includes(nm)) && new Set(who).size === who.length);
}
function checkConfig(c) {
  if (!c || !['random','pairs'].includes(c.mode)) throw Error('回し方（ランダム・ペア固定）が正しくありません。');
  if (!isInt(c.courts,1,4) || !validPlayers(c.players,c.mode) || c.players.length < c.courts*perCourt(c.mode)) {
    throw Error(`1面につき${perCourt(c.mode)}${unit(c.mode)}必要です（1つの表は${maxPlayers(c.mode)}${unit(c.mode)}まで）。`);
  }
  if (!ROUND_OPTIONS.includes(c.totalRounds) || !['asc','desc'].includes(c.restOrder)) throw Error('節数・休み順が正しくありません。');
  if (!c.forced || typeof c.forced !== 'object' || Array.isArray(c.forced)) throw Error('休み指定の形式が正しくありません。');
  for (const [rn, ids] of Object.entries(c.forced)) {
    if (!/^[1-9]\d*$/.test(rn) || !isInt(Number(rn),1,c.totalRounds) || !Array.isArray(ids) || ids.some(p => !isInt(p,1,MAX_NO)) || new Set(ids).size !== ids.length) throw Error('休み指定の節・番号を確認してください。');
  }
}
function checkForced(config, from=1) {
  const restSize=config.players.length-config.courts*perCourt(config.mode);
  for (let rn=from;rn<=config.totalRounds;rn++) {
    const forced=config.forced[rn] || [];
    if (forced.some(p => !config.players.includes(p))) throw Error(`第${rn}節の休み指定に参加していない番号があります。`);
    if (forced.length > restSize) throw Error(`第${rn}節の休み指定が休み枠（${restSize}${unit(config.mode)}）を超えています。`);
  }
}

// ══════ 休みの順番（singles.html・index.html と同じ計算。片方だけ直さない：test_engine.js が一致を確かめる） ══════
function makeStrideGroups(N, cycle, restCount) {
  const stride = cycle;
  const used = new Set();
  const groups = [];

  for (let offset = 0; offset < stride; offset++) {
    const candidates = [];
    for (let i = 0; offset + 1 + i * stride <= N; i++) {
      candidates.push(offset + 1 + i * stride);
    }
    for (let i = 0; i + restCount <= candidates.length; i += restCount) {
      const group = candidates.slice(i, i + restCount);
      groups.push(group);
      group.forEach(p => used.add(p));
    }
  }

  const leftovers = [];
  for (let p = 1; p <= N; p++) {
    if (!used.has(p)) leftovers.push(p);
  }
  for (let i = 0; i < leftovers.length; i += restCount) {
    groups.push(leftovers.slice(i, i + restCount));
  }

  groups.sort((a, b) => a[0] - b[0]);
  return groups;
}

function strideLinearOrder(N, cycle, restCount) {
  return makeStrideGroups(N, cycle, restCount).flat();
}

// players: 参加者番号の配列（欠番可）
// initialRestCounts: 引き継ぐ休み回数（途中変更時）。省略時は全員0
// prevResting: 直前節の休み（境目の連続休み回避に使用）。省略可
// reverse: trueなら最後の番号から休む（並び位置の基準を降順にするだけで公平性は同一）
// deferredNew: 途中追加者の番号。初回の休みを現在の周回の最後尾に回す（降順で末尾番号が
//   キュー先頭に割り込み、追加直後に休みになるのを防ぐ）。省略可
// forcedByIndex: 指定休み { 0始まりの節index: [番号,…] }。その節で必ず休ませる人。
//   公平性（差≤1）より指定を優先するので、指定された人だけ休みが増えることがある。
//   残りの枠は従来どおり「休み回数が最少の人から」公平に埋める。省略可
// roundOffset: この休み表より前に消化した節数（途中変更時）。出場順の周回を続きから数える。省略可
// initialRestStreaks: 消化済みの最終節まで続いた休みの長さ（番号→連続節数）。省略可
function generateRestSchedule(players, restCount, numRounds, initialRestCounts, prevResting, reverse, deferredNew, forcedByIndex, roundOffset, initialRestStreaks) {
  if (restCount === 0) return Array.from({length: numRounds}, () => []);

  const allPlayers = players.slice().sort((a, b) => reverse ? b - a : a - b);
  const M = allPlayers.length;
  // 欠番があってもストライドが機能するよう、番号順の並び位置(1..M)で組んで番号に戻す
  const playerAt = pos => allPlayers[pos - 1];
  const playerSet = new Set(allPlayers);

  const restCounts = {};
  const initialOf = {};
  const boundaryHits = {};
  const deferred = new Set(deferredNew || []);
  allPlayers.forEach(p => {
    restCounts[p] = (initialRestCounts && initialRestCounts[p]) || 0;
    initialOf[p] = restCounts[p];
    boundaryHits[p] = 0;
  });

  const restSchedule = [];
  let prevSet = new Set(prevResting || []);

  // 指定休みを先に確定する。在籍していない番号・重複・枠あふれは無視（入力側でも弾く）
  const forcedAt = rIdx => {
    const forcedHere = [];
    const forcedSet = new Set();
    for (const p of (forcedByIndex && forcedByIndex[rIdx]) || []) {
      if (playerSet.has(p) && !forcedSet.has(p) && forcedHere.length < restCount) {
        forcedSet.add(p);
        forcedHere.push(p);
      }
    }
    return { forcedHere, forcedSet };
  };
  // 指定休みの前後の節では、その人をなるべく休ませない（2節続けて休みになるのを避ける）
  const nearForcedAt = rIdx => new Set([
    ...((forcedByIndex && forcedByIndex[rIdx - 1]) || []),
    ...((forcedByIndex && forcedByIndex[rIdx + 1]) || []),
  ]);

  // 休みが参加人数の半分以上のときは「出場する順番」で回す（2026-09-23）。
  // 休む順のストライドは休み人数ぶんの組を作れず毎周同じ番号順に戻るため、
  // 出場する顔ぶれが固定されていた（例: 2コート24人で1〜8・9〜16・17〜24番がずっと同じ組）。
  // 休み回数が多い人から出場させるのは、少ない人から休ませるのと同じなので公平性は変わらない。
  // 1周目は番号順（最後の番号から休む＝小さい番号から出場）、2周目以降は周ごとに並びを入れ替える
  if (restCount * 2 >= M) {
    const playCount = M - restCount;
    const playRankCache = {};
    const playRank = cycle => {
      if (!playRankCache[cycle]) {
        // 並び位置（1=最初に休む）を逆にしたものが出場順。2周目以降は周ごとに決まった乱数列で並べ替える
        const pos = Array.from({length: M}, (_, i) => M - i);
        if (cycle > 1) {
          let seed = (cycle * 7919 + M * 131 + playCount) >>> 0;
          const rand = () => {
            seed = (seed + 0x6D2B79F5) >>> 0;
            let t = seed;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
          };
          for (let i = pos.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            [pos[i], pos[j]] = [pos[j], pos[i]];
          }
        }
        playRankCache[cycle] = new Map(pos.map((p, i) => [playerAt(p), i]));
      }
      return playRankCache[cycle];
    };
    // 休みが半分を超える構成では、周ごとの並べ替えで同じ人が何節も続けて休むことがあった
    // （例: 2コート26人30節で6節連続。避けられない長さは3節）。避けられない長さ+1節を
    // 超えそうな人を同じ休み回数の中で先に出場させる。下限ちょうどに抑えると出場する
    // 顔ぶれが固定に戻るので+1節までは許す。ちょうど半分の構成は対象外（交互に固定されるため）
    const streak = {};
    // 再生成でも消化済み節からの連続休みを引き継ぐ。直前の1節だけに戻すと、
    // 2コート20人で第5節後に作り直した際、上限3節を超えて4節連続で休んでいた。
    allPlayers.forEach(p => streak[p] = prevSet.has(p)
      ? Math.max(1, (initialRestStreaks && initialRestStreaks[p]) || 0) : 0);
    const streakCap = restCount * 2 > M ? Math.ceil(restCount / playCount) : Infinity;
    for (let rIdx = 0; rIdx < numRounds; rIdx++) {
      const { forcedSet } = forcedAt(rIdx);
      const cycle = 1 + Math.floor(((roundOffset || 0) + rIdx) * playCount / M);
      const rank = playRank(cycle);
      const nearForced = nearForcedAt(rIdx);
      // 途中追加者は初休みまで、指定休みの前後の人はその節で、なるべく出場させる
      const playFirst = p => (deferred.has(p) && restCounts[p] === initialOf[p] ? 2 : 0) + (nearForced.has(p) ? 1 : 0);
      const overCap = p => streak[p] > streakCap ? 1 : 0;
      const playing = new Set(allPlayers
        .filter(p => !forcedSet.has(p))
        .sort((a, b) => restCounts[b] - restCounts[a] || playFirst(b) - playFirst(a) || overCap(b) - overCap(a) || rank.get(a) - rank.get(b))
        .slice(0, playCount));
      const picks = allPlayers.filter(p => !playing.has(p));
      allPlayers.forEach(p => streak[p] = playing.has(p) ? 0 : streak[p] + 1);
      picks.forEach(p => restCounts[p]++);
      restSchedule.push(picks.sort((a, b) => a - b));
    }
    return restSchedule;
  }

  const linearOrderCache = {};
  const getLinearOrder = (cycle) => {
    if (!linearOrderCache[cycle]) {
      linearOrderCache[cycle] = strideLinearOrder(M, cycle, restCount).map(playerAt);
    }
    return linearOrderCache[cycle];
  };

  while (restSchedule.length < numRounds) {
    const rIdx = restSchedule.length;
    const { forcedHere, forcedSet } = forcedAt(rIdx);
    const need = restCount - forcedHere.length;

    let picks;
    let fillersFromB = [];

    if (need <= 0) {
      picks = forcedHere.slice();
    } else {
      // 残り枠は従来どおりの公平ロジック。指定済みの人は候補から外す
      // （外さないと curMin が指定者の回数に引きずられ、poolBが空になって枠が埋まらない）
      let curMin = Infinity;
      for (const p of allPlayers) {
        if (!forcedSet.has(p) && restCounts[p] < curMin) curMin = restCounts[p];
      }
      const poolA = allPlayers.filter(p => !forcedSet.has(p) && restCounts[p] === curMin);
      const poolB = allPlayers.filter(p => !forcedSet.has(p) && restCounts[p] === curMin + 1);

      const cycleA = curMin + 1;
      const linearA = getLinearOrder(cycleA);
      const rankA = new Map();
      linearA.forEach((p, i) => rankA.set(p, i));

      // 途中追加者の並び補正: 初休みは周回の最後尾（重み2）、
      // 初休み直後の節は連続休み回避で後ろへ（重み1・軟制約）
      const deferWeight = p => {
        if (!deferred.has(p)) return 0;
        if (restCounts[p] === initialOf[p]) return 2;
        if (prevSet.has(p)) return 1;
        return 0;
      };

      // 指定休みの前後の節では、その人をなるべく休ませない（2節続けて休みになるのを避ける）。
      // あくまで同じ休み回数グループ内の並び替えなので公平性は変わらず、
      // 指定が無いときは常に0＝従来とまったく同じ並びになる
      const nearForced = nearForcedAt(rIdx);
      const softWeight = p => deferWeight(p) + (nearForced.has(p) ? 1 : 0);

      const orderedA = poolA.slice().sort((a, b) => {
        const wa = softWeight(a);
        const wb = softWeight(b);
        if (wa !== wb) return wa - wb;
        const ra = rankA.has(a) ? rankA.get(a) : 0;
        const rb = rankA.has(b) ? rankA.get(b) : 0;
        return ra - rb;
      });

      let selected;
      if (orderedA.length >= need) {
        // ストライド順を守りつつ、直前の節に休んだ人は同じ回数の中で後ろへ回す（2026-09-23）。
        // 周の切り替わりで、新しい周の先頭に直前の休みの人が来て2節続けて休むのを防ぐ。
        // 1周目は全員が未休みなので影響せず、番号順のまま
        const fresh = orderedA.filter(p => !prevSet.has(p));
        selected = fresh.concat(orderedA.filter(p => prevSet.has(p))).slice(0, need);
      } else {
        const shortfall = need - orderedA.length;
        const cycleB = curMin + 2;
        const linearB = getLinearOrder(cycleB);
        const rankB = new Map();
        linearB.forEach((p, i) => rankB.set(p, i));

        const orderedB = poolB.slice().sort((a, b) => {
          if (boundaryHits[a] !== boundaryHits[b]) {
            return boundaryHits[a] - boundaryHits[b];
          }
          const ra = rankB.has(a) ? rankB.get(a) : 0;
          const rb = rankB.has(b) ? rankB.get(b) : 0;
          return ra - rb;
        });

        const nonPrevB = orderedB.filter(p => !prevSet.has(p));
        fillersFromB = (nonPrevB.length >= shortfall ? nonPrevB : orderedB).slice(0, shortfall);
        selected = orderedA.concat(fillersFromB);
      }
      // 指定休みが続くと、指定された人の回数だけが先に伸びて curMin と curMin+1 の
      // 2グループでは枠を埋めきれないことがある。埋まらないまま返すと出場者が
      // 4の倍数にならず、出場も休みもしない人が出る／コート割の生成が失敗する。
      // 残りは休み回数が少ない順に補充して、必ず枠ちょうどにする（2026-09-04修正）
      if (selected.length < need) {
        const chosen = new Set(selected);
        const spare = allPlayers
          .filter(p => !forcedSet.has(p) && !chosen.has(p))
          .sort((a, b) => restCounts[a] - restCounts[b]); // 同数はストライド側の並び順を維持
        selected = selected.concat(spare.slice(0, need - selected.length));
      }
      picks = forcedHere.concat(selected);
    }

    fillersFromB.forEach(p => boundaryHits[p]++);
    picks.forEach(p => restCounts[p]++);
    restSchedule.push(picks.slice().sort((a, b) => a - b));
    prevSet = new Set(picks);
  }

  return restSchedule;
}

// ══════ ペア固定（singles.html の固定ペア版と同じ計算） ══════
// At most eight active numbers: enumerate all 105 matchings and 24 court orders.
function bestMatches(active, opponents, courtHistory, previous, fixed, planned) {
  if (fixed) return Array.from({length:active.length/2}, (_,i) => active.slice(i*2,i*2+2));
  let best = Infinity, candidates = [];
  function match(rest, pairs, score) {
    if (!rest.length) {
      if (score < best) { best=score; candidates=[]; }
      if (score === best) candidates.push(pairs);
      return;
    }
    const a=rest[0];
    for (let i=1;i<rest.length;i++) {
      const b=rest[i], k=key(a,b), count=opponents[k] || 0;
      // Never repeat the previous round's opponents when another matching exists (rests may be fixed in advance).
      const cost=100*(count+1)**2 + (previous.has(k) ? 1000000 : 0);
      match(rest.slice(1,i).concat(rest.slice(i+1)), pairs.concat([[a,b]]), score+cost);
    }
  }
  if (planned) candidates=[planned];
  else match(active,[],0);
  let courtBest=Infinity, result;
  function order(rest, pairs, score) {
    if (!rest.length) { if (score < courtBest) { courtBest=score; result=pairs; } return; }
    for (let i=0;i<rest.length;i++) {
      const pair=rest[i], ci=pairs.length;
      const cost=pair.reduce((sum,p) => sum+((courtHistory[p]?.[ci] || 0)+1)**2,0);
      order(rest.slice(0,i).concat(rest.slice(i+1)),pairs.concat([pair]),score+cost);
    }
  }
  for (const pairs of shuffled(candidates)) order(shuffled(pairs),[],0);
  return result;
}
function roundRobin(players, offset) {
  const sorted=players.slice().sort((a,b)=>a-b);
  const ring=sorted.filter((_,i)=>i%2===0).concat(sorted.filter((_,i)=>i%2===1).reverse());
  for (let i=0;i<offset%(ring.length-1);i++) ring.splice(1,0,ring.pop());
  return Array.from({length:ring.length/2},(_,i)=>[ring[i],ring[ring.length-1-i]]);
}
// Choose rest and opponents together. Giving consecutive-rest avoidance priority
// over opponents locks half-capacity sessions into two permanent groups.
function chooseRest(players, courts, forced, restCounts, opponents, previousMatches, previousRest) {
  const slots=players.length-courts*2-forced.length;
  if (!slots) return forced.slice();
  const available=players.filter(p=>!forced.includes(p));
  const cutoff=available.map(p=>restCounts[p] || 0).sort((a,b)=>a-b)[slots-1];
  const mandatoryRest=available.filter(p=>(restCounts[p] || 0)<cutoff);
  const pool=shuffled(available.filter(p=>!mandatoryRest.includes(p)));
  const mustPlay=pool.reduce((mask,p,i)=>(restCounts[p] || 0)>cutoff ? mask | (1<<i) : mask,0);
  const cache=new Map();
  function solve(mask, remaining) {
    const id=mask*5+remaining;
    if (cache.has(id)) return cache.get(id);
    if (!mask) return {score:remaining ? Infinity : 0,active:[]};
    const i=31-Math.clz32(mask & -mask), bit=1<<i, tail=mask^bit;
    let best={score:Infinity,active:[]};
    function consider(score,active) {
      if (score<best.score || (score===best.score && rnd()<0.5)) best={score,active};
    }
    if (!(mustPlay & bit)) {
      const next=solve(tail,remaining);
      consider(next.score+(previousRest.has(pool[i]) ? 1 : 0),next.active);
    }
    if (remaining>0) for (let j=i+1;j<pool.length;j++) if(tail & (1<<j)) {
      const next=solve(tail^(1<<j),remaining-1), k=key(pool[i],pool[j]);
      const cost=1000000*((opponents[k] || 0)+1)**2+(previousMatches.has(k) ? 100 : 0);
      consider(next.score+cost,next.active.concat(pool[i],pool[j]));
    }
    cache.set(id,best); return best;
  }
  const result=solve((1<<pool.length)-1,courts);
  if (!Number.isFinite(result.score)) throw Error('参加番号の割り当てを作成できませんでした。');
  return players.filter(p=>!result.active.includes(p));
}
function cycleMatches(players, courts, offset, order) {
  const sorted=players.slice().sort((a,b)=>order==='desc' ? a-b : b-a), n=sorted.length;
  if (n%2===0 && n%(courts*2)===0) {
    const batches=n/(courts*2), cycle=Math.floor(offset/batches);
    const ring=sorted.filter((_,i)=>i%2===0).concat(sorted.filter((_,i)=>i%2===1).reverse());
    for (let i=0;i<cycle%(n-1);i++) ring.splice(1,0,ring.pop());
    const pairs=Array.from({length:n/2},(_,i)=>[ring[i],ring[n-1-i]]);
    return pairs.slice((offset%batches)*courts,(offset%batches+1)*courts);
  }
  if (n%2===1 && n%courts===0) {
    // Walecki Hamilton-cycle decomposition, with disjoint edges in fair order.
    const batches=n/courts, k=Math.floor(offset/batches)%((n-1)/2);
    const mod=n-1;
    function vertices(shift) {
      const out=[0,1+shift];
      for(let d=1;d<=(n-1)/2;d++) {
        out.push(1+(shift-d+mod)%mod);
        if(d<(n-1)/2) out.push(1+(shift+d)%mod);
      }
      return out;
    }
    const names={}; vertices(0).forEach((v,i)=>names[v]=sorted[i]);
    const ring=vertices(k).map(v=>names[v]);
    return Array.from({length:courts},(_,i)=>{
      const edge=((offset%batches)*courts+i)*2%n;
      return [ring[edge],ring[(edge+1)%n]];
    });
  }
  return null;
}
function scheduleQuality(s) {
  const counts={}, history={}; let repeated=0, last=new Set();
  for(const r of s.rounds) {
    const now=new Set();
    r.matches.forEach((pair,ci)=>{
      const k=key(...pair); counts[k]=(counts[k] || 0)+1; now.add(k);if(last.has(k)) repeated++;
      pair.forEach(p=>{const ck=p+'-'+ci;history[ck]=(history[ck] || 0)+1;});
    });last=now;
  }
  const values=Object.values(counts);
  return [Math.max(...values),values.reduce((sum,n)=>sum+n*n,0),repeated,Object.values(history).reduce((sum,n)=>sum+n*n,0)];
}
function buildSession(config, kept=[]) {
  checkConfig(config);
  let best=null, bestQuality=null;
  const total=config.totalRounds*config.courts, pairs=config.players.length*(config.players.length-1)/2;
  const q=Math.floor(total/pairs), extra=total%pairs, lowerSquares=(pairs-extra)*q*q+extra*(q+1)*(q+1);
  const trials=!kept.length && !Object.values(config.forced).some(ids=>ids.length) ? 32 : 8;
  for(let trial=0;trial<trials;trial++) {
    const candidate=buildCandidate(config,kept), quality=scheduleQuality(candidate);
    if(!best || quality.some((value,i)=>value<bestQuality[i] && quality.slice(0,i).every((v,j)=>v===bestQuality[j]))) {best=candidate;bestQuality=quality;}
    // This bound ignores imposed rests/changes; only use it for unchanged sessions.
    if(!kept.length && quality[0]===Math.ceil(total/pairs) && quality[1]===lowerSquares && quality[2]===(config.players.length===2 ? config.totalRounds-1 : 0)) break;
  }
  return best;
}
function buildCandidate(config, kept=[]) {
  checkConfig(config);
  if (kept.length >= config.totalRounds) throw Error('作り直す節がありません。');
  const restCounts={}, courtHistory={}, opponents={}, rounds=kept.slice();
  let previousRest=new Set(), previousMatches=new Set();
  let priorPlayers=[];
  function preparePlayers(players) {
    const continuing=players.filter(p=>priorPlayers.includes(p));
    const base=continuing.length ? Math.min(...continuing.map(p=>restCounts[p] || 0)) : 0;
    players.forEach(p=>{ if (!priorPlayers.includes(p)) restCounts[p]=base; });
    priorPlayers=players;
  }
  function record(round) {
    round.rest.forEach(p => restCounts[p]=(restCounts[p] || 0)+1);
    round.matches.forEach((pair,ci) => {
      const k=key(...pair); opponents[k]=(opponents[k] || 0)+1;
      pair.forEach(p => { if (!courtHistory[p]) courtHistory[p]=[0,0,0,0]; courtHistory[p][ci]++; });
    });
    previousRest=new Set(round.rest); previousMatches=new Set(round.matches.map(pair => key(...pair)));
  }
  // Replay every historical join/return to retain its rest credit on later edits.
  kept.forEach(round=>{ preparePlayers(round.players); record(round); });
  preparePlayers(config.players);
  // Continue the current round-robin segment when only regenerating its future.
  let segmentStart=kept.length;
  while (segmentStart>0) {
    const r=kept[segmentStart-1];
    if (r.courts!==config.courts || r.players.length!==config.players.length || !r.players.every(p=>config.players.includes(p))) break;
    segmentStart--;
  }
  const restSize=config.players.length-config.courts*2;
  checkForced(config,kept.length+1);
  // Rest order (2026-09-23): when fewer than half rest, use exactly the doubles version's order.
  // Otherwise that order locks opponents to nearby numbers, so only the first lap follows number order.
  const doublesOrder=restSize>0 && restSize*2<config.players.length;
  let doublesRest=null;
  if (doublesOrder) {
    const seen=new Set(kept.flatMap(r=>r.players)), forcedByIndex={};
    for (let rn=kept.length+1;rn<=config.totalRounds;rn++) if ((config.forced[rn] || []).length) forcedByIndex[rn-kept.length-1]=config.forced[rn];
    // Earlier late joiners that have not rested yet keep their first rest at the end of the lap; otherwise a
    // second change (or a plain regeneration) lets the highest number cut to the front right after joining.
    const lateUnrested=p=>kept.length>0 && !kept[0].players.includes(p) && !kept.some(r=>r.rest.includes(p));
    doublesRest=generateRestSchedule(config.players,restSize,config.totalRounds-kept.length,
      Object.fromEntries(config.players.map(p=>[p,restCounts[p] || 0])),[...previousRest],config.restOrder==='desc',
      kept.length ? config.players.filter(p=>!seen.has(p) || lateUnrested(p)) : null,forcedByIndex,kept.length);
  }
  const joinedAt={};
  kept.forEach((r,i)=>r.players.forEach(p=>{ if (joinedAt[p]===undefined) joinedAt[p]=i; }));
  config.players.forEach(p=>{ if (joinedAt[p]===undefined) joinedAt[p]=kept.length; });
  // Saved schedules from earlier versions may not follow this decomposition.
  const useCycle=!doublesOrder && segmentStart===0 && !Object.values(config.forced).some(ids=>ids.length) && kept.every(r=>{
    const expected=cycleMatches(config.players,config.courts,r.round-1,config.restOrder);
    return expected && expected.map(pair=>key(...pair)).sort().join(',')===r.matches.map(pair=>key(...pair)).sort().join(',');
  });
  // After a change into an all-play segment, start the round robin where its first round does not repeat
  // the last completed round. Kept rounds of the segment decide the start, so regenerations continue it.
  let rrShift=0;
  if (restSize===0 && segmentStart>0) {
    const inSegment=kept.slice(segmentStart), last=new Set(kept[segmentStart-1].matches.map(m=>key(...m)));
    const same=(a,b)=>a.map(m=>key(...m)).sort().join()===b.map(m=>key(...m)).sort().join();
    const fits=s=>inSegment.every((r,j)=>same(r.matches,roundRobin(config.players,j+s)));
    const shifts=sequence(Math.max(1,config.players.length-1)).map(s=>s-1);
    rrShift=shifts.find(s=>fits(s) && !roundRobin(config.players,s).some(m=>last.has(key(...m)))) ?? shifts.find(fits) ?? 0;
  }
  // First lap: numbers that have not rested yet rest in number order (late joiners after the original numbers).
  // A number with an imposed rest within this lap takes that rest as its turn.
  function firstLapRest(rn, forced) {
    const slots=restSize-forced.length;
    if (slots<=0) return forced.slice();
    const unrested=config.players.filter(p=>!forced.includes(p) && !(restCounts[p] || 0));
    const lapEnd=rn-1+Math.ceil(unrested.length/restSize);
    const pending=new Set(unrested.filter(p=>Object.entries(config.forced).some(([f,ids])=>Number(f)>rn && Number(f)<=lapEnd && ids.includes(p))));
    const queue=unrested.filter(p=>!pending.has(p)).sort((a,b)=>joinedAt[a]-joinedAt[b] || (config.restOrder==='desc' ? b-a : a-b));
    if (queue.length>=slots) return forced.concat(queue.slice(0,slots));
    const counts={...restCounts};
    pending.forEach(p=>counts[p]=1);
    return chooseRest(config.players,config.courts,forced.concat(queue),counts,opponents,previousMatches,previousRest);
  }
  for (let rn=kept.length+1;rn<=config.totalRounds;rn++) {
    const forced=config.forced[rn] || [];
    const cycle=useCycle ?
      cycleMatches(config.players,config.courts,rn-1,config.restOrder) : null;
    const rest=(doublesRest ? doublesRest[rn-kept.length-1].slice() :
      cycle ? config.players.filter(p=>!cycle.flat().includes(p)) :
      firstLapRest(rn,forced)).sort((a,b)=>a-b);
    const active=config.players.filter(p => !rest.includes(p)).sort((a,b)=>a-b);
    const planned=cycle || (restSize===0 && segmentStart>0 ? roundRobin(active,rn-segmentStart-1+rrShift) : null);
    const matches=bestMatches(active,opponents,courtHistory,previousMatches,rn===1 && config.restOrder==='desc',planned);
    const round={round:rn,players:config.players.slice(),courts:config.courts,rest,matches};
    rounds.push(round); record(round);
  }
  return {...config,version:1,completedThrough:kept.length,rounds};
}

// ══════ ランダム（ペアが毎節替わる） ══════
// 種目別コート：A=男子 B=女子 C・D=ミックス。足りない分は余っている性別で埋める（index.html の courtTemplates・pairTypesFor と同じ）
// 上位・下位で分ける日（2026-12-28。kinds:'level'）も同じ形で、男子を上位・女子を下位に読み替える：A=上位どうし B=下位どうし C=上位＋下位のペア D=残った人
function courtTemplates(mCount, fCount, courts) {
  const wants = [{m:4,f:0},{m:0,f:4},{m:2,f:2},{m:2,f:2}].slice(0, courts);
  let availM = mCount, availF = fCount;
  return wants.map(w => {
    let m = Math.min(w.m, availM), f = Math.min(w.f, availF);
    while (m + f < 4) { if (availM - m >= availF - f) m++; else f++; }
    availM -= m; availF -= f;
    return { m, f };
  });
}
const PAIR_TYPES = { 4: ['MM','MM'], 3: ['MM','MF'], 2: ['MF','MF'], 1: ['MF','FF'], 0: ['FF','FF'] };

// 良くする計算の重み。ペアの重複 ＞ 同じ相手 ＞ コートの偏り（種目別はミックスと自種目の偏りも見る）
// 重みと温度は 2026-12-24 に実測で決めた（変えるときは node test_engine.js --report で前後を比べる）。
// W_PAIR を大きくしすぎると（500）、並びを変えにくくなって、かえって重複が残る。いちばん良い表は、重複の少なさを最優先で選ぶ
const W_PAIR = 90, W_OPP = 2, W_COURT = 12, W_MIX = 40, HOT = 100, WARM = 40, COLD = 15, AIM = 0.3;

// 全部の節を並べた状態から、2人の入れ替え・面の入れ替え・休みの入れ替えを繰り返して良くする（焼きなまし法）。
//   n 人（0〜n-1）、R 節。act[r] は出る人を4人ずつ（0・1 対 2・3）、resting[r] は休む人
//   pair0・opp0・court0・mix0：終わった節までの回数。lockRound(r)：組み合わせを動かさない節、lockRest(r)：休みを動かさない節
function improve(o, iterations) {
  const { n, R, courts, act, resting, sex } = o;
  const opp = o.opp0.slice(), court = o.court0.slice(), mix = o.mix0.slice();
  const partner = new Int8Array(R * n).fill(-1), slotOf = new Int8Array(R * n).fill(-1);
  const pcost = new Float64Array(n), cnt = new Uint8Array(n);
  const men = q => sex ? sex[q[0]] + sex[q[1]] + sex[q[2]] + sex[q[3]] : 0;
  const place = (r, i) => {
    const a = act[r], p = a[i];
    slotOf[r * n + p] = i; partner[r * n + p] = a[i ^ 1];
  };
  // 1つの試合を足す（sign=1）・引く（sign=-1）ときの点の変わり方
  function game(r, c, sign) {
    const a = act[r], i = c * 4, q = [a[i], a[i + 1], a[i + 2], a[i + 3]];
    let d = 0;
    for (let x = 0; x < 2; x++) for (let y = 2; y < 4; y++) {
      const k = q[x] * n + q[y], v = opp[k], u = sign > 0 ? v + 1 : v;
      d += sign * W_OPP * u * u * u;                       // 1回目は1、2回目は8、3回目は27…と、回数が多いほど急に重くする
      opp[k] = opp[q[y] * n + q[x]] = v + sign;
    }
    const m = men(q), step = m > 0 && m < 4 ? 1 : -1;
    for (let x = 0; x < 4; x++) {
      const k = q[x] * courts + c, v = court[k];
      d += W_COURT * (sign > 0 ? 2 * v + 1 : 1 - 2 * v);
      court[k] = v + sign;
      if (sex) { const w = mix[q[x]], z = w + sign * step; d += W_MIX * (z * z - w * w); mix[q[x]] = z; }
    }
    return d;
  }
  // その人が、まだ組んでいない人（回数がいちばん少ない人）を残して同じ人と組んだ分の点。節の順に数える
  function pairCost(p) {
    let min = 255, left = 0, cost = 0;
    for (let q = 0; q < n; q++) {
      if (q === p) continue;
      const v = cnt[q] = o.pair0[p * n + q];
      if (v < min) { min = v; left = 1; } else if (v === min) left++;
    }
    for (let r = 0; r < R; r++) {
      const q = partner[r * n + p];
      if (q < 0) continue;
      const v = cnt[q]++;
      if (v > min) cost += v - min;
      else if (--left === 0) {
        min++;
        for (let x = 0; x < n; x++) if (x !== p && cnt[x] === min) left++;
      }
    }
    return cost * W_PAIR;
  }
  // 休みの条件：どの節まででも回数の差は元の表以下（ふつうは1）、続けて休む回数も元の表より増やさない
  const isRest = Array.from({ length: R }, (_, r) => { const a = new Uint8Array(n); resting[r].forEach(p => { a[p] = 1; }); return a; });
  // 休み指定のある人は回数が先に増えるので、指定の無い人どうし（o.free）の差も別に見る
  const everyone = sequence(n).map(i => i - 1), groups = o.free.length > 1 && o.free.length < n ? [everyone, o.free] : [everyone];
  const spreadAt = (sum, who) => { let lo = 1e9, hi = -1; for (let i = 0; i < who.length; i++) { const v = sum[who[i]]; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo; };
  const runs = p => { let streak = o.streak0[p], max = streak, twice = 0; for (let r = 0; r < R; r++) { if (isRest[r][p]) { if (streak) twice++; streak++; if (streak > max) max = streak; } else streak = 0; } return [max, twice]; };
  const sum = Float64Array.from(o.rest0), limit = [];
  for (let r = 0; r < R; r++) { for (let p = 0; p < n; p++) sum[p] += isRest[r][p]; limit.push(groups.map(who => Math.max(1, spreadAt(sum, who)))); }
  let maxRun = 1; for (let p = 0; p < n; p++) maxRun = Math.max(maxRun, runs(p)[0]);
  function restOk(from, to) {
    for (let p = 0; p < n; p++) sum[p] = o.rest0[p];
    for (let r = 0; r < to; r++) {
      const a = isRest[r];
      for (let p = 0; p < n; p++) sum[p] += a[p];
      if (r >= from) for (let g = 0; g < groups.length; g++) if (spreadAt(sum, groups[g]) > limit[r][g]) return false;
    }
    return true;
  }

  let cost = 0;
  for (let r = 0; r < R; r++) { for (let i = 0; i < courts * 4; i++) place(r, i); for (let c = 0; c < courts; c++) cost += game(r, c, 1); }
  for (let p = 0; p < n; p++) cost += pcost[p] = pairCost(p);
  let dup = 0; for (let p = 0; p < n; p++) dup += pcost[p];   // 1周前の重複の点（0なら重複なし）
  let best = cost, left = dup, bestAct = act.map(a => a.slice()), bestRest = resting.map(a => a.slice());
  const open = sequence(R).map(r => r - 1).filter(r => !o.lockRound(r)), openRest = open.filter(r => !o.lockRest(r) && resting[r].length);
  if (!open.length) return { act: bestAct, resting: bestRest, cost: best };
  const pick = k => Math.floor(rnd() * k);
  const touched = [0, 0, 0, 0], old = [0, 0, 0, 0];

  for (let it = 0; it < iterations; it++) {
    const T = o.hot * Math.pow(COLD / o.hot, it / iterations), kind = rnd();
    const r = open[pick(open.length)], a = act[r];
    let d = 0, dp = 0;
    if (courts > 1 && kind < 0.2) {
      // 面ごと入れ替える（種目別は、男女の人数が同じ面どうしだけ）
      const c1 = pick(courts), c2 = (c1 + 1 + pick(courts - 1)) % courts;
      if (sex && men(a.slice(c1 * 4, c1 * 4 + 4)) !== men(a.slice(c2 * 4, c2 * 4 + 4))) continue;
      const swap = () => { for (let i = 0; i < 4; i++) { const x = a[c1 * 4 + i]; a[c1 * 4 + i] = a[c2 * 4 + i]; a[c2 * 4 + i] = x; } };
      d = game(r, c1, -1) + game(r, c2, -1); swap(); d += game(r, c1, 1) + game(r, c2, 1);
      if (d <= 0 || rnd() < Math.exp(-d / T)) { cost += d; for (let i = 0; i < 4; i++) { place(r, c1 * 4 + i); place(r, c2 * 4 + i); } }
      else { game(r, c1, -1); game(r, c2, -1); swap(); game(r, c1, 1); game(r, c2, 1); }
    } else if (openRest.length > 1 && kind < 0.35) {
      // 休みを入れ替える：r で出て s で休む x と、r で休んで s で出る y を、逆にする
      const r1 = openRest[pick(openRest.length)], r2 = openRest[pick(openRest.length)];
      if (r1 === r2) continue;
      const ix = pick(courts * 4), x = act[r1][ix], y = resting[r1][pick(resting[r1].length)];
      const iy = slotOf[r2 * n + y];
      if (iy < 0 || !isRest[r2][x] || o.keepRest(x) || o.keepRest(y) || o.mustPlay(r1, x) || o.mustPlay(r2, y) || o.forcedAt(r1, y) || o.forcedAt(r2, x) || (sex && sex[x] !== sex[y])) continue;
      const before = runs(x)[1] + runs(y)[1];
      isRest[r1][x] = 1; isRest[r1][y] = 0; isRest[r2][x] = 0; isRest[r2][y] = 1;
      const rx = runs(x), ry = runs(y);
      if (rx[0] > maxRun || ry[0] > maxRun || rx[1] + ry[1] > before || !restOk(Math.min(r1, r2), Math.max(r1, r2))) {
        isRest[r1][x] = 0; isRest[r1][y] = 1; isRest[r2][x] = 1; isRest[r2][y] = 0; continue;
      }
      const c1 = ix >> 2, c2 = iy >> 2;
      const put = (p1, p2) => {
        act[r1][ix] = p1; act[r2][iy] = p2;
        place(r1, ix); place(r1, ix ^ 1); place(r2, iy); place(r2, iy ^ 1);
        partner[r1 * n + p2] = slotOf[r1 * n + p2] = -1; partner[r2 * n + p1] = slotOf[r2 * n + p1] = -1;
      };
      touched[0] = x; touched[1] = y; touched[2] = act[r1][ix ^ 1]; touched[3] = act[r2][iy ^ 1];
      d = game(r1, c1, -1) + game(r2, c2, -1); put(y, x); d += game(r1, c1, 1) + game(r2, c2, 1);
      for (let i = 0; i < 4; i++) old[i] = pcost[touched[i]];
      for (let i = 0; i < 4; i++) { const p = touched[i], v = pairCost(p); dp += v - pcost[p]; pcost[p] = v; }
      d += dp;
      if (d <= 0 || rnd() < Math.exp(-d / T)) {
        cost += d; dup += dp;
        resting[r1][resting[r1].indexOf(y)] = x; resting[r2][resting[r2].indexOf(x)] = y;
      } else {
        game(r1, c1, -1); game(r2, c2, -1); put(x, y); game(r1, c1, 1); game(r2, c2, 1);
        for (let i = 0; i < 4; i++) pcost[touched[i]] = old[i];
        isRest[r1][x] = 0; isRest[r1][y] = 1; isRest[r2][x] = 1; isRest[r2][y] = 0;
      }
    } else {
      // 2人を入れ替える（種目別は同性どうしだけ）。3割は、1周前に同じ人と組んでいる人をねらう
      let i = pick(courts * 4);
      if (dup && rnd() < AIM) for (let t = 0; t < 6; t++) { const p = pick(n); if (pcost[p] && slotOf[r * n + p] >= 0) { i = slotOf[r * n + p]; break; } }
      const j = pick(courts * 4);
      if (i >> 1 === j >> 1 || (sex && sex[a[i]] !== sex[a[j]])) continue;
      const c1 = i >> 2, c2 = j >> 2;
      const swap = () => { const x = a[i]; a[i] = a[j]; a[j] = x; place(r, i); place(r, i ^ 1); place(r, j); place(r, j ^ 1); };
      touched[0] = a[i]; touched[1] = a[j]; touched[2] = a[i ^ 1]; touched[3] = a[j ^ 1];
      d = game(r, c1, -1); if (c2 !== c1) d += game(r, c2, -1);
      swap();
      d += game(r, c1, 1); if (c2 !== c1) d += game(r, c2, 1);
      for (let k = 0; k < 4; k++) old[k] = pcost[touched[k]];
      for (let k = 0; k < 4; k++) { const p = touched[k], v = pairCost(p); dp += v - pcost[p]; pcost[p] = v; }
      d += dp;
      if (d <= 0 || rnd() < Math.exp(-d / T)) { cost += d; dup += dp; }
      else {
        game(r, c1, -1); if (c2 !== c1) game(r, c2, -1);
        swap();
        game(r, c1, 1); if (c2 !== c1) game(r, c2, 1);
        for (let k = 0; k < 4; k++) pcost[touched[k]] = old[k];
      }
    }
    // いちばん良い並びを覚える。重複の少なさが先、同じなら点の少なさ
    if (dup < left || (dup === left && cost < best - 1e-6)) { best = cost; left = dup; bestAct = act.map(x => x.slice()); bestRest = resting.map(x => x.slice()); }
  }
  return { act: bestAct, resting: bestRest, cost: best };
}
// まだ組んでいない人を残して同じ人と組んだペアの数（quality の early と同じ数え方。improve の中の dup は、組んだ2人それぞれの重さなので、少し違う）
function earlyPairs(act, n, pair0) {
  const pair = pair0.slice(); let early = 0;
  act.forEach(a => {
    const least = sequence(n).map(i => i - 1).map(p => { let v = 255; for (let q = 0; q < n; q++) if (q !== p && pair[p * n + q] < v) v = pair[p * n + q]; return v; });
    for (let i = 0; i < a.length; i += 2) { const v = pair[a[i] * n + a[i + 1]]; if (v > least[a[i]] || v > least[a[i + 1]]) early++; }
    for (let i = 0; i < a.length; i += 2) { pair[a[i] * n + a[i + 1]]++; pair[a[i + 1] * n + a[i]]++; }
  });
  return early;
}

// コートごとに分ける日の、その人の組。1＝男子（上位）、0＝女子（下位）、undefined＝分からない
const sideOf = (t, p) => ({ M: 1, F: 0, U: 1, L: 0 })[own(t.kinds === 'level' ? t.level : t.sex, p)];
// 種目別（上位・下位）で組むか。3面以上で、全員の男女（上位・下位）が分かっているときだけ（2面に減った間はふつうの組み方になり、3面に戻れば種目別に戻る）
const kindsOn = t => t.mode === 'random' && !!t.kinds && t.courts >= 3 && t.players.every(p => sideOf(t, p) !== undefined);

// 終わった節の休みの回数を数え直す。途中から来た人は「その時点でいちばん少ない人」と同じとみなす。
// 来た節では休ませないので、その節の休みでほかの人と2回差がつくときは、1回差までそろえる（level）
// wished：休み指定のある人。回数が先に増えるので、そろえる目安には使わない（使うと、来た人がずっと休まなくなる）
function restHistory(kept, players, wished) {
  const count = Object.create(null); let prior = [];
  const usual = list => { const u = list.filter(p => !wished.has(p)); return u.length ? u : list; };
  const enter = now => {
    const stay = usual(now.filter(p => prior.includes(p))), base = stay.length ? Math.min(...stay.map(p => count[p])) : 0;
    const came = prior.length ? now.filter(p => !prior.includes(p)) : [];
    now.forEach(p => { if (!prior.includes(p)) count[p] = Math.max(count[p] || 0, base); });
    prior = now;
    return came;
  };
  const level = (now, came, rest) => {
    const top = Math.max(...usual(now).map(p => count[p] + (rest.includes(p) ? 1 : 0)));
    came.forEach(p => { count[p] = Math.max(count[p], top - 1); });
  };
  kept.forEach(r => { level(r.players, enter(r.players), r.rest); r.rest.forEach(p => { count[p]++; }); });
  return { count, came: enter(players), level };
}

// config：{ mode:'random', players, courts, totalRounds, restOrder, forced, kinds?, sex?, level? }。kept：終わった節（そのまま残す）
function buildRandom(config, kept = [], effort = 1) {
  checkConfig(config);
  if (kept.length >= config.totalRounds) throw Error('作り直す節がありません。');
  checkForced(config, kept.length + 1);
  const players = config.players.slice().sort((a, b) => a - b), n = players.length, courts = config.courts;
  const at = new Map(players.map((p, i) => [p, i])), R = config.totalRounds - kept.length, restSize = n - courts * 4;
  const kinds = kindsOn(config);
  const sex = kinds ? players.map(p => sideOf(config, p)) : null;   // 上位・下位の日は 1＝上位・0＝下位

  // 終わった節の回数を数え直す
  const pair0 = new Uint8Array(n * n), opp0 = new Uint8Array(n * n), court0 = new Int16Array(n * courts), mix0 = new Int16Array(n);
  const wished = new Set(Object.values(config.forced).flat());
  const { count: restCount, came, level } = restHistory(kept, players, wished), joined = {}, rested = {};
  const bump = (m, a, b) => { const i = at.get(a), j = at.get(b); if (i !== undefined && j !== undefined) { m[i * n + j]++; m[j * n + i]++; } };
  kept.forEach((round, ri) => {
    round.players.forEach(p => { if (joined[p] === undefined) joined[p] = ri; });
    round.rest.forEach(p => { rested[p] = true; });
    round.matches.forEach(([s, t], c) => {
      bump(pair0, s[0], s[1]); bump(pair0, t[0], t[1]);
      s.forEach(a => t.forEach(b => bump(opp0, a, b)));
      const four = s.concat(t), m = kinds ? four.filter(p => sideOf(config, p) === 1).length : 0;
      four.forEach(p => { const i = at.get(p); if (i === undefined) return; if (c < courts) court0[i * courts + c]++; mix0[i] += m > 0 && m < 4 ? 1 : -1; });
    });
  });
  // 途中から来てまだ休んでいない人は、来てすぐ休みにならないよう、初めての休みを後ろに回す
  const late = kept.length ? players.filter(p => joined[p] === undefined || (joined[p] > 0 && !rested[p])) : [];
  const streaks = {};
  players.forEach(p => { let s = 0; for (let i = kept.length - 1; i >= 0 && kept[i].rest.includes(p); i--) s++; streaks[p] = s; });
  const forcedByIndex = {};
  for (let i = 0; i < R; i++) { const f = own(config.forced, kept.length + 1 + i); if (f && f.length) forcedByIndex[i] = f; }
  const desc = config.restOrder === 'desc', lastRest = kept.length ? kept[kept.length - 1].rest : [];
  // 休みの1周目が終わっていなければ、休みの順番は1周目（番号順）から数える。面が減って途中から休みが出るようになった表もここに入る
  const lapStart = players.some(p => !rested[p] && !late.includes(p)) ? 0 : kept.length;
  let rests;
  if (came.length && restSize) {
    // 来た人・戻った人は、最初の節では休まない（本人の休み指定と、来た人だけで面があふれるときを除く）。残りの人からその節の休みを決めて、続きを作る
    const wish = forcedByIndex[0] || [], stay = players.filter(p => !came.includes(p) || wish.includes(p));
    const pool = stay.concat(came.filter(p => !stay.includes(p)).slice(0, Math.max(0, restSize - stay.length)));
    const first = generateRestSchedule(pool, restSize, 1, restCount, lastRest, desc, late, forcedByIndex, lapStart, streaks)[0];
    level(players, came, first);
    const count = { ...restCount }, run = {}, later = {};
    first.forEach(p => { count[p]++; });
    players.forEach(p => { run[p] = first.includes(p) ? streaks[p] + 1 : 0; });
    Object.keys(forcedByIndex).forEach(i => { later[i - 1] = forcedByIndex[i]; });
    rests = [first].concat(R > 1 ? generateRestSchedule(players, restSize, R - 1, count, first, desc, late, later, lapStart + 1, run) : []);
  } else rests = generateRestSchedule(players, restSize, R, restCount, lastRest, desc, late, forcedByIndex, lapStart, streaks);

  // 「最後の番号から休む」の第1節は、番号順に並べるだけで始められる固定の並び（A: 1,2 対 3,4 / B: 5,6 対 7,8 …）
  const orderFirst = !kept.length && config.restOrder === 'desc' && !kinds;
  // 1周目の休み（全員が初めて休む節）は番号順のまま動かさない（「次は自分が休み」が番号で分かるように）
  const had = new Set(Object.keys(rested).map(Number)), firstLap = rests.map(list => { const all = list.every(p => !had.has(p)); list.forEach(p => had.add(p)); return all; });
  const lateSet = new Set(late.map(p => at.get(p))), cameSet = new Set(came.map(p => at.get(p)));
  function start() {
    const resting = rests.map(list => list.map(p => at.get(p)));
    const act = resting.map((list, r) => {
      const off = new Set(list), on = sequence(n).map(i => i - 1).filter(i => !off.has(i));
      if (r === 0 && orderFirst) return on;
      const mixed = shuffled(on);
      if (!sex) return mixed;
      const m = mixed.filter(i => sex[i]), f = mixed.filter(i => !sex[i]);
      return courtTemplates(m.length, f.length, courts).flatMap(t => PAIR_TYPES[t.m].flatMap(type => type === 'MM' ? [m.pop(), m.pop()] : type === 'FF' ? [f.pop(), f.pop()] : [m.pop(), f.pop()]));
    });
    return { act, resting };
  }
  const shared = { n, courts, sex, rest0: players.map(p => restCount[p]), streak0: players.map(p => streaks[p]), keepRest: i => lateSet.has(i), mustPlay: (r, i) => r === 0 && cameSet.has(i),
    free: sequence(n).map(i => i - 1).filter(i => !wished.has(players[i])) };
  // 1節ずつ、それまでの節を見て決めていく並べ方（以前の計算と同じ考え方）。8人2面のように、きれいに割り切れる構成に強い
  function stepByStep() {
    const s = start(), h = { pair0: pair0.slice(), opp0: opp0.slice(), court0: court0.slice(), mix0: mix0.slice() };
    for (let r = 0; r < R; r++) {
      const locked = r === 0 && orderFirst;
      s.act[r] = improve({ ...shared, ...h, R: 1, act: [s.act[r]], resting: [s.resting[r]], hot: HOT, lockRound: () => locked, lockRest: () => true, forcedAt: () => false }, Math.round(900 * courts * Math.min(1, effort * 5))).act[0];
      for (let c = 0; c < courts; c++) {
        const q = s.act[r].slice(c * 4, c * 4 + 4), m = sex ? q.filter(i => sex[i]).length : 0;
        const add = (t, a, b) => { t[a * n + b]++; t[b * n + a]++; };
        add(h.pair0, q[0], q[1]); add(h.pair0, q[2], q[3]);
        [q[0], q[1]].forEach(a => [q[2], q[3]].forEach(b => add(h.opp0, a, b)));
        q.forEach(i => { h.court0[i * courts + c]++; h.mix0[i] += m > 0 && m < 4 ? 1 : -1; });
      }
    }
    return s;
  }
  let best = null;
  // 1周前の重複が残ったときだけ探し直す（多くの表は1回で終わる）。小さい表は1回が軽いので、多めに探し直す
  const size = 20000 * R * Math.sqrt(courts), iterations = Math.round(effort * size), trials = Math.max(2, Math.min(12, Math.round(2.4e6 / size)));
  for (let t = 0; t < trials; t++) {
    // 奇数回目は順に決めた並びから少しずつ、偶数回目はばらばらの並びから大きく動かして探す
    const step = t % 2 === 0;
    const got = improve({
      ...shared, R, pair0, opp0, court0, mix0, ...(step ? stepByStep() : start()), hot: step ? WARM : HOT,
      lockRound: r => r === 0 && orderFirst, lockRest: r => firstLap[r],
      forcedAt: (r, i) => (forcedByIndex[r] || []).includes(players[i]),
    }, iterations);
    got.early = earlyPairs(got.act, n, pair0);
    if (!best || got.early < best.early || (got.early === best.early && got.cost < best.cost)) best = got;
    if (!best.early) break;
  }
  const rounds = best.act.map((a, r) => ({
    round: kept.length + r + 1, players: players.slice(), courts, rest: best.resting[r].map(i => players[i]).sort((x, y) => x - y),
    matches: Array.from({ length: courts }, (_, c) => [[0, 1], [2, 3]].map(side => side.map(i => players[a[c * 4 + i]]).sort((x, y) => x - y))),
  }));
  return kept.concat(rounds);
}
// ペア固定。休みの計算（buildSession）はペアの番号ごとに数えるので、組み替えると回数が0に戻ってしまう。
// 組み替え・組み直しのあった表は、終わった節を「今の番号なら何回休んだか」に置き換えて渡す（渡すだけで、終わった節そのものは変えない）
//   names：番号 → 2人の名前、fresh：直前の節に出ていなかった人（来た人・待っていた人）のいるペア。来てすぐ休みにならないよう、その節の休みをほかのペアから決めておく
function buildPairs(config, kept, names, fresh) {
  const restSize = config.players.length - config.courts * 2, rn = kept.length + 1, K = kept.length;
  const who = p => names[p], moved = config.players.some(p => who(p).some(nm => kept.some(r => r.players.some(q => q !== p && who(q).includes(nm)))));
  if (!K || !restSize || (!fresh.length && !moved)) return buildSession(config, kept).rounds;
  const wish = own(config.forced, rn) || [], wished = new Set(Object.values(config.forced).flat().flatMap(who));
  const each = kept.map(r => ({ players: r.players.flatMap(who), rest: r.rest.flatMap(who) }));
  const { count } = restHistory(each, config.players.flatMap(who), wished), turn = p => Math.ceil((count[who(p)[0]] + count[who(p)[1]]) / 2);   // 2人の回数が違うときは真ん中（多い方に合わせると、少ない人がずっと休まないままになる）
  const lastRest = config.players.filter(p => who(p).every(nm => each[K - 1].rest.includes(nm)));
  let past = kept;
  if (moved) {
    // 途中から来てまだ休んでいない人のペアは、置き換えに入れない（buildSession が、初めての休みを後ろに回す）
    const low = Math.min(...config.players.map(turn)), isLate = p => turn(p) === low && who(p).some(nm => !each[0].players.includes(nm) && !each.some(r => r.rest.includes(nm)));
    const stay = config.players.filter(p => !isLate(p));
    past = kept.map(r => ({ ...r, players: stay, rest: [] }));
    stay.forEach(p => {
      const last = lastRest.includes(p) ? 1 : 0;
      if (last) past[K - 1].rest.push(p);
      for (let i = last; i < turn(p); i++) past[K > 1 ? i % (K - 1) : 0].rest.push(p);
    });
  }
  const order = config.players.filter(p => !wish.includes(p)).sort((a, b) => fresh.includes(a) - fresh.includes(b) || turn(a) - turn(b) ||
    lastRest.includes(a) - lastRest.includes(b) || (config.restOrder === 'desc' ? b - a : a - b));
  const forced = fresh.length ? { ...config.forced, [rn]: wish.concat(order.slice(0, restSize - wish.length)) } : config.forced;
  return kept.concat(buildSession({ ...config, forced }, past).rounds.slice(K));
}

// ペアの組み替え（2026-12-24。planDay の組み替えは、全員と組み終わると同じペアを返し続けるため、ここで組み直す）。守る順：
//   1. 今のペアとは必ず変える　2. 組んだ回数の少ない人どうし（1周するまで同じ人と組まない）　3. 休みの回数が同じ人どうし（組み替えたあとも休みの差が1回に収まるように）　4. 男女の形
//   1人余るときは、休みの少ない人が待つ（今待っている人・今日待ったことのある人は、続けて待たせない）
function rematch(people, kept, table, gOf) {
  const n = people.length, at = new Map(people.map((nm, i) => [nm, i])), m = n + n % 2, met = new Uint8Array(m * m), now = new Uint8Array(m * m), form = new Array(n).fill(null);
  const { count } = restHistory(kept.map(r => ({ players: r.players.flatMap(p => table.names[p]), rest: r.rest.flatMap(p => table.names[p]) })), people, new Set(Object.values(table.forced).flat()));
  const mark = (t, [x, y]) => { const i = at.get(x), j = at.get(y); if (i !== undefined && j !== undefined) { t[i * m + j]++; t[j * m + i]++; } };
  kept.forEach((r, i) => r.players.forEach(p => { if (!i || !kept[i - 1].players.includes(p)) mark(met, table.names[p]); }));   // 続けて組んでいる間は1回と数える
  table.players.forEach(p => { const [x, y] = table.names[p]; mark(now, [x, y]); if (at.has(x)) form[at.get(x)] = gOf(y); if (at.has(y)) form[at.get(y)] = gOf(x); });
  const away = people.map(nm => (table.info.wait.includes(nm) ? 1000 : 0) + kept.filter(r => !r.players.some(p => table.names[p].includes(nm))).length);
  const cost = (i, j, t) => {
    if (j >= n || i >= n) { const x = Math.min(i, j); return 1e5 * away[x] + 100 * count[people[x]]; }
    const d = count[people[i]] - count[people[j]], v = t[i * m + j];
    return 1e8 * now[i * m + j] + 1e4 * v * v + 100 * d * d + (form[i] && form[i] !== gOf(people[j]) ? 1 : 0) + (form[j] && form[j] !== gOf(people[i]) ? 1 : 0);
  };
  const total = (g, t) => { let c = 0; for (let k = 0; k < m; k += 2) c += cost(g[k], g[k + 1], t); return c; };
  const all = sequence(m).map(i => i - 1), every = [];
  if (m <= 8) (function walk(rest, got) { if (!rest.length) { every.push(got); return; } for (let k = 1; k < rest.length; k++) walk(rest.slice(1, k).concat(rest.slice(k + 1)), got.concat(rest[0], rest[k])); })(all, []);
  // 8人までは全部の組み方（105通りまで）、それより多ければ、2組ずつ組み替えて良くするのを何度か
  const tries = every.length ? shuffled(every) : sequence(40).map(() => {
    const g = shuffled(all);
    for (let better = true; better;) {
      better = false;
      for (let a = 0; a < m; a += 2) for (let b = a + 2; b < m; b += 2) for (const y of [b, b + 1]) {
        const x = a + 1, before = cost(g[a], g[a + 1], met) + cost(g[b], g[b + 1], met); [g[x], g[y]] = [g[y], g[x]];
        if (cost(g[a], g[a + 1], met) + cost(g[b], g[b + 1], met) < before - 1e-9) better = true; else [g[x], g[y]] = [g[y], g[x]];
      }
    }
    return g;
  });
  const score = tries.map(g => total(g, met)), least = Math.min(...score);
  let best = null, bestNext = Infinity;
  for (const g of tries.filter((_, i) => score[i] === least)) {
    // 同点なら、次に組み替えるときに、まだ組んでいない相手が残りやすい組み方（6人だと、選び方しだいで1周できなくなる）
    let next = 0;
    if (every.length) { const t = met.slice(); for (let k = 0; k < m; k += 2) { t[g[k] * m + g[k + 1]]++; t[g[k + 1] * m + g[k]]++; } next = Math.min(...every.map(h => { let c = 0; for (let k = 0; k < m; k += 2) if (h[k] < n && h[k + 1] < n) { const v = t[h[k] * m + h[k + 1]]; c += v * v; } return c; })); }
    if (next < bestNext) { best = g; bestNext = next; }
  }
  const made = [], wait = [];
  for (let k = 0; k < m; k += 2) { const two = [best[k], best[k + 1]].filter(i => i < n).sort((x, y) => x - y).map(i => people[i]); if (two.length === 2) made.push({ names: two }); else wait.push(two[0]); }
  return { made, wait };
}

// ══════ 表を作る・直す ══════
const peopleIn = (table, p) => [].concat(own(table.names, p) || []);
// 名前 → 番号（ペア固定は、その人のいるペアの番号）。今いる番号だけ
const numberOf = (table, name) => table.players.find(p => peopleIn(table, p).includes(name));
const activeNames = table => table.players.flatMap(p => peopleIn(table, p));

// その節に、休み指定で休んでいる番号（* 印を付ける番号）
function forcedRest(table, rn) {
  const who = own(table.forced, rn) || [];
  return table.rounds[rn - 1].rest.filter(p => peopleIn(table, p).some(nm => who.includes(nm)));
}
// 休みにできなかった休み指定 [{round, names}]。人が減って休みの枠が足りなくなったとき。枠が戻れば、次の組み直しで休みに戻る
function unmetRest(table) {
  return Object.entries(table.forced).map(([rn, who]) => {
    const r = table.rounds[rn - 1];
    return { round: Number(rn), names: who.filter(nm => r.players.some(p => peopleIn(table, p).includes(nm) && !r.rest.includes(p))) };
  }).filter(x => x.names.length);
}

// 表の設定（base）から、kept の続きを組む。返す前に、必ず validTable を通す
function finish(input, kept, effort = 1, fresh = false) {
  if (!Number.isFinite(effort) || effort < 0 || effort > 4) throw Error('計算の量が正しくありません。');
  // 一度も出ないまま帰った人（遅れて来る予定だった人など）の休み指定は外す
  const known = everyName(input), base = { ...input, forced: Object.fromEntries(Object.entries(input.forced).map(([rn, who]) => [rn, who.filter(nm => known.includes(nm))]).filter(([, who]) => who.length)) };
  const per = perCourt(base.mode), size = base.players.length - base.courts * per, forced = {};
  for (const [rn, who] of Object.entries(base.forced)) {
    const ids = [...new Set(who.map(nm => numberOf(base, nm)).filter(p => p !== undefined))];
    if (ids.length) forced[rn] = fresh || Number(rn) <= kept.length ? ids : ids.slice(0, size);   // 最初に作るとき（fresh）は、枠に入りきらなければ断る（checkForced）。来た・帰るで入りきらなくなった分は unmetRest で知らせる
  }
  const config = { mode: base.mode, players: base.players, courts: base.courts, totalRounds: base.totalRounds, restOrder: base.restOrder, forced, sex: base.sex, kinds: base.kinds, level: base.level };
  const seen = kept.length ? new Set(kept[kept.length - 1].players.flatMap(p => peopleIn(base, p))) : null;
  const rounds = base.mode === 'random' ? buildRandom(config, kept, effort) :
    buildPairs(config, kept, base.names, seen ? base.players.filter(p => peopleIn(base, p).some(nm => !seen.has(nm))) : []);
  const table = { ...base, completedThrough: kept.length, rounds };
  if (!validTable(table)) throw Error('表を作れませんでした。');
  return table;
}

// o：{ faces:['C','D'], courts?, mode, members:[名前] または pairs:[[名前,名前]], sex:{名前:'M'|'F'}, totalRounds, restOrder?, forced?:{節:[名前]}, kinds?, level?, info?, seed? }
// courts：faces のうち、はじめに使う面の数（あとから changeTable で faces の数まで増やせる）。省略すると全部
// kinds（ランダムだけ）：true＝男子・女子・ミックスに分ける、'level'＝上位・下位に分ける（level:{名前:'U'＝上位|'L'＝下位} も渡す）
// ランダムの番号はくじ引き（じゃんけんの代わり）、ペア固定の番号は渡された順
// info（ペア固定だけ）：{ late:[遅れて来る人], wait:[相方を待っている人], orig:[[名前,名前]＝相方が遅れて来る元のペア] }
function createTable(o) {
  return withSeed(o.seed, () => {
    if (!Array.isArray(o.faces) || !o.faces.length || o.faces.some(f => !FACES.includes(f)) || new Set(o.faces).size !== o.faces.length) throw Error('コートの面が正しくありません。');
    const usable = o.courts === undefined ? o.faces.length : o.courts;
    if (!isInt(usable, 1, o.faces.length)) throw Error('面の数が正しくありません。');
    const units = o.mode === 'random' ? shuffled(o.members || []) : (o.pairs || []).map(p => p.slice());
    const people = units.flat();
    if (new Set(people).size !== people.length) throw Error('同じ人が2回入っています。');
    if (o.mode === 'random' && (o.restOrder || 'desc') === 'desc') placeWishes(units, o.forced || {}, units.length - courtsFor(o.mode, units.length, usable) * 4);
    const names = {}; units.forEach((u, i) => { names[i + 1] = u; });
    if (units.length > maxPlayers(o.mode)) throw Error(`1つの表は${maxPlayers(o.mode)}${unit(o.mode)}までです（今 ${units.length}${unit(o.mode)}）。`);
    if (units.length < perCourt(o.mode)) throw Error(`${perCourt(o.mode)}${unit(o.mode)}から作れます（今 ${units.length}${unit(o.mode)}）。`);
    if (!validNames(names, o.mode)) throw Error('名前が正しくありません。');
    const base = {
      v: 1, mode: o.mode, faces: o.faces.slice(), usable, names, players: sequence(units.length), courts: courtsFor(o.mode, units.length, usable),
      totalRounds: o.totalRounds, restOrder: o.restOrder || 'desc', forced: {},
    };
    const sexOf = nm => ['M', 'F'].includes(own(o.sex, nm)) ? o.sex[nm] : null;
    if (o.mode === 'random') {
      base.sex = {}; units.forEach((nm, i) => { if (sexOf(nm)) base.sex[i + 1] = sexOf(nm); });
      if (o.kinds && o.kinds !== true && o.kinds !== 'level') throw Error('コートごとの分け方が正しくありません。');
      if (o.kinds) base.kinds = o.kinds;
      if (o.kinds === 'level') {
        base.level = {}; units.forEach((nm, i) => { base.level[i + 1] = own(o.level, nm); });
        if (!validLevel(base.level, base.names)) throw Error('上位・下位で分けるには、全員をどちらかに入れます。');
      }
      if (o.kinds && base.courts >= 3 && !kindsOn(base)) throw Error('種目別コートにするには、全員の男女が必要です。');
    } else {
      const { late = [], wait = [], orig = [] } = o.info || {};
      base.info = { late: late.slice(), wait: wait.slice(), orig: orig.map(x => x.slice()), g: {} };
      people.concat(late, wait, orig.flat()).forEach(nm => { if (sexOf(nm)) base.info.g[nm] = sexOf(nm); });
      if (!validInfo(base.info, people, people)) throw Error('遅れて来る人・待っている人の情報が正しくありません。');
    }
    const around = people.concat(base.info ? base.info.late.concat(base.info.wait) : []);
    for (const [rn, who] of Object.entries(o.forced || {})) {
      const stranger = who.find(nm => !around.includes(nm));
      if (stranger !== undefined) throw Error(`第${rn}節の休み指定の「${stranger}」は、この表にいません。`);
      if (who.length) base.forced[rn] = [...new Set(who)];
    }
    if (!validForced(base.forced, base.totalRounds, around)) throw Error('休み指定の節・名前を確認してください。');
    return finish(base, [], o.effort, true);
  });
}

// 第1節は「最後の番号から休む」。くじ引きの番号のうち、第1節に休み指定のある人は休みになる番号（後ろ）へ、第2節に指定のある人は出る番号（前）へ入れ替える。
// こうしておくと、休み指定があっても第1節は番号順のままで、2節続けて休みにもならない
function placeWishes(units, forced, size) {
  const n = units.length, first = own(forced, 1) || [], second = (own(forced, 2) || []).filter(nm => !first.includes(nm));
  if (!Array.isArray(first) || size < 1 || first.length > size) return;
  const move = (ok, from, to) => { for (let i = from; i < to; i++) if (!ok(units[i])) { const j = units.findIndex((nm, k) => (k < from || k >= to) && ok(nm)); if (j < 0) return; [units[i], units[j]] = [units[j], units[i]]; } };
  move(nm => first.includes(nm), n - first.length, n);
  for (let i = n - size; i < n - first.length; i++) if (second.includes(units[i])) { const j = units.findIndex((nm, k) => k < n - size && !second.includes(nm)); if (j < 0) return; [units[i], units[j]] = [units[j], units[i]]; }
}

// 来た・帰る・面の数の変更。through 節までは変えず、その次の節から組み直す（前に組み直したときに終わっていた節より前へは戻せない）。
// { through, leave:[名前], arrive:[{name, sex, level?}], courts?, repair?, seed? }
//   courts：これから使える面の数。次の変更でも覚えている（人数が足りなければ、その中で回せる面の数にする）
//   ランダム：前にいた人が戻ったら同じ番号
//   ペア固定：待っている人・元の相方・男女は table.info が覚えている。同じ2人のペアに戻ったら同じ番号。repair はペアの組み替え
function changeTable(table, o) {
  return withSeed(o.seed, () => {
    if (!validTable(table)) throw Error('表の形が正しくありません。');
    if (!isInt(o.through, 0, table.totalRounds - 1)) throw Error('終わった節が正しくありません。');
    if (o.through < table.completedThrough) throw Error(`第${table.completedThrough}節までは終わっています。それより前からは組み直せません。`);
    if (o.courts !== undefined && !isInt(o.courts, 1, table.faces.length)) throw Error('面の数が正しくありません。');
    const leave = o.leave || [], arrive = o.arrive || [], coming = arrive.map(a => a.name);
    if (!coming.every(okName) || arrive.some(a => a.sex !== undefined && !['M', 'F'].includes(a.sex))) throw Error('来た人の名前・男女が正しくありません。');
    if (table.kinds === 'level' && arrive.some(a => a.level !== 'U' && a.level !== 'L')) throw Error('来た人を、上位・下位のどちらかに入れてください。');
    if (new Set(leave.concat(coming)).size !== leave.length + coming.length) throw Error('同じ人が2回入っています。');
    const wait = table.info ? table.info.wait : [], late = table.info ? table.info.late : [], here = activeNames(table).concat(wait);
    leave.forEach(nm => { if (!here.concat(late).includes(nm)) throw Error(`${nm}は、この表にいません。`); });
    coming.forEach(nm => { if (here.includes(nm)) throw Error(`${nm}は、もう入っています。`); });
    const next = table.mode === 'random' ? changePeople(table, leave, arrive) : changePairs(table, leave, arrive, o.repair ? table.rounds.slice(0, o.through) : null);
    const per = perCourt(table.mode), count = next.players.length;
    if (count < per) throw Error(`${per}${unit(table.mode)}から作れます（変えたあと ${count}${unit(table.mode)}）。`);
    if (count > maxPlayers(table.mode)) throw Error(`1つの表は${maxPlayers(table.mode)}${unit(table.mode)}までです（変えたあと ${count}${unit(table.mode)}）。`);
    const both = next.info ? activeNames(next).length + next.info.wait.length : 0;
    if (both > MAX_PAIRS * 2) throw Error(`1つの表は、相手を待っている人も入れて${MAX_PAIRS * 2}人までです（変えたあと ${both}人）。`);
    next.usable = o.courts || table.usable;
    next.courts = courtsFor(table.mode, count, next.usable);
    return finish(next, table.rounds.slice(0, o.through), o.effort);
  });
}
function newNumbers(names, count) {
  const top = Math.max(0, ...Object.keys(names).map(Number)), out = sequence(MAX_NO).filter(p => p > top).slice(0, count);
  if (out.length < count) throw Error('この表で使える番号がなくなりました。最初から作り直してください。');
  return out;
}
function changePeople(table, leave, arrive) {
  const names = { ...table.names }, sex = { ...table.sex }, level = table.kinds === 'level' ? { ...table.level } : null;
  let players = table.players.filter(p => !leave.includes(names[p]));
  arrive.forEach(({ name, sex: g, level: v }) => {
    let p = Number(Object.keys(names).find(k => names[k] === name));
    if (!p) { p = newNumbers(names, 1)[0]; names[p] = name; }
    if (g) sex[p] = g;
    if (level) level[p] = v;
    players = players.concat(p);
  });
  return { ...table, names, sex, ...(level ? { level } : {}), players: players.sort((a, b) => a - b) };
}
// repair：ペアを組み替えるときは、終わった節（組んだ回数・休みの回数を数える）。組み替えないなら null
function changePairs(table, leave, arrive, repair) {
  const info = table.info, coming = arrive.map(a => a.name), left = new Set(leave), g = { ...info.g };
  arrive.forEach(a => { if (a.sex) g[a.name] = a.sex; });
  const all = { late: [...new Set(info.late.filter(nm => !left.has(nm)).concat(coming))], wait: info.wait, orig: info.orig, g };
  const pairs = table.players.map(p => ({ p, names: peopleIn(table, p) }));
  const plan = planDay(all, pairs, left, new Set(coming), { repair: !!repair, history: Object.values(table.names) });
  const names = { ...table.names }, players = plan.keep.slice();
  if (repair) {
    const back = plan.made.filter(m => m.kind === 'back'), others = plan.made.filter(m => m.kind !== 'back').flatMap(m => m.names).concat(plan.wait);
    const got = others.length ? rematch(others, repair, table, nm => own(g, nm) === 'F' ? 'F' : 'M') : { made: [], wait: [] };
    plan.made = back.concat(got.made); plan.wait = got.wait;
    plan.drop.forEach(p => { if (!repair.some(r => r.players.includes(p))) delete names[p]; });   // 1節も出ないまま組み替えたペアの番号は空ける（続けて押しても番号が増えない）
  }
  plan.made.forEach(m => {
    let p = Number(Object.keys(names).find(k => names[k].includes(m.names[0]) && names[k].includes(m.names[1])));
    if (!p) { p = newNumbers(names, 1)[0]; names[p] = m.names.slice(); }
    players.push(p);
  });
  const known = new Set(Object.values(names).flat().concat(plan.late, plan.wait, plan.orig.flat()));
  Object.keys(g).forEach(nm => { if (!known.has(nm)) delete g[nm]; });
  return { ...table, names, players: players.sort((a, b) => a - b), info: { late: plan.late, wait: plan.wait, orig: plan.orig, g } };
}

// ペアの組み直し（singles.html の planDay と同じ。info：{late, wait, orig:[[名前,名前]], g:{名前:'M'|'F'}}）
function planDay(info, pairs, leave, arrive, opts={}) {
  const origOf=n=>info.orig.find(o=>o[0]===n || o[1]===n);
  const partner=n=>{ const o=origOf(n); return o ? (o[0]===n ? o[1] : o[0]) : null; };
  const back=n=>{ const o=partner(n); return !!o && arrive.has(o); };
  const keep=[], drop=[], pool=[], before={};
  pairs.forEach(pr=>{
    if (pr.names.some(n=>leave.has(n) || back(n))) { drop.push(pr.p); pr.names.forEach(n=>{ if (!leave.has(n)) pool.push(n); }); }
    else if (opts.repair) { drop.push(pr.p); pool.push(...pr.names); before[pr.names[0]]=pr.names[1]; before[pr.names[1]]=pr.names[0]; }
    else keep.push(pr.p);
  });
  info.wait.forEach(n=>{ if (!leave.has(n) && !pool.includes(n)) pool.push(n); });
  info.late.forEach(n=>{ if (arrive.has(n) && !pool.includes(n)) pool.push(n); });
  const made=[], used=new Set();
  pool.forEach(n=>{
    const o=partner(n);
    if (used.has(n) || !o || !pool.includes(o) || used.has(o)) return;
    const rec=origOf(n); made.push({names:[rec[0],rec[1]],kind:'back'}); used.add(n); used.add(o);
  });
  const stillLate=new Set(info.late.filter(n=>!arrive.has(n)));
  const waitsLate=n=>{ const o=partner(n); return !!o && stillLate.has(o); };
  const pairUp=(x,y)=>{ made.push({names:[x,y],kind:waitsLate(x) || waitsLate(y) ? 'temp' : 'new'}); used.add(x); used.add(y); };
  const gOf=n=>own(info.g,n)==='F' ? 'F' : 'M';
  const rest=pool.filter(n=>!used.has(n));
  if (opts.repair) {
    // 組み替え：今日組んだ相手と組まない（100点）・元の相方と同じ男女の相手（1点）で、点の少ない組み方を探す
    const seen=new Set((opts.history || []).map(h=>h.slice().sort().join('|')));
    const cost=(x,y)=>(seen.has([x,y].sort().join('|')) ? 100 : 0)+(before[x] && gOf(before[x])!==gOf(y) ? 1 : 0)+(before[y] && gOf(before[y])!==gOf(x) ? 1 : 0);
    // 並べ替えは決まった乱数で行う（見込みに出した組み方と、作り直すときの組み方を同じにする）
    let seed=rest.length*7919+(opts.history || []).length*131;
    const rand=()=>{ seed=(seed+0x6D2B79F5)>>>0; let t=seed; t=Math.imul(t^(t>>>15),t|1); t^=t+Math.imul(t^(t>>>7),t|61); return ((t^(t>>>14))>>>0)/4294967296; };
    const mix=list=>{ const o=list.slice(); for (let i=o.length-1;i>0;i--) { const j=Math.floor(rand()*(i+1)); [o[i],o[j]]=[o[j],o[i]]; } return o; };
    let best=null;
    for (let t=0;t<400 && !(best && best.total===0);t++) {
      const a=t ? mix(rest) : rest.slice(), got=[]; let total=0;
      while (a.length>=2) {
        const x=a.shift(); let k=0;
        a.forEach((y,i)=>{ if (cost(x,y)<cost(x,a[k])) k=i; });
        const y=a.splice(k,1)[0]; got.push([x,y]); total+=cost(x,y);
      }
      if (!best || total<best.total) best={got,total};
    }
    best.got.forEach(([x,y])=>pairUp(x,y));
  } else {
    const by={M:[],F:[]}, odd=[];
    rest.forEach(n=>by[gOf(n)].push(n));
    ['M','F'].forEach(g=>{ const a=by[g]; while (a.length>=2) pairUp(a.shift(),a.shift()); odd.push(...a); });
    if (odd.length===2) pairUp(odd[0],odd[1]);
  }
  const backed=new Set(made.filter(m=>m.kind==='back').flatMap(m=>m.names));
  return {keep,drop,made,wait:pool.filter(n=>!used.has(n)),late:[...stillLate],
    orig:info.orig.filter(o=>!backed.has(o[0]) && !leave.has(o[0]) && !leave.has(o[1])).map(o=>[o[0],o[1]])};
}
// 今の顔ぶれで総当たりが1周する節（今のペアどうしが全部1回ずつ当たった節）。2周目・3周目…も続けて数える（3回目-3）
function lapEnds(s) {
  const last=s.rounds[s.rounds.length-1], same=r=>r.courts===last.courts && r.players.join(',')===last.players.join(',');
  let start=s.rounds.length-1;
  while (start>0 && same(s.rounds[start-1])) start--;
  const n=last.players.length, need=n*(n-1)/2, out=[];
  let seen=new Set();
  for (let i=start;i<s.rounds.length;i++) {
    s.rounds[i].matches.forEach(m=>seen.add(key(...m)));
    if (seen.size>=need) { out.push(i+1); seen=new Set(); }
  }
  return out;
}

// ══════ 確かめる ══════
// 表の出来ばえ。どの節も、その節にいた人だけで数える（あとから来た人のせいで、前の節の評価が変わらない）。
//   early：まだ組んでいない人を残して同じ人と組んだペアの数（ペア固定は0）、lap：そのとき居た全員と組み終わった節（ペア固定は全ペアと当たった節。まだなら null）
//   oppMax：同じ相手と当たった最多の回数、courtSpread・restSpread：今いる人の、面ごと・休みの回数の差
function quality(table) {
  const now = table.players, pair = {}, opp = {}, court = {}, rest = {};
  const get = (m, a, b) => m[key(a, b)] || 0, add = (m, a, b) => { m[key(a, b)] = get(m, a, b) + 1; };
  now.forEach(p => { court[p] = Array(table.courts).fill(0); rest[p] = 0; });
  const alone = !Array.isArray(table.rounds[0].matches[0][0]);   // ペア固定：片側が番号1つ
  let early = 0, lap = null;
  table.rounds.forEach(r => {
    const least = p => Math.min(...r.players.filter(q => q !== p).map(q => get(pair, p, q))), before = alone ? null : new Map(r.players.map(p => [p, least(p)]));
    r.rest.forEach(p => { if (p in rest) rest[p]++; });
    r.matches.forEach((m, c) => {
      const [s, t] = alone ? [[m[0]], [m[1]]] : m;
      if (!alone) [s, t].forEach(([a, b]) => { const v = get(pair, a, b); if (v > before.get(a) || v > before.get(b)) early++; add(pair, a, b); });
      s.forEach(a => t.forEach(b => add(opp, a, b)));
      s.concat(t).forEach(p => { if (p in court && c < table.courts) court[p][c]++; });
    });
    if (lap === null && r.players.every((a, i) => r.players.slice(i + 1).every(b => get(alone ? opp : pair, a, b)))) lap = r.round;
  });
  const spread = v => Math.max(...v) - Math.min(...v);
  return { early, lap, oppMax: Math.max(0, ...Object.values(opp)), courtSpread: Math.max(...Object.values(court).map(spread)), restSpread: spread(Object.values(rest)) };
}
// 届いた表（共有・保存）の形を確かめる。壊れた表・細工された表は開かない
const TABLE_KEYS = ['v','mode','faces','usable','names','players','courts','totalRounds','restOrder','forced','rounds','completedThrough','sex','kinds','level','info'];
const ROUND_KEYS = ['round','players','courts','rest','matches'];
// 上位・下位は、番号のある人全員（帰った人も）に付いている
const validLevel = (level, names) => !!level && typeof level === 'object' && !Array.isArray(level) && Object.keys(level).length === Object.keys(names).length &&
  Object.keys(names).every(p => ['U', 'L'].includes(own(level, p)));
function validTable(t) {
  try {
    if (!t || t.v !== 1 || Object.keys(t).some(k => !TABLE_KEYS.includes(k))) return false;   // 知らない項目は、検査が漏れないよう断る
    checkConfig({ ...t, forced: {} });
    const random = t.mode === 'random', unique = list => new Set(list).size === list.length;
    if (!Array.isArray(t.faces) || t.faces.length > 4 || !unique(t.faces) || t.faces.some(f => !FACES.includes(f)) || !isInt(t.usable, 1, t.faces.length) || t.courts > t.usable) return false;
    if (!validNames(t.names, t.mode) || !isInt(t.completedThrough, 0, t.totalRounds - 1)) return false;
        const known = Object.values(t.names).flat();
    if (random && !unique(known)) return false;   // 帰った人も含めて、同じ名前は1人だけ（戻ったときに別の番号にならないように）
    if (random ? t.info !== undefined : t.sex !== undefined || t.kinds !== undefined || !validInfo(t.info, activeNames(t), known)) return false;
    if (!validForced(t.forced, t.totalRounds, everyName(t))) return false;
    if (t.kinds !== undefined && t.kinds !== true && t.kinds !== 'level') return false;
    if (t.kinds === 'level' ? !validLevel(t.level, t.names) : t.level !== undefined) return false;
    if (random && (!t.sex || typeof t.sex !== 'object' || Array.isArray(t.sex) || Object.entries(t.sex).some(([k, g]) => !own(t.names, k) || !['M', 'F'].includes(g)))) return false;
    if (!Array.isArray(t.rounds) || t.rounds.length !== t.totalRounds) return false;
    const isNo = p => isInt(p, 1, MAX_NO), two = (x, ok) => Array.isArray(x) && x.length === 2 && x.every(ok);
    const matchOk = random ? m => two(m, side => two(side, isNo)) : m => two(m, isNo);
    return t.rounds.every((r, i) => {
      if (!r || Object.keys(r).some(k => !ROUND_KEYS.includes(k)) || r.round !== i + 1 || !validPlayers(r.players, t.mode) || !isInt(r.courts, 1, t.faces.length)) return false;
      if (!Array.isArray(r.rest) || !r.rest.every(isNo) || !Array.isArray(r.matches) || r.matches.length !== r.courts || !r.matches.every(matchOk)) return false;
      if (r.players.some(p => !own(t.names, p)) || !unique(r.players.flatMap(p => peopleIn(t, p)))) return false;
      const all = r.matches.flat(2).concat(r.rest);
      if (all.length !== r.players.length || !unique(all) || all.some(p => !r.players.includes(p))) return false;
      // まだ終わっていない節は、今の顔ぶれ・面の数のまま
      return i < t.completedThrough || (r.courts === t.courts && r.players.length === t.players.length && r.players.every(p => t.players.includes(p)));
    });
  } catch (e) { return false; }
}

return { createTable, changeTable, validTable, quality, courtsFor, activeNames, numberOf, forcedRest, unmetRest, kindsOn, courtTemplates, lapEnds, planDay, generateRestSchedule,
  FACES, ROUND_OPTIONS, MAX_NO, MAX_PEOPLE, MAX_PAIRS, perCourt };
});

// 画面が固まらないように、画面（app.html）は new Worker('engine.js') で裏でも動かす。{ id, fn, args } を受けて { id, ok } か { id, err } を返す
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = e => {
    const { id, fn, args } = e.data;
    try { self.postMessage({ id, ok: self.CourtEngine[fn](...args) }); }
    catch (x) { self.postMessage({ id, err: x.message }); }
  };
}
