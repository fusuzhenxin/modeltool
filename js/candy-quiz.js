/* 只在糖果页生成专项题。题干、答案随任务保存，复测使用同一组题。 */
const CandyQuiz = (() => {
  const subjects = [
    { value: "classic", label: "经典糖果题", hint: "识别常识和逻辑陷阱" },
    { value: "cards", label: "九张牌测试", hint: "同时满足多条限制，计算合法排列数", make: cards },
    { value: "cups", label: "水杯配对测试", hint: "根据匹配反馈，求最坏情况下的最少交换次数", make: cups },
    { value: "stones", label: "石子博弈测试", hint: "双方都采用最优策略，找出所有必胜开局", make: stones },
    { value: "digits", label: "长数字统计测试", hint: "计算数字之和，并统计指定数字的出现次数", make: digits },
    { value: "mixed", label: "综合随机测试", hint: "经典糖果与四项新题型轮换抽取，每轮顺序随机" }
  ];
  const rand = n => Math.floor(Math.random() * n);
  const pick = list => list[rand(list.length)];
  function shuffle(list) {
    const result = list.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = rand(i + 1);
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function cards(level, original) {
    const start = original ? 1 : 1 + rand(12);
    const divisor = original ? 3 : 3 + rand(4);
    const peaks = original ? 2 : 1 + rand(3);
    const ascending = original || rand(2) === 0;
    const parity = original ? 0 : rand(2);
    const fixed = !original && level === 0 ? start + rand(9) : null;
    const gap = !original && level === 2 ? 1 + rand(3) : null;
    const stem = `将 ${start} 至 ${start+8} 的九张整数牌各用一次排成一列。相邻两数之和不能是 ${divisor} 的倍数。恰有 ${peaks} 张牌同时大于左右两邻（首尾不算）。首张${ascending ? "小于" : "大于"}末张，正中为${parity ? "奇" : "偶"}数。`
      + (fixed != null ? `首张固定为 ${fixed}。` : "")
      + (gap ? `相邻两数之差的绝对值不能为 ${gap}。` : "")
      + "满足条件的排列有多少种？只输出整数。";
    // 放入下一张牌时即可确定前一张是否为峰值。
    function visit(mask, first, left, prev, depth, found) {
      if (depth === 9) return Number(found === peaks && (first < prev) === ascending);
      let total = 0;
      for (let i = 0; i < 9; i++) {
        const n = start + i;
        if (mask & (1 << i)) continue;
        if (!depth && fixed != null && n !== fixed) continue;
        if (depth === 4 && n % 2 !== parity) continue;
        if (depth && ((prev+n) % divisor === 0 || Math.abs(prev-n) === gap)) continue;
        const next = found + Number(depth >= 2 && left < prev && prev > n);
        if (next <= peaks) total += visit(mask | (1 << i), first || n, prev, n, depth+1, next);
      }
      return total;
    }
    const answer = visit(0, 0, 0, 0, 0, 0);
    if (!answer) return null;
    return { stem, answer, dimension: "constraint", format: "integer",
      explain: `从左到右枚举未使用的牌，排除相邻、位置和峰值不合规的分支，最后检查首尾大小及峰值总数，共 ${answer} 种。` };
  }

  function permutations(s) {
    if (!s) return [""];
    return [...s].flatMap(c => permutations(s.replace(c, "")).map(rest => c + rest));
  }
  const rows = permutations("红黄蓝绿");
  const matches = (a, b) => [...a].filter((c, i) => c === b[i]).length;
  const swaps = rows.map(row => [0,1,2].map(i => {
    const a = [...row];
    [a[i], a[i+1]] = [a[i+1], a[i]];
    return rows.indexOf(a.join(""));
  }));
  const scores = rows.map(a => rows.map(b => matches(a, b)));
  // 每次观察后，必须对所有可能的反馈都能在剩余步数内完成。
  function cupMinimum(top, candidates) {
    const memo = new Map();
    function possible(at, ids, steps) {
      if (steps === 0) return ids.every(id => id === at);
      const key = at + ":" + steps + ":" + ids.join(",");
      if (memo.has(key)) return memo.get(key);
      const groups = new Map();
      for (const id of ids) {
        const score = scores[at][id];
        if (score === 4) continue;
        if (!groups.has(score)) groups.set(score, []);
        groups.get(score).push(id);
      }
      const ok = [...groups.values()].every(group =>
        swaps[at].some(next => possible(next, group, steps - 1)));
      memo.set(key, ok);
      return ok;
    }
    for (let n = 0; n <= 8; n++) if (possible(top, candidates, n)) return n;
    throw Error("水杯题没有找到可行策略");
  }
  function cups(level, original) {
    const top = original ? 0 : rand(rows.length);
    const hidden = rand(rows.length);
    let ids = rows.map((_, i) => i);
    let clue = "";
    if (!original && level === 0) {
      const pos = rand(4);
      clue = `已知下排从左数第 ${pos+1} 个为${rows[hidden][pos]}杯。`;
      ids = ids.filter(i => rows[i][pos] === rows[hidden][pos]);
    } else if (!original) {
      const prior = pick(rows.map((_, i) => i).filter(i => i !== top && i !== hidden));
      const score = scores[prior][hidden];
      clue = `另有线索：若上排为${rows[prior]}，则有 ${score} 个位置匹配。`;
      ids = ids.filter(i => scores[prior][i] === score);
      if (level === 1) {
        clue += `当前有 ${scores[top][hidden]} 个位置匹配。`;
        ids = ids.filter(i => scores[top][i] === scores[top][hidden]);
      }
    }
    if (ids.length < 2) return null;
    const answer = cupMinimum(top, ids);
    return { dimension: "deduce", format: "integer", answer,
      stem: `上下两排各有红黄蓝绿四杯，每种颜色各一杯。上排从左到右是${rows[top]}，下排固定且不可见。${clue}开始时和每步后都免费得知颜色相同的位置总数，不知道具体位置。每步只能交换上排一对相邻杯，可按反馈调整。最坏情况下，至少交换几次能保证上下完全相同？只输出整数。`,
      explain: `初始线索下有 ${ids.length} 种下排排列。按当前匹配数分组，逐组尝试三种相邻交换，再按反馈递归分组。所有分支都能完成的最小步数上限是 ${answer}。` };
  }

  function stones(level, original) {
    const piles = original ? [8,21,33,61] : Array.from({length: [3,4,6][level]}, () => 1 + rand([12,64,256][level]));
    const xor = piles.reduce((a,b) => a ^ b, 0);
    const moves = piles.flatMap((n,i) => (n ^ xor) < n ? [[i+1, n-(n ^ xor)]] : []);
    return { dimension: "reason", format: "moves", answer: JSON.stringify(moves),
      stem: `从第 1 堆起依次有 ${piles.join("、")} 颗石子。两人轮流从一堆取任意正数颗，取走最后一颗者胜。双方都用最优策略，列出先手所有必胜第一步。仅输出 JSON 数组，元素为 [堆号,取走数量]，无解输出 []。`,
      explain: `各堆按位异或为 ${xor}。` + (xor ? "依次尝试把每堆变为原数量与总异或值的异或结果，保留数量减少的操作，使新局面异或为 0。" : "初始异或为 0，先手没有必胜操作。") };
  }
  function digits(level, original) {
    const target = original ? 7 : rand(10);
    const text = original ? "907172670458377192067412863075"
      : Array.from({length: [60,150,300][level]}, () => rand(10)).join("");
    const sum = [...text].reduce((a,b) => a+Number(b), 0);
    const count = [...text].filter(n => Number(n) === target).length;
    return { dimension: "quantity", format: "pair", answer: JSON.stringify([sum,count]),
      stem: `计算下列数字串各位之和，并统计数字 ${target} 出现的次数。只输出 JSON 数组 [总和,次数]。\n${text}`,
      explain: `逐位检查 ${text.length} 个数字，总和为 ${sum}，数字 ${target} 出现 ${count} 次。` };
  }

  function generate(subject, difficulty, count, original) {
    const level = ["easy", "medium", "hard"].indexOf(difficulty);
    const mixed = subject.value === "mixed";
    const classic = mixed ? shuffle(Engine.makeItems({kind:"candy", difficulty, count, seed:Date.now(), live:true})) : [];
    const items = [], seen = new Set();
    let cycle = [];
    for (let tries = 0; items.length < count && tries < count * 20; tries++) {
      if (!cycle.length) cycle = mixed ? shuffle(subjects.filter(s => s.make || (s.value === "classic" && classic.length))) : [subject];
      const next = cycle[cycle.length-1];
      const item = next.make ? next.make(level, original) : classic.pop();
      if (!item || seen.has(item.stem)) continue;
      cycle.pop();
      seen.add(item.stem);
      items.push({kind:"candy", difficulty:original ? "original" : difficulty, qid:next.value + "-" + Engine.hash(item.stem),
        choice:null, correct:null, reply:"", ...item, answer:next.make ? String(item.answer) : item.answer});
    }
    if (items.length !== count) throw Error("题目生成不足，请重新开始。");
    return items;
  }
  const selected = () => subjects.find(s => s.value === Form.get("candy-subject")) || subjects[0];
  const dynamicCounts = [1, 2, 3, 4, 5].map(n => ({ value: String(n), label: n + " 题" }));
  function dynamicCount() {
    const value = String(Form.get("dynamic-count", "5"));
    return dynamicCounts.some(item => item.value === value) ? value : "5";
  }
  function controls() {
    const subject = selected();
    const classic = subject.value === "classic";
    const original = subject.make && Form.get("candy-original", true);
    const format = (label, value) => UI.esc(label) + (subjects.find(s => s.value === value).make ? ' <small class="candy-new">NEW</small>' : "");
    const levels = [{value:"easy",label:"简单"},{value:"medium",label:"中等"},{value:"hard",label:"困难"}];
    const count = classic ? "candy-count" : "quiz-count";
    const countField = original ? '<div class="quiz-fixed">1 题</div>'
      : subject.make ? UI.select("dynamic-count", dynamicCount(), dynamicCounts)
      : UI.select(count, Form.get(count, "5"), QUESTION_COUNTS);
    return `<div class="form-row candy-fields">
      ${UI.field("选择模型", UI.select("candy-model", Form.get("candy-model"), modelOptions()))}
      ${UI.field("测试题型", UI.select("candy-subject", subject.value, subjects, format))}
      ${UI.field("题目数量", countField)}
      ${UI.field("难度等级", original ? '<div class="quiz-fixed">原题</div>' : UI.select("candy-diff", Form.get("candy-diff"), levels))}
    </div>
    <div class="candy-actions">
      <div class="quiz-info">
        ${subject.make ? `<div class="quiz-mode">${["动态出题","经典原题"].map((text,i) => `<button type="button" data-action="candy-mode" data-mode="${i}" aria-pressed="${!!original === !!i}">${text}</button>`).join("")}</div>` : ""}
        <span class="note" aria-live="polite">${classic ? diffStock("candy") : subject.hint + "。专项成绩不计入综合分。"}</span>
      </div>
      <button class="btn btn-primary" type="button" data-action="start-candy">${UI.icon("play")} 开始测试</button>
    </div>`;
  }
  function options() {
    const subject = selected();
    const opts = {modelId:Form.get("candy-model", defaultModelId()), difficulty:Form.get("candy-diff", "medium")};
    if (subject.value === "classic") return {...opts, count:Number(Form.get("candy-count", "20"))};
    const original = !!(subject.make && Form.get("candy-original", true));
    const count = original ? 1 : Number(subject.make ? dynamicCount() : Form.get("quiz-count", "5"));
    return {...opts, count, candySubject:subject.label, original,
      difficulty:original ? "original" : opts.difficulty,
      items:generate(subject, opts.difficulty, count, original)};
  }
  return { subjects, generate, controls, options };
})();
