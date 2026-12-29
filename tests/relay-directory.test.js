const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function directory(search = "", publicData) {
  const context = vm.createContext({
    URL, URLSearchParams, Date, PublicData: publicData,
    location: { search },
    UI: {
      icon: () => "",
      esc: (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char])),
      shell: (_, html) => html
    },
    relayPublicDetail: (row) => "detail:" + row.id
  });
  for (const file of ["report-quality", "relay-public", "relay-directory"]) vm.runInContext(fs.readFileSync(path.join(__dirname, "../js", file + ".js"), "utf8"), context);
  return vm.runInContext("({ directory: RelayDirectory, reports: RELAY_PUBLIC })", context);
}

test("站点列表加载失败时提供重试并区分无匹配结果", () => {
  const html = directory("?q=test", {live:true,failed:true}).directory.stationsPage();
  assert.match(html, /重新加载/);
  assert.doesNotMatch(html, /没有符合条件|已登记 0 家/);
});

function artworkData() {
  const reports = Array.from({ length: 9 }, (_, i) => ({
    id: "art-" + i, domain: "station.example", stationName: "作品站", model: i % 2 ? "model-b" : "model-a",
    time: `2026-11-${i < 4 ? "09" : "10"} 12:0${i}`, artwork: { available: true, mode: i % 2 ? "svg" : "html2d", score: i * 10, checks: [] }
  }));
  reports.push({ id: "protocol", time: "2026-11-11 12:00", level: "ok" });
  reports.push({ id: "incomplete", time: "2026-11-11 12:01", artwork: { available: false } });
  return { live: true, stations: [], reports };
}

test('日报聚合保留指纹相近状态，不归入指纹相符或疑似不符',()=>{
  const item={id:'related',domain:'related.example',stationName:'近亲测试站',model:'gpt-6-astra',time:'2026-12-01 01:00',
    identity:{status:'related',reason:'known_confusion',explanation:'指纹相近'}};
  const {directory:d}=directory('',{live:true,stations:[],reports:[item]});
  const groups=d.group([item]);
  assert.equal(groups[0].identity_status,'related');
  assert.equal(d.matches(groups[0],'consistent'),false);
  assert.equal(d.matches(groups[0],'mismatch'),false);
  const badge=d.identityBadge(groups[0]);
  assert.match(badge,/指纹相近/);
  assert.doesNotMatch(badge,/class="badge ok"|class="badge warn"/);
});

test("日报和完整列表的真实站点使用独立位置标记，演示卡片不采集", () => {
  const report = { id: "r", domain: "tracking.example", stationName: "真实站点", time: "2026-11-27 10:00", model: "m", level: "ok" };
  const { directory: d } = directory("", { live: true, stations: [{ id: "station-1", domain: "tracking.example", name: "真实站点", website_url: "https://tracking.example", models: [] }], reports: [report] });
  const group = { domain: report.domain, name: report.stationName, reports: [report], level: "ok", abilityCount: 0 };
  const daily = d.stationCard(group, "2026-11-27");
  assert.match(daily, /data-relay-id="station-1" data-relay-placement="daily_card"/);
  for (const kind of ["profile", "report", "outbound"]) assert.ok(daily.includes(`data-relay-click="${kind}"`));
  assert.match(d.stationCard(group, "2026-11-27", "directory_card"), /data-relay-placement="directory_card"/);
  assert.equal(d.trafficAttrs({ ...group, reports: [{ ...report, demo: true }] }, "daily_card"), "");
});

test("作品缩略预览按完整页面等比例缩放，窗口变窄或高度受限时居中且不裁切", () => {
  let onResize;
  const frame = { style: {} };
  const viewport = { clientWidth: 400, clientHeight: 1000 / 3, querySelector: () => frame };
  const observer = { observe() {}, disconnect() { this.disconnected = true; } };
  const context = vm.createContext({
    document: { querySelectorAll: () => [viewport] },
    ResizeObserver: function(callback) { onResize = callback; return observer; }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/relay-directory.js"), "utf8"), context);
  const d = vm.runInContext("RelayDirectory", context);
  d.mountArtworkPreviews();
  assert.equal(frame.style.visibility, "visible");
  assert.match(frame.style.transform, /scale\(0\.3333333333333333\)/);
  viewport.clientWidth = 300; viewport.clientHeight = 250;
  onResize([{ target: viewport }]);
  assert.equal(frame.style.transform, "translate(0px, 0px) scale(0.25)");
  viewport.clientHeight = 200;
  onResize([{ target: viewport }]);
  assert.match(frame.style.transform, /^translate\(30px, 0px\) scale\(0\.2\)$/);
  d.mountArtworkPreviews();
  assert.equal(observer.disconnected, true);
});

test("中转站作品目录默认展示全部日期，仅完整作品入列，每页八件并使用隔离预览", () => {
  const data = artworkData();
  const html = directory("?view=artworks", data).directory.page();
  assert.match(html, /全部日期 · 9 件作品/);
  assert.equal((html.match(/<iframe /g) || []).length, 8);
  assert.match(html, /loading="lazy" sandbox="allow-scripts" referrerpolicy="no-referrer"/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /报告与分享/);
  assert.doesNotMatch(html, /reports\/(protocol|incomplete)\/artwork/);
  assert.match(html, /page=2/);
  const second = directory("?view=artworks&page=2", data).directory.page();
  assert.equal((second.match(/<iframe /g) || []).length, 1);
  const ids = [...html.matchAll(/src="[^\"]*reports\/([^/]+)\/artwork"/g)].map(m => m[1]);
  assert.ok(ids.every(id => !second.includes('src="/api/public/reports/' + id + '/artwork"')));
});

test("作品目录支持模型与站点搜索、日期和作品类型交集，翻页保留条件", () => {
  const data = artworkData();
  const html = directory("?view=artworks&q=model-a&mode=html2d&date=2026-11-10", data).directory.page();
  assert.match(html, /3 件作品/);
  assert.equal((html.match(/<iframe /g) || []).length, 3);
  assert.match(html, /value="html2d" selected/);
  assert.doesNotMatch(html, /<p>model-b/);
  assert.match(directory("?view=artworks&q=作品站", data).directory.page(), /9 件作品/);
  for (const row of data.reports) if (row.artwork?.available) row.artwork.mode = "html2d";
  const paged = directory("?view=artworks&q=作品站&mode=html2d", data).directory.page();
  assert.match(paged, /mode=html2d&amp;page=2/);
  assert.match(paged, /q=%E4%BD%9C%E5%93%81%E7%AB%99/);
});

test("作品目录处理无数据、加载失败、非法页码和恶意输入，不回退模拟作品", () => {
  const data = artworkData();
  for (const page of ["-5", "NaN", "9999999999999999999999"]) {
    assert.equal((directory("?view=artworks&page=" + page, data).directory.page().match(/<iframe /g) || []).length, 8);
  }
  assert.match(directory("?view=artworks&q=not-found", data).directory.page(), /暂无符合条件/);
  const failed = directory("?view=artworks", { live: true, failed: true, stations: [], reports: [] }).directory.page();
  assert.match(failed, /公开记录暂时无法加载/);
  assert.doesNotMatch(failed, /没有找到这份公开记录/);
  assert.doesNotMatch(failed, /<iframe /);
  data.reports[0].stationName = '<img src=x onerror="bad">';
  data.reports[0].model = '<script>bad</script>';
  const html = directory("?view=artworks&q=" + encodeURIComponent('<script>'), data).directory.page();
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>|<img src=x/);
});

test("后台排序先于最近检测时间生效，首页、日报和分页目录一致且不改变报告顺序", () => {
  const stations = Array.from({ length: 8 }, (_, i) => ({ domain: `station-${i}.example`, name: `站点${i}`, models: ["m"], order: 0 }));
  stations[0].order = 20;
  stations[6].order = -10;
  stations[7].order = -20;
  const reports = stations.slice(0, 7).map((site, i) => ({ id: `report-${i}`, domain: site.domain, stationName: site.name, time: `2026-11-09 1${6-i}:00`, model: "m", level: "ok", title: "未见掺水" }));
  const data = { live: true, stations, reports };
  const { directory: d } = directory("?date=2026-11-09", data);
  d.today = () => "2026-11-09";
  const listing = d.stationsPage();
  const cards = listing.split('class="relay-station-grid"')[1].split('</section>')[0];
  assert.ok(cards.indexOf("站点7") < cards.indexOf("站点6"), "未测站点也能排在最前");
  assert.ok(cards.indexOf("站点6") < cards.indexOf("站点1"));
  assert.doesNotMatch(cards, /站点0/);
  const second = directory("?date=2026-11-09&page=2", data).directory.stationsPage();
  assert.match(second, /站点0/);
  assert.equal(d.rows()[0].id, "report-0", "报告仍按检测时间排列");
  for (const html of [d.overview().split('class="home-watch-reports"')[1], d.page().split('class="relay-station-grid"')[1].split('</section>')[0]]) {
    assert.ok(html.indexOf("站点6") < html.indexOf("站点1"));
    assert.doesNotMatch(html, /站点0/);
  }
  const filtered = directory("?date=2026-11-09&category=ok", data).directory.stationsPage();
  const filteredCards = filtered.split('class="relay-station-grid"')[1].split('</section>')[0];
  assert.doesNotMatch(filteredCards, /站点7/);
  assert.ok(filteredCards.indexOf("站点6") < filteredCards.indexOf("站点1"));
});

test("旧站点默认排序为零，同序号仍按最近检测排序，空报告安全处理", () => {
  const data = { live: true, stations: [{ domain: "a.example" }, { domain: "b.example", order: 0 }], reports: [] };
  const { directory: d } = directory("", data);
  const a = { domain: "a.example", reports: [{ time: "2026-11-09 09:00" }] };
  const b = { domain: "b.example", reports: [{ time: "2026-11-09 10:00" }] };
  assert.ok(d.compareStations(a, b) > 0);
  assert.ok(d.compareStations(a, { domain: "c.example", reports: [] }) < 0);
  data.stations[0].order = -1;
  assert.ok(d.compareStations(a, b) < 0);
});

test("站点简介按 Unicode 字符截取 100 字，短文直接显示，长文可展开且安全转义", () => {
  const { directory: d } = directory();
  assert.equal(d.stationIntro("  "), "");
  assert.doesNotMatch(d.stationIntro("简".repeat(100)), /<details/);
  const intro = "🌟".repeat(100) + '<img src=x onerror="bad()">更多简介';
  const html = d.stationIntro(intro);
  assert.match(html, /<details class="relay-station-intro-more">/);
  const preview = /class="relay-station-intro-preview">([^<]*)<\/span>/.exec(html)[1];
  assert.equal(preview, "🌟".repeat(100) + "…");
  assert.match(html, /展开全文/);
  assert.match(html, /收起简介/);
  assert.match(html, /&lt;img src=x onerror=&quot;bad\(\)&quot;&gt;更多简介/);
  assert.doesNotMatch(html, /<img src=x/);
});

test("有报告和未测站点都在站名旁展示访问按钮及后台简介", () => {
  const site = { domain: "profile.example", name: "档案站", website_url: "https://profile.example/join", description: "来自后台的站点简介", models: [] };
  const { directory: d } = directory("", { live: true, stations: [site], reports: [] });
  const report = { id: "profile-report", domain: site.domain, stationName: "历史名称", time: "2026-11-09 12:00", model: "test", level: "ok", title: "未见掺水" };
  for (const rows of [[], [report]]) {
    const html = d.stationPage(rows, site.domain, "2026-11-09");
    assert.match(html, /class="relay-station-title-row"><h1>档案站<\/h1><a class="relay-station-visit relay-station-visit-button"/);
    assert.match(html, /href="https:\/\/profile.example\/join\?utm_source=modeltool\.cn" target="_blank" rel="noopener noreferrer"/);
    assert.match(html, /站点简介/);
    assert.match(html, /来自后台的站点简介/);
    assert.doesNotMatch(html, /class="entry-actions"/);
  }
});

test("同站多报告按完整域名去重，能力与协议分别分类", () => {
  const { directory: d, reports } = directory();
  const rows = reports.filter((row) => d.day(row) === "2026-11-08");
  const groups = d.group(rows);
  assert.equal(rows.length, 20);
  assert.equal(groups.length, 9);
  assert.equal(groups.filter((group) => d.matches(group, "degraded")).length, 4);
  for (const level of ["bad", "warn", "ok"]) assert.equal(groups.filter((group) => d.matches(group, level)).length, 3);
  const cloud = groups.find((group) => group.domain === "gateway.cloudbridge.example");
  assert.equal(cloud.reports.length, 3);
  assert.equal(cloud.level, "warn", "同站存在正常报告也不能覆盖更严重的结论");
});

test("作品与原版非协议测试不覆盖既有协议结论，未测能力不计入降智统计", () => {
  const { directory: d } = directory();
  const group = d.group([
    { domain: "relay.example", time: "2026-11-09 12:00", kind: "pelican", level: "unknown", artwork: { score: 0 } },
    { domain: "relay.example", time: "2026-11-09 12:10", kind: "site_trace", level: "unknown", protocol_tested: false },
    { domain: "relay.example", time: "2026-11-09 12:20", kind: "site_pelican", level: "unknown", protocol_tested: false },
    { domain: "relay.example", time: "2026-11-09 11:00", kind: "protocol", level: "ok" }
  ])[0];
  assert.equal(group.level, "ok");
  assert.equal(group.abilityCount, 0);
  assert.equal(group.degraded, false);
  assert.equal(d.group([group.reports[0]])[0].level, "unknown");
});

test("协议通过不等于没有掺水，指纹线索独立汇总和筛选", () => {
  const { directory: d } = directory();
  const rows = [{domain:'a.example', model:'m', level:'ok', time:'2026-11-24 12:00'},
    {domain:'a.example', model:'m', kind:'site_candy', protocol_tested:false, ability:{score:100,level:'normal'}},
    {domain:'a.example', model:'m', kind:'site_trace', protocol_tested:false, sections:[{
      kind:'trace', known:true, claimed:'m', prediction:'other', used_outputs:3, probability:.95,
      results:[{probability:.95},{probability:.03}]
    }]}];
  const group = d.group(rows)[0];
  assert.equal(group.level, 'ok');
  assert.equal(group.identity_status, 'mismatch');
  assert.equal(d.matches(group, 'mismatch'), true);
  assert.equal(d.matches(group, 'consistent'), false);
  assert.match(d.identityBadge(group), /指纹更接近其他型号/);
  assert.doesNotMatch(d.badge(group.level), /未见掺水/);
  assert.match(d.identityBadge(rows[0]), /未测指纹/);
});

test("首页观察面板每站只取当天最新报告，保留统计与演示标识", () => {
  const { directory: d } = directory();
  d.today = () => "2026-11-08";
  const html = d.overview();
  assert.equal((html.match(/class="home-watch-report"/g) || []).length, 3);
  assert.match(html, /id=demo-caution-retest/);
  assert.match(html, /id=demo-alert-retest/);
  assert.doesNotMatch(html, /id=demo-clear-yesterday/);
  assert.equal((html.match(/class="relay-bar-row/g) || []).length, 4);
  assert.match(html, /演示数据/);
  d.today = () => "2026-11-01";
  assert.match(d.overview(), /今天还没有公开报告/);
});

test("没有能力测试不视为正常或降智，未知协议不进入未见掺水", () => {
  const { directory: d } = directory();
  const group = d.group([
    { domain: "API.EXAMPLE", level: "ok", time: "2026-11-08 10:00" },
    { domain: "api.example", level: "unknown", time: "2026-11-08 12:00" }
  ])[0];
  assert.equal(group.domain, "api.example");
  assert.equal(group.level, "unknown");
  assert.equal(group.degraded, false);
  assert.equal(group.abilityCount, 0);
  assert.match(d.abilityBadge({ level: "bad" }), /未测能力/);
});

test("切换日期只显示当天报告，日期无数据有空状态", () => {
  const { directory: d } = directory("?date=2026-11-07");
  const html = d.page();
  assert.match(html, /3 家中转站 · 3 份报告/);
  assert.match(html, /id=demo-clear-yesterday/);
  assert.doesNotMatch(html, /id=demo-clear-noon/);
  const empty = directory("?date=2026-11-01").directory.page();
  assert.match(empty, /0 家中转站 · 0 份报告/);
  assert.match(empty, /这一天还没有公开报告/);
});

test("筛选站点分类不隐藏当天全部报告，图表和站点都可跳转", () => {
  const { directory: d } = directory("?date=2026-11-08&category=bad");
  const html = d.page();
  assert.match(html, /多项功能异常的中转站/);
  assert.equal((html.match(/class="panel relay-station-card"/g) || []).length, 3);
  assert.match(html, /id=demo-caution-gpt/);
  assert.match(html, /全部报告/);
  const chart = d.chart(d.group(d.rows().filter((row) => d.day(row) === "2026-11-08")), "2026-11-08");
  assert.match(chart, /category=degraded#relay-stations/);
  assert.match(chart, /station=gateway.cloudbridge.example/);
});

test("站点档案按日期保留多模型和历史，详情可返回同站与当天全部报告", () => {
  const { directory: d, reports } = directory("?station=gateway.cloudbridge.example&date=2026-11-08");
  const html = d.page();
  assert.match(html, /历史共 4 份 · 当日 2 个模型/);
  assert.match(html, /id=demo-caution-retest/);
  assert.match(html, /id=demo-caution-gpt/);
  assert.match(html, /date=2026-11-07/);
  const context = d.reportContext(reports.find((row) => row.id === "demo-caution"));
  assert.match(context, /同条件参考基线/);
  assert.match(context, /date=2026-11-08#daily-reports/);
  assert.match(context, /id=demo-caution-retest/);
  assert.doesNotMatch(context, /id=demo-caution"/);
  assert.equal(directory("?id=demo-caution").directory.page(), "detail:demo-caution");
});

test("非法日期与未知站点安全处理，名称与用户输入正确转义", () => {
  const { directory: d } = directory();
  assert.equal(d.validDay("2026-02-30"), false);
  assert.equal(d.validDay("2028-02-29"), true);
  assert.equal(d.validDay('<script>'), false);
  assert.match(directory("?station=unknown.example").directory.page(), /还没有这个中转站的公开报告/);
  assert.match(directory("?id=unknown").directory.page(), /没有找到这份公开记录/);
  const html = d.stationCard(d.group([{ domain: "bad.example", stationName: '<img src=x onerror=alert(1)>', level: "ok", model: "test", time: "2026-11-08 12:00", id: "bad&id" }])[0], "2026-11-08");
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  assert.match(html, /bad%26id/);
});

test("日报只预览三家并链接到独立目录，首页与站点卡片都有图标", () => {
  const { directory: d } = directory("?date=2026-11-08&category=warn");
  const html = d.page();
  assert.match(html, /stations\.html\?date=2026-11-08&category=warn/);
  assert.match(html, /查看更多中转站/);
  assert.equal((html.match(/class="relay-station-logo"/g) || []).length, 3);
  const daily = directory("?date=2026-11-08").directory.page();
  assert.equal((daily.match(/class="panel relay-station-card"/g) || []).length, 3);
  assert.match(daily, /这里展示 3 家，共 9 家/);
  assert.match(daily, /全部报告<\/h2><span>20 份/);
  d.today = () => "2026-11-08";
  const home = d.overview();
  assert.equal((home.match(/class="relay-station-logo"/g) || []).length, 3);
  assert.match(home, /stations\.html\?date=2026-11-08/);
});

test("完整目录分页覆盖九家站点，分页保留日期、搜索与分类", () => {
  const first = directory("?date=2026-11-08").directory.stationsPage();
  const second = directory("?date=2026-11-08&page=2").directory.stationsPage();
  assert.equal((first.match(/class="panel relay-station-card"/g) || []).length, 6);
  assert.equal((second.match(/class="panel relay-station-card"/g) || []).length, 3);
  assert.match(first, /显示 1–6 \/ 9 家/);
  assert.match(second, /显示 7–9 \/ 9 家/);
  assert.match(first, /page=2#station-results/);
  assert.match(second, /page=1#station-results/);
  assert.match(first, /aria-label="第 1 页"/);
  const { directory: d } = directory("?date=2026-11-08&q=example&category=ok");
  // 为筛选后的分页构造更多同类记录，确认下一页不会丢失筛选。
  const rows = d.rows();
  const base = rows.find((row) => row.level === "ok" && d.day(row) === "2026-11-08");
  d.rows = () => rows.concat(Array.from({ length: 5 }, (_, i) => ({ ...base, domain: `extra-${i}.example`, stationName: `额外 ${i}` })));
  const filtered = d.stationsPage();
  assert.match(filtered, /category=ok&q=example&page=2/);
  assert.match(filtered, /显示 1–6 \/ 8 家/);
});

test("目录支持名称与域名搜索，空结果、历史日期和非法页码安全处理", () => {
  const found = directory("?date=2026-11-08&q=clearstream").directory.stationsPage();
  assert.equal((found.match(/class="panel relay-station-card"/g) || []).length, 1);
  assert.match(found, /清流 API/);
  const name = directory("?date=2026-11-08&q=" + encodeURIComponent("星港")).directory.stationsPage();
  assert.equal((name.match(/class="panel relay-station-card"/g) || []).length, 1);
  assert.match(name, /api\.starport\.example/);
  const empty = directory("?date=2026-11-08&q=" + encodeURIComponent('<img src=x>')).directory.stationsPage();
  assert.match(empty, /没有符合条件的中转站/);
  assert.match(empty, /&lt;img src=x&gt;/);
  assert.doesNotMatch(empty, /<img src=x>/);
  assert.match(directory("?date=2026-11-07").directory.stationsPage(), /已登记 3 家 · 当日 3 家有公开报告 \/ 3 份报告/);
  assert.match(directory("?date=2026-11-08&page=999").directory.stationsPage(), /显示 7–9 \/ 9 家/);
  assert.match(directory("?date=2026-11-08&page=-1").directory.stationsPage(), /显示 1–6 \/ 9 家/);
  assert.doesNotMatch(directory().directory.stationMark({ domain: "custom.example", name: '<script>' }), /<script>/);
});
test("后台空报告不回退演示，目录仍展示已登记的未测站点", () => {
  const data = { live: true, reports: [], stations: [{ id: "real-site", domain: "new.example", name: "新站", models: ["m"], description: "", logo: "/media/logo.webp" }] };
  const { directory: d } = directory("?q=new", data);
  assert.equal(d.rows().length, 0);
  const page = d.stationsPage();
  assert.match(page, /新站/);
  assert.match(page, /未测指纹/);
  assert.doesNotMatch(page, /api\.clearstream\.example/);
  assert.match(page, /\/media\/logo.webp/);
  assert.match(d.stationPage([], "new.example", "2026-11-08"), /还没有公开报告/);
});

test("访问中转站链接与站内报告链接并存，空站点档案也可访问，清空后移除入口", () => {
  const site = {domain:"relay.example", name:"跳转站点", models:["m"], website_url:'https://console.example/register?a=1&b="quoted"'};
  const data = {live:true, stations:[site], reports:[{id:"r",domain:site.domain,stationName:site.name,time:"2026-11-09 10:00",model:"m",level:"ok",title:"已测"}]};
  const {directory:d} = directory("?date=2026-11-09",data);
  const card = d.stationCard(d.group(data.reports)[0],"2026-11-09");
  assert.match(card,/访问中转站/);
  assert.match(card,/target="_blank" rel="noopener noreferrer"/);
  assert.match(card,/a=1&amp;b=%22quoted%22&amp;utm_source=modeltool\.cn/);
  assert.match(card,/查看该中转站的全部报告/);
  assert.match(d.stationPage(data.reports,site.domain,"2026-11-09"),/访问中转站/);
  assert.match(d.stationPage([],site.domain,"2026-11-09"),/访问中转站/);
  for (const value of ["", "javascript:alert(1)", "https://user:password@example.com/"]) {
    site.website_url=value;
    assert.equal(d.stationVisit(site),"");
    assert.doesNotMatch(d.stationCard(d.group(data.reports)[0],"2026-11-09"),/访问中转站/);
  }
});

test("已测能力但没有基线时保留分数，不伪装为未测或正常", () => {
  const { directory: d } = directory();
  const row = { id: "r", domain: "measured.example", time: "2026-11-08 10:00", level: "unknown", ability: { score: 80, baseline: null, questions: 5, level: "unknown" } };
  assert.match(d.abilityBadge(row), /能力 80 分 · 未设基线/);
  const group = d.group([row])[0];
  assert.equal(group.abilityCount, 1);
  assert.equal(group.degraded, false);
  assert.match(d.reportContext(row), /未设定/);
  assert.doesNotMatch(d.reportContext(row), /这份报告没有模型能力测试/);
});


test("作品站名旁直达后台配置的网址，缺省使用站点域名并转义链接", () => {
  const data = artworkData();
  data.stations = [{ domain: "station.example", website_url: 'https://console.example/register?a=1&b="two"' }];
  const d = directory("?view=artworks", data).directory;
  const html = d.page();
  assert.match(html, /class="relay-artwork-visit" href="https:\/\/console.example\/register\?a=1&amp;b=%22two%22&amp;utm_source=modeltool\.cn"/);
  assert.match(html, /aria-label="访问中转站：作品站"/);
  assert.match(html, /title="访问中转站"><span aria-hidden="true">↗<\/span>/);
  data.stations[0].website_url = "";
  assert.match(d.page(), /class="relay-artwork-visit" href="https:\/\/station.example\/\?utm_source=modeltool\.cn"/);
  for (const url of ["javascript:alert(1)", "https://user:password@example.com", "data:text/html,test"]) {
    data.stations[0].website_url = url;
    assert.doesNotMatch(d.page(), /class="relay-artwork-visit"/);
  }
});

test("作品评分按区间突出显示，零分保留，异常分数显示未评分", () => {
  const data = artworkData();
  data.reports = [data.reports[0]];
  const d = directory("?view=artworks", data).directory;
  for (const [score, tone] of [[100, "high"], [85, "high"], [84, "medium"], [70, "medium"], [69, "low"], [0, "low"]]) {
    data.reports[0].artwork.score = score;
    const html = d.page();
    assert.match(html, new RegExp('class="relay-artwork-score score-' + tone + '"'));
    assert.ok(html.includes('<strong>' + score + '</strong>'));
    assert.match(html, /代码结构分/);
    assert.match(html, /代码结构分不代表画面质量或模型身份/);
  }
  for (const score of [null, undefined, -1, 101, NaN, Infinity, '<img src=x>']) {
    data.reports[0].artwork.score = score;
    const html = d.page();
    assert.match(html, /score-unscored/);
    assert.match(html, /<strong>—<\/strong>/);
    assert.doesNotMatch(html, /<img src=x>/);
  }
});


test("中转站来源参数保留邀请、重复参数和锚点，不重复添加来源或改写站内链接", () => {
  const site = { domain: "relay.example", name: "测试站", website_url: "https://relay.example/register?invite=a%2Bb&tag=one&tag=two#pricing" };
  const d = directory("", { live: true, stations: [site], reports: [] }).directory;
  for (const iconOnly of [false, true]) {
    for (const value of [
      "https://relay.example",
      "https://relay.example/register?invite=a%2Bb&tag=one&tag=two#pricing",
      "https://relay.example/?utm_source=old&utm_source=duplicate#join"
    ]) {
      site.website_url = value;
      const html = d.stationVisit(site, false, iconOnly);
      const href = /href="([^"]+)"/.exec(html)[1].replaceAll("&amp;", "&");
      const url = new URL(href), original = new URL(value);
      assert.deepEqual(url.searchParams.getAll("utm_source"), ["modeltool.cn"]);
      assert.equal(url.hash, original.hash);
      assert.equal(url.pathname, original.pathname);
      original.searchParams.delete("utm_source");
      url.searchParams.delete("utm_source");
      assert.deepEqual([...url.searchParams], [...original.searchParams]);
    }
  }
  assert.equal(d.url({ id: "report-1" }), "relays.html?id=report-1");
});


test("网友投票位于作品卡片的站名右侧，不再插入底部操作区", () => {
  const html = directory("?view=artworks", artworkData()).directory.page();
  const card = html.slice(html.indexOf('<article class="panel relay-artwork-card">'));
  const headerStart = card.indexOf('class="relay-artwork-header"');
  const votes = card.indexOf('data-artwork-votes=');
  const score = card.indexOf('class="relay-artwork-score');
  assert.ok(headerStart < votes && votes < score);
  assert.match(card, /class="artwork-vote-real" disabled>判真/);
  assert.match(card, /class="artwork-vote-fake" disabled>判假/);
  assert.match(card, /网友判定，仅供参考，不代表模型身份认证/);
});
