const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

function client() {
  const events = [], copies = [], requests = [];
  const c = vm.createContext({
    URL, URLSearchParams, AbortSignal, TextEncoder,
    location: {origin: "https://local.example", search: "", hash: "", href: "https://local.example/trace.html"},
    navigator: {clipboard: {writeText: async url => copies.push(url)}},
    document: {getElementById: () => null, createElement: () => ({select(){}, remove(){}}),
      body: {appendChild(){}}, execCommand: () => false},
    window: {prompt(){}}, UI: {siteIsLocal: () => false, toast(){}},
    DATA: {models: [{id:"gemini-helium", name:"Gemini Helium"}]},
    fetch: async (path, opts) => {
      if (path === "/api/public/share-stats") {
        events.push(JSON.parse(opts.body));
        return {ok:true};
      }
      requests.push(path);
      return {ok:true, json:async () => ({code:"1234567890abcd", expires:Date.now()/1000+500})};
    }
  });
  for (const name of ["share-stats", "poster", "qr", "trace-share"]) {
    vm.runInContext(fs.readFileSync("js/"+name+".js","utf8"),c);
  }
  return {c, events, copies, requests, ...vm.runInContext("({ShareStats, Poster, TraceShare})",c)};
}

test("重复复制复用短链，二维码独立标记，手动复制不冒充成功",async () => {
  const {c, TraceShare, Poster, copies, requests, events} = client();
  const report = {kind:"trend",points:[]};
  await TraceShare.share(report,false);
  await TraceShare.share(report,false);
  assert.equal(requests.length,1);
  assert.equal(copies[0],copies[1]);
  assert.equal(Poster.qrTarget({...report,shortUrl:copies[0]}).link,copies[0]+"?qr=1");
  assert.equal(events.length,2);
  assert.deepEqual(events[0],{kind:"trend",metric:"copy",code:"1234567890abcd"});
  c.navigator.clipboard.writeText = async () => {throw Error("permission denied");};
  await TraceShare.share(report,false);
  await Poster.copy({kind:"public-report",id:"abc"});
  assert.equal(events.length,2);
  c.document.execCommand = () => true;
  await Poster.copy({kind:"public-report",id:"abc"});
  assert.equal(events.length,3);
});

test("公开报告仅计带来源的访问，刷新组件不会重复上报，统计不上传自填内容",async () => {
  const {c, Poster, ShareStats, events, copies} = client();
  const report = Poster.live = {kind:"public-report",id:"abc",modelName:"custom-private",raw:"private",apiKey:"private"};
  ShareStats.opened("relays");
  assert.equal(events.length,0);
  await Poster.copy(report);
  assert.equal(new URL(copies[0]).hash,"#via=link");
  c.location.hash = new URL(Poster.qrTarget(report).link).hash;
  ShareStats.opened("relays");
  ShareStats.opened("relays");
  ShareStats.track("poster",{...report,modelName:"Gemini Helium"});
  assert.deepEqual(events,[{kind:"public",metric:"copy"},{kind:"public",metric:"qr_view"},
    {kind:"public",metric:"poster",model:"gemini-helium"}]);
});

test("长链接保留报告内容，指纹短链访问不在浏览器重复统计",() => {
  const {c, ShareStats, Poster, events} = client();
  Poster.live = {kind:"task",shared:true};
  const link = "https://local.example/result.html#r=example";
  assert.equal(ShareStats.target(link,Poster.live,false),link);
  c.location.hash = new URL(ShareStats.target(link,Poster.live,true)).hash;
  assert.equal(c.location.hash,"#r=example&via=qr");
  ShareStats.opened("traceHistory");
  assert.equal(events.length,0);
  ShareStats.opened("result");
  assert.deepEqual(events,[{kind:"report",metric:"qr_view"}]);
});

test("分享统计失联时仍可正常复制",async () => {
  const {c, Poster, copies} = client();
  c.fetch = async () => { throw Error("offline"); };
  await Poster.copy({kind:"public-report",id:"abc"});
  assert.equal(copies.length,1);
});
