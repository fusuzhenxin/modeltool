const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../js/relay-stability.js'), 'utf8');
const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function client(fetch) {
  const ctx = vm.createContext({ URL, URLSearchParams, Date, Intl, AbortController, setTimeout, clearTimeout, fetch, UI: { esc, shell: (_, html) => html } });
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname, '../js/report-quality.js'), 'utf8'), ctx);
  vm.runInContext(source, ctx);
  return vm.runInContext('RelayStability', ctx);
}
function bucket(n = 10, rate = 90) { return { samples: n, rate: n ? rate : null, completed: Math.round(n * rate / 100), failed: n - Math.round(n * rate / 100) }; }
function row(name = '甲站', eligible = true) {
  return { station: { name, domain: 'a.example' }, ...bucket(20), eligible, rank: eligible ? 1 : null,
    covered_days: 7, pending: 0, excluded: { local: 2, configuration: 1, unknown: 1 },
    periods: { day: bucket(), evening: bucket(5, 60), night: bucket(0) },
    days: { '2026-11-09': bucket(), '2026-11-10': bucket(0) }, failure_streak: 2, recoveries: 1,
    last_outcome: 'failed', last_sample: 1794736800, ineligible_reasons: ['有效样本不足 20 次'] };
}
function data(rows = [row()]) {
  return { stations: rows, models: ['m'], tests: [{ id: 'test', label: '鹈鹕骑车 · 2D' }], selected_model: 'm', selected_test: 'test',
    start: '2026-11-09', end: '2026-11-15', generated_at: 1794736800, thresholds: { samples: 20, days: 3, period_samples: 3, fresh_hours: 24 } };
}
function root() { return { innerHTML: '', isConnected: true, setAttribute() {}, removeAttribute() {} }; }

test('稳定性两种采样区分别标记曝光位置并区分外跳、展开和档案入口', () => {
  const c = client(), ranked = row(), observing = row('新站', false);
  ranked.station.id = 'ranked-id'; observing.station.id = 'observing-id';
  const rankedHtml = c.row(ranked, data().generated_at), observingHtml = c.row(observing, data().generated_at);
  assert.match(rankedHtml, /data-relay-id="ranked-id" data-relay-placement="stability_ranked"/);
  assert.match(observingHtml, /data-relay-id="observing-id" data-relay-placement="stability_observing"/);
  for (const kind of ['outbound', 'details', 'profile']) assert.ok(rankedHtml.includes(`data-relay-click="${kind}"`));
});

test('站名旁外跳箭头优先使用配置网址，保留邀请参数和锚点，缺省访问站点域名', () => {
  const c = client(), r = row('甲<站');
  r.station.website_url = 'https://console.example/join?invite=a%2Bb&tag=one&tag=two#pricing';
  const link = c.stationVisit(r.station);
  assert.ok(link.includes('class="stability-site-visit"'));
  assert.ok(link.includes('invite=a%2Bb&amp;tag=one&amp;tag=two&amp;utm_source=modeltool.cn#pricing'));
  assert.ok(link.includes('target="_blank" rel="noopener noreferrer"'));
  assert.ok(link.includes('aria-label="访问中转站：甲&lt;站"'));
  assert.ok(c.row(r).includes(link));
  r.station.website_url = '';
  assert.ok(c.stationVisit(r.station).includes('href="https://a.example/?utm_source=modeltool.cn"'));
  for (const url of ['javascript:alert(1)', '//evil.example', 'https://user:secret@example.com', 'https://example.com/\nsecret']) {
    r.station.website_url = url;
    assert.equal(c.stationVisit(r.station), '', url);
  }
  assert.equal(c.stationVisit({ domain: 'bad/path' }), '');
});

test('中转站显示已上传图标，缺失或非法图片地址保留文字占位', () => {
  const c = client();
  const html = c.stationMark({ name: '甲站', logo: '/media/0123456789abcdef01234567.webp' });
  assert.ok(html.includes('data-stability-logo'));
  assert.ok(html.includes('referrerpolicy="no-referrer"'));
  assert.ok(html.includes('<span>甲</span>'));
  assert.ok(c.stationMark({ name: '站', logo: 'https://example.com/logo.webp' }).includes('data-stability-logo'));
  for (const logo of ['', 'javascript:alert(1)', '//example.com/logo.webp', 'https://user:secret@example.com/logo.webp']) {
    assert.ok(!c.stationMark({ name: '<站', logo }).includes('<img'));
  }
  assert.ok(c.stationMark({ name: '<站' }).includes('&lt;'));
});
test('异常结论放在前面，百分比与统计口径收到详情', () => {
  const c = client(), html = c.render(data(), new URLSearchParams());
  for (const text of ['任务完成率', '白天', '晚间', '凌晨', '最近连败 2 次', '覆盖 7/7 天', '失败未记录详细原因', '失败后完成 1 次', '不是单次请求成功率', '不推算持续故障', '至少 20 次有效样本']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('stability-rate'));
  assert.ok(html.includes('stability-card-conclusion'));
  assert.ok(html.includes('relays.html?station=a.example'));
  assert.ok(c.page().includes('采样观察，不是全天在线率'));
});
test('无样本使用破折号，不以百分比冒充检测结果', () => {
  const r = row('无样本站', false);
  Object.assign(r, bucket(0));
  r.periods = { day: bucket(0), evening: bucket(0), night: bucket(0) };
  r.last_outcome = null;
  r.excluded.unknown = 0;
  const html = client().row(r);
  assert.ok(html.includes('还没有可判断的检测记录'));
  assert.ok(html.includes('未测，不能判断'));
  assert.ok(!html.includes('>0%') && !html.includes('>100%') && !html.includes('eligible"'));
});
test('默认把表现好的站点提前，仍可选择异常优先，搜索内容和站点信息安全转义', () => {
  const c = client(), a = row('<img src=x onerror=alert(1)>'), b = row('乙站');
  b.station.domain = 'b.example'; b.periods.evening.rate = 100;
  b.failed = 0; b.excluded.unknown = 0; b.failure_streak = 0;
  let html = c.render(data([a, b]), new URLSearchParams());
  assert.ok(html.indexOf('乙站') < html.indexOf('&lt;img'));
  assert.ok(html.includes('value="health" selected'));
  assert.ok(!html.includes('<img src=x'));
  html = c.render(data([b, a]), new URLSearchParams('sort=risk'));
  assert.ok(html.indexOf('&lt;img') < html.indexOf('乙站'));
  html = c.render(data([a, b]), new URLSearchParams('q=乙'));
  assert.ok(html.includes('乙站')); assert.ok(!html.includes('&lt;img'));
  html = c.render(data(), new URLSearchParams('q=%22%3E%3Cscript%3E'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('暂无符合条件的中转站'));
  assert.ok(html.includes('&quot;&gt;&lt;script&gt;'));
});

test('表现排序把旧记录和无有效样本放后面，不把空样本当成零风险好站', () => {
  const c = client(), recent = row('近期站'), stale = row('旧记录站', false), empty = row('无样本站', false);
  Object.assign(stale, bucket(30, 100), { last_outcome: 'completed', last_sample: data().generated_at - 86401 });
  stale.excluded.unknown = 0;
  Object.assign(empty, bucket(0), { last_sample: null, last_outcome: null });
  empty.excluded.unknown = 0;
  const rows = [empty, stale, recent], before = JSON.stringify(rows);
  const html = c.render(data(rows), new URLSearchParams());
  assert.ok(html.indexOf('近期站') < html.indexOf('旧记录站'));
  assert.ok(html.indexOf('旧记录站') < html.indexOf('无样本站'));
  assert.equal(JSON.stringify(rows), before);
  assert.ok(c.render(data(rows), new URLSearchParams('sort=invalid')).includes('value="health" selected'));
});

test('表现排序综合质量信号、最近结果、完成率和采样覆盖', () => {
  const c = client(), now = data().generated_at;
  const healthy = (name, n = 30, rate = 100) => Object.assign(row(name), bucket(n, rate), {
    last_outcome: 'completed', failure_streak: 0, excluded: { local: 0, configuration: 0, unknown: 0 }
  });
  const good = healthy('好站'), flagged = healthy('有掺水信号站'), failed = healthy('最近失败站');
  flagged.quality = { protocol: { status: 'bad' } };
  failed.last_outcome = 'failed';
  const lowerRate = healthy('较低完成率站', 30, 80), lessCoverage = healthy('少覆盖站');
  lessCoverage.covered_days = 3;
  const fewerSamples = healthy('少样本站', 20);
  for (const worse of [flagged, failed, lowerRate, lessCoverage, fewerSamples]) {
    assert.ok(c.compareHealth(good, worse, now) < 0, worse.station.name);
    assert.ok(c.compareHealth(worse, good, now) > 0, worse.station.name);
  }
  assert.equal(c.compareHealth(good, good, now), 0);
});

test('少量全通过的新站进入观察区，不挤到样本充分的站点前面', () => {
  const c = client(), veteran = row('长期采样站'), newcomer = row('新加入站', false);
  Object.assign(newcomer, bucket(1, 100), { covered_days: 1, last_outcome: 'completed', failure_streak: 0 });
  newcomer.excluded.unknown = 0;
  const rows = [newcomer, veteran], before = JSON.stringify(rows);
  const html = c.render(data(rows), new URLSearchParams());
  const boundary = html.indexOf('data-stability-group="observing"');
  assert.ok(html.indexOf('长期采样站') < boundary);
  assert.ok(html.indexOf('新加入站') > boundary);
  assert.ok(html.includes('样本充分榜<span>1 家'));
  assert.ok(html.includes('新站观察区<span>1 家'));
  assert.equal(JSON.stringify(rows), before);
  Object.assign(newcomer, bucket(20, 100), { eligible: true, covered_days: 3 });
  newcomer.periods = { day: bucket(14, 100), evening: bucket(3, 100), night: bucket(3, 100) };
  const promoted = c.render(data(rows), new URLSearchParams());
  assert.ok(promoted.indexOf('新加入站') < promoted.indexOf('data-stability-group="observing"'));
  assert.ok(promoted.includes('样本充分榜<span>2 家'));
});

test('全是新站时保留正式榜空态，旧记录和无样本也不进入正式榜', () => {
  const c = client(), old = row('旧记录站', false), empty = row('无样本站', false);
  old.last_sample = data().generated_at - 86401;
  Object.assign(empty, bucket(0), { last_sample: null, last_outcome: null });
  const html = c.render(data([empty, old]), new URLSearchParams());
  assert.ok(html.includes('样本充分榜<span>0 家'));
  assert.ok(html.includes('暂无采样达标的站点'));
  assert.ok(html.includes('新站观察区<span>2 家'));
  const boundary = html.indexOf('data-stability-group="observing"');
  assert.ok(html.indexOf('旧记录站') > boundary);
  assert.ok(html.indexOf('无样本站') > boundary);
});

test('分区遵循搜索和异常分类，空搜索不显示两份分区空态', () => {
  const c = client(), ranked = row('正式失败站'), observing = row('观察正常站', false);
  Object.assign(observing, bucket(1, 100));
  observing.excluded.unknown = 0;
  let html = c.render(data([ranked, observing]), new URLSearchParams('focus=issues'));
  assert.ok(html.includes('正式失败站'));
  assert.ok(!html.includes('观察正常站'));
  assert.ok(html.includes('新站观察区<span>0 家'));
  html = c.render(data([ranked, observing]), new URLSearchParams('q=观察正常站'));
  assert.ok(html.includes('样本充分榜<span>0 家'));
  assert.ok(html.includes('新站观察区<span>1 家'));
  html = c.render(data([ranked, observing]), new URLSearchParams('q=不存在的站点'));
  assert.ok(html.includes('暂无符合条件的中转站'));
  assert.ok(!html.includes('data-stability-group='));
});

test('其他观察排序合并展示，不因采样不足隐藏异常站点', () => {
  const c = client(), ranked = row('正式普通站'), observing = row('观察异常站', false);
  ranked.failed = 0; ranked.excluded.unknown = 0;
  observing.quality = { protocol: { status: 'bad' } };
  for (const sort of ['risk', 'quality', 'evening', 'slow', 'new']) {
    const html = c.render(data([ranked, observing]), new URLSearchParams({ sort }));
    assert.ok(!html.includes('data-stability-group='), sort);
    assert.ok(html.includes('正式普通站') && html.includes('观察异常站'), sort);
    if (['risk', 'quality'].includes(sort)) assert.ok(html.indexOf('观察异常站') < html.indexOf('正式普通站'));
  }
});

test('独立读取聚合接口、不下载报告，失败可重试且不回退演示数据', async () => {
  const requests = [], c = client(async (url, options) => { requests.push([url, options]); return { ok: false }; }), r = root();
  await c.load(r, new URLSearchParams('model=m&test=t&q=private'));
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], '/api/public/stability?model=m&test=t&summary=true');
  assert.equal(requests[0][1].cache, 'no-store');
  assert.ok(r.innerHTML.includes('数据暂时无法加载'));
  assert.ok(r.innerHTML.includes('data-stability-retry'));
  assert.equal(c.data, null);
});
test('展开按站加载，失败可重试，多次展开共享结果，不串用其他筛选', async () => {
  const full = {...row(), history: []};
  full.station.id = 'a';
  const list = data([{...full, details_pending: true}]);
  const requests = [];
  const c = client(async url => {
    requests.push(url);
    return {ok: true, json: async () => ({row: full, model: requests.length === 1 ? 'wrong' : 'm', test: 'test', generated_at:list.generated_at})};
  });
  c.paint(root(), list, new URLSearchParams());
  assert.equal(requests.length, 0);
  const card = slot => ({querySelector: () => slot, closest: () => ({dataset:{relayId:'a'}})});
  const slot = () => ({...root(), getAttribute() {return null;}});
  const a = slot(), b = slot(), d = slot();
  await c.loadDetail(card(a));
  assert.match(a.innerHTML, /data-detail-retry/);
  await Promise.all([c.loadDetail(card(a)), c.loadDetail(card(b))]);
  assert.match(a.outerHTML, /stability-metrics/);
  assert.equal(a.outerHTML, b.outerHTML);
  await c.loadDetail(card(d));
  assert.equal(d.outerHTML, a.outerHTML);
  assert.equal(requests.length, 2);
  assert.match(requests[0], /detail\?station=a&model=m&test=test$/);
});

test('较旧请求不能覆盖较新筛选结果', async () => {
  const pending = [], c = client(() => new Promise(resolve => pending.push(resolve))), r = root();
  const first = c.load(r, new URLSearchParams('model=old'));
  const second = c.load(r, new URLSearchParams('model=new'));
  pending[1]({ ok: true, json: async () => data([row('新站')]) });
  await second;
  assert.equal(c.controller, null);
  pending[0]({ ok: true, json: async () => data([row('旧站')]) });
  await first;
  assert.ok(r.innerHTML.includes('新站')); assert.ok(!r.innerHTML.includes('旧站'));
});
test('非法响应显示读取错误，不冒充空结果', async () => {
  const c = client(async () => ({ ok: true, json: async () => ({}) })), r = root();
  await c.load(r, new URLSearchParams());
  assert.ok(r.innerHTML.includes('数据暂时无法加载'));
});

test('白天少量全通过不会被标为全天稳定，旧记录不冒充实时状态', () => {
  const c = client(), r = row('白天站', false), now = data().generated_at;
  Object.assign(r, bucket(6, 100), { last_sample: now - 60, last_outcome: 'completed', excluded: { local: 0, configuration: 0, unknown: 0 } });
  r.periods = { day: bucket(6, 100), evening: bucket(0), night: bucket(0) };
  assert.equal(c.assess(r, now).title, '夜间表现还没有验证');
  assert.equal(c.assess(r, now).tone, 'unobserved');
  r.last_sample = now - 3 * 86400;
  assert.equal(c.assess(r, now).title, '记录较旧，当前表现待复测');
  assert.ok(c.row(r, now).includes('最近有效记录已超过 24 小时'));
});

test('原因不明的错误不可被全通过和排名资格掩盖', () => {
  const c = client(), r = row(), now = data().generated_at;
  Object.assign(r, bucket(30, 100), { last_sample: now - 60, last_outcome: 'completed' });
  r.periods = { day: bucket(10, 100), evening: bucket(10, 100), night: bucket(10, 100) };
  assert.equal(c.assess(r, now).title, '检测失败，详细原因未记录');
  assert.notEqual(c.assess(r, now).tone, 'good');
});

test('晚间更差的结论要求足够对照数据，少量失败不放大', () => {
  const c = client(), r = row(), now = data().generated_at;
  r.periods = { day: bucket(10, 100), evening: bucket(5, 40), night: bucket(0) };
  assert.equal(c.assess(r, now).title, '已有记录中，晚间失败比例更高');
  r.periods.evening = bucket(1, 0);
  assert.equal(c.assess(r, now).eveningDrop, false);
});

test('色块同时保留成功、失败和未明错误，未测不会变绿', () => {
  const c = client(), r = row();
  r.calendar = { '2026-11-09': { day: { completed: 1, failed: 1, unknown: 1, configuration: 0 } } };
  const html = c.calendar(r);
  assert.ok(html.includes('stability-cell warn'));
  assert.ok(html.includes('1 次详细原因未记录'));
  assert.ok(html.includes('stability-cell unobserved'));
  assert.ok(html.includes('data-stability-cell'));
  assert.ok(!html.includes('stability-cell good'));
});

test('耗时趋势用实际时间和零起点，失败标签只使用白名单代码', () => {
  const c = client(), r = row();
  r.failure_types = { http_502: 2 };
  r.timing = { samples: 5, median_ms: 10000, max_ms: 50000, slow_count: 1, points: [{ at: 1794736000, ms: 10000 }, { at: 1794736800, ms: 50000 }] };
  const html = c.row(r);
  assert.ok(html.includes('HTTP 502 · 上游网关错误 × 2'));
  assert.ok(html.includes('非首字响应速度'));
  assert.ok(html.includes('纵轴从零开始'));
  assert.ok(html.includes('polyline points='));
  assert.equal(c.duration(50000), '50 秒');
  assert.equal(c.duration(125000), '2 分 5 秒');
  assert.equal(c.cause('Authorization secret'), '未分类');
});

test('问题分类只显示对应站点，清空筛选后不会伪造统计', () => {
  const c = client(), a = row('失败站'), b = row('未知站'), d = row('普通站');
  a.excluded.unknown = 0; b.failed = 0; d.failed = 0; d.excluded.unknown = 0;
  let html = c.render(data([a, b, d]), new URLSearchParams('focus=issues'));
  assert.ok(html.includes('失败站')); assert.ok(!html.includes('未知站'));
  html = c.render(data([a, b, d]), new URLSearchParams('focus=unknown'));
  assert.ok(html.includes('未知站')); assert.ok(!html.includes('失败站'));
});

test('余额和额度问题单独筛选，不提升故障排序，不显示为接口失败', () => {
  const c = client(), r = row('余额不足站', false);
  Object.assign(r, bucket(0), { last_sample: null, last_outcome: null, failure_streak: 0 });
  r.periods = { day: bucket(0), evening: bucket(0), night: bucket(0) };
  r.excluded = { local: 0, configuration: 0, unknown: 0, billing: 2 };
  r.diagnostic_types = { billing: 2 };
  assert.equal(c.risk(r), 0);
  assert.equal(c.assess(r, data().generated_at).title, '账户额度不足，检测已跳过');
  const html = c.render(data([r]), new URLSearchParams('focus=billing'));
  assert.ok(html.includes('余额不足站'));
  assert.ok(html.includes('余额不足 / 额度用尽（不计失败）'));
  r.calendar = { '2026-11-09': { day: { completed: 0, failed: 0, unknown: 0, configuration: 0, billing: 2 } } };
  const calendar = c.calendar(r);
  assert.ok(calendar.includes('stability-cell skipped'));
  assert.ok(!calendar.includes('stability-cell bad'));
});

test('鉴权显示为配置问题，检测程序异常也不伪装成未测或接口故障', () => {
  const c = client(), r = row();
  r.diagnostic_types = { http_401: 1, billing: 1, internal: 1 };
  r.calendar = { '2026-11-09': { day: { completed: 0, failed: 0, unknown: 0, configuration: 0, local: 1 } } };
  assert.ok(!c.row(r).includes('stability-issue-tag'));
  assert.ok(c.row(r).includes('stability-uncertain-tag'));
  const calendar = c.calendar(r);
  assert.ok(calendar.includes('stability-cell skipped'));
  assert.ok(calendar.includes('1 次检测程序异常（均不计失败）'));
});

test('检测完成不冒充未见掺水或未见降智，未测和结论不足明确展示', () => {
  const c = client(), r = row();
  Object.assign(r, bucket(20, 100));
  const summary = c.qualitySummary(r);
  assert.ok(summary.includes('未测接口功能'));
  assert.ok(summary.includes('未测能力'));
  assert.ok(summary.includes('未测指纹'));
  assert.ok(!summary.includes('未见信号'));
  r.quality = { protocol: { status: 'inconclusive', reports: 1, flagged: 0 } };
  assert.ok(c.qualitySummary(r).includes('结论不足'));
  r.quality = { identity: { status: 'inconclusive', reports: 1, flagged: 0 } };
  assert.ok(c.qualitySummary(r).includes('暂无法判断'));
});

test('近亲指纹单独显示原因且不计模型不符风险',()=>{
  const c=client(),r=row();
  r.quality={identity:{status:'related',reports:3,flagged:0,related_reports:3,reason:'known_confusion',explanation:'近亲型号区分度有限 <script>',scores:[]}};
  const summary=c.qualitySummary(r);
  assert.match(summary,/指纹相近/);
  assert.match(summary,/区分度有限 &lt;script&gt;/);
  assert.doesNotMatch(summary,/指纹相符|疑似模型不符|<script>/);
  assert.equal(c.qualityRisk(r),0);
  assert.match(c.qualityDetails(r,0),/3 份指纹相近/);
});

test('公开质量信号分别着色并关联依据，范围和记录时间可见', () => {
  const c = client(), r = row();
  r.quality = {
    protocol: { status: 'warn', reports: 3, flagged: 1, inconclusive: 0, evidence: { id: 'public&report', at: 1794736800 } },
    ability: { status: 'degraded', reports: 2, flagged: 1, inconclusive: 0, evidence: { id: '<secret>', at: 1794736800 } }
  };
  const html = c.row(r, data().generated_at);
  for (const text of ['部分功能异常', '出现降智信号', '1/3 份', '1/2 份', '不同测试配置', '保留窗口内最严重信号', 'relays.html?id=public%26report', 'relays.html?id=%3Csecret%3E']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('<secret>'));
  assert.ok(html.includes('stability-quality-chip warn'));
  assert.ok(html.includes('stability-quality-chip uncertain'));
});

test('质量信号进入异常优先排序，但不改变接口成功失败计数', () => {
  const c = client(), flagged = row('质量异常站'), normal = row('普通站');
  flagged.quality = { protocol: { status: 'bad', reports: 1, flagged: 1 }, ability: { status: 'degraded', reports: 1, flagged: 1 } };
  const before = JSON.stringify(flagged);
  const html = c.render(data([normal, flagged]), new URLSearchParams('sort=quality'));
  assert.ok(html.indexOf('质量异常站') < html.indexOf('普通站'));
  assert.equal(JSON.stringify(flagged), before);
});

test('记录明细显示真实分数、耗时、检查项和依据，未公开评分不冒充零分', () => {
  const c = client(), r = row();
  r.history = [{ at: 1794736700, cause: 'completed', outcome: 'completed', duration_ms: 85000,
    test: '中转站测试', report: { id: 'published', protocol: 0, ability: 92, passed: 3, attention: 1 } },
    { at: 1794736800, cause: 'completed', outcome: 'completed', duration_ms: 10000 }];
  const html = c.records(r);
  for (const value of ['功能分 /100', '能力分 /100', '>0</td>', '>92</td>', '3 项通过 · 1 项需核对', '1 分 25 秒', 'relays.html?id=published', '评分未公开']) assert.ok(html.includes(value), value);
  assert.ok(html.includes('stability-record-score">—</td>'));
});

test('分数趋势仅比较同配置，固定零至百分并明确单份和多配置', () => {
  const c = client(), r = row(), g = {label:'中转站测试',count:2,min:70,max:90,first:90,latest:70,delta:-20,
    points:[{at:1794736700,score:90},{at:1794736800,score:70}]};
  r.quality = {protocol:{scores:[g]}};
  assert.ok(c.metrics(r).includes('70<small>/100'));
  assert.ok(c.scoreDetails(r.quality.protocol).includes('下降 20 分'));
  assert.ok(c.scoreTrend(g).includes('纵轴 0 到 100 分'));
  assert.ok(c.scoreTrend({...g,points:g.points.slice(0,1)}).includes('只有 1 次评分'));
  r.quality.protocol.scores.push({...g,latest:100});
  assert.ok(c.metrics(r).includes('多个配置，见下方分别比较'));
  assert.ok(!c.metrics(r).includes('100<small>/100'));
});

test('权限和人工排除记录不在前台明细展示，真实接口失败仍然可见', () => {
  const c = client(), r = row();
  r.excluded.manual = 1;
  r.history = [
    {at:1794736700,ended:1794736701,outcome:'configuration',cause:'http_403',duration_ms:1000,test:'中转站测试'},
    {at:1794736710,ended:1794736711,outcome:'manual',cause:'manual',exclusion_reason:'分组已失效',duration_ms:1000,test:'中转站测试'},
    {at:1794736720,ended:1794736721,outcome:'failed',cause:'http_503',duration_ms:1000,test:'中转站测试'}
  ];
  const html = c.records(r);
  assert.ok(html.includes('HTTP 503'));
  assert.ok(html.includes('最近 1 次'));
  assert.ok(!html.includes('HTTP 403'));
  assert.ok(!html.includes('不计完成率的记录'));
  assert.ok(!html.includes('人工核查标记'));
  assert.equal(r.history.length, 3);
  r.calendar = {'2026-11-09':{day:{completed:0,failed:0,unknown:0,configuration:1,manual:1}}};
  assert.ok(c.calendar(r).includes('stability-cell skipped'));
  assert.ok(!c.calendar(r).includes('stability-cell bad'));
});
