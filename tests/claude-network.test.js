const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync("js/claude-network.js","utf8");

function detector(globals={}) {
  const saved=[];
  const context=vm.createContext({URL,AbortController,Intl,Date,Promise,Set,setTimeout,clearTimeout,module:{exports:{}},localStorage:{getItem:()=>null,setItem:(...args)=>saved.push(args)},...globals});
  vm.runInContext(fs.readFileSync("js/claude-risk.js","utf8"),context);
  vm.runInContext(source,context);
  return {api:context.module.exports,saved};
}
const environment={timezone:"Asia/Tokyo",language:"zh-CN",offsetMinutes:540,secure:true};
function fixture({split=false,blocked=false}={}) {
  const calls=[];
  const fetcher=async(url,options)=>{
    calls.push({url,options});
    if(blocked) throw new TypeError("Failed to fetch");
    if(url.startsWith("/api/network/lookup?")) { const address=new URL(url,"http://localhost").searchParams.get("ip"); return {ok:true,json:async()=>({ip:address,source:"ipapi.is",geo:{country:"JP",city:"Tokyo",region:"Tokyo",timezone:"Asia/Tokyo"},network:{asOrg:"Example <img src=x onerror=1>",asn:"15169",heuristicType:"unknown",intel:{source:"fixture",isDatacenter:false,isProxy:false,isVpn:false,isTor:false,isAbuser:false,companyType:"isp",asnType:"isp"}}})}; }
    if(url==="/api/network/ping")return {ok:true,json:async()=>({ok:true})};
    if(url.includes("myip.ipip.net"))return {ok:true,json:async()=>({ret:"ok",data:{ip:"8.8.8.8",location:["中国","测试地区","测试运营商"]}})};

    if(url.includes("api6.ipify"))return {ok:true,json:async()=>({ip:"2001:4860:4860::8888"})};
    if(url.includes("api4.ipify"))return {ok:true,json:async()=>({ip:"8.8.8.8"})};
    if(url.includes("ipapi.co"))return {ok:true,json:async()=>({ip:split?"1.1.1.1":"8.8.8.8",country_code:"JP",country_name:"Japan",region:"Tokyo",org:"Example <img src=x onerror=1>",asn:"AS15169",timezone:"Asia/Tokyo"})};
    if(url.includes("cdn-cgi/trace"))return {ok:true,text:async()=>`ip=${split?"1.1.1.1":"8.8.8.8"}\nloc=JP\ncolo=NRT\nwarp=off`};
    if(url.includes("edns.ip-api"))return {ok:true,json:async()=>({dns:{ip:"9.9.9.9",geo:"Japan - Test resolver"},edns:{ip:""}})};
    return {ok:false,type:"opaque",status:0};
  };
  return {calls,fetcher};
}
function fakeRTC(address="8.8.8.8",{silent=false}={}) {
  const connections=[];
  const factory=()=>{
    const pc={closed:false,createDataChannel(){},async createOffer(){return {};},async setLocalDescription(){if(silent)return;queueMicrotask(()=>{pc.onicecandidate?.({candidate:{candidate:`candidate:1 1 udp 1 ${address} 1234 typ srflx`}});pc.onicecandidate?.({candidate:null});});},close(){this.closed=true;}};
    connections.push(pc);return pc;
  };
  return {factory,connections};
}

test("未开始检测时不发送请求，初始状态无法导出或复制；IP 校验拒绝错误地址",()=>{
  const {api}=detector();
  assert.equal(api.state.startedAt,null);
  assert.match(api.content(),/data-cn="export" disabled/);
  assert.match(api.content(),/data-cn="prompt" disabled/);
  assert.equal(api.ip("999.1.2.3"),"");
  assert.equal(api.ip("001.1.2.3"),"");
  assert.equal(api.ip("text<script>"),"");
  assert.equal(api.publicIP("192.168.1.1"),false);
  assert.equal(api.publicIP("fe80::1"),false);
  assert.equal(api.publicIP("::1"),false);
  assert.equal(api.publicIP("2001:4860:4860::8888"),true);
});

test("十组真实请求分组完成，端点不透明响应不当作 HTTP 成功，未知项不打安全满分",async()=>{
  const {api,saved}=detector(),net=fixture(),rtc=fakeRTC();
  const report=await api.run({fetcher:net.fetcher,rtcFactory:rtc.factory,environment});
  assert.equal(api.analyze().completed,10);
  assert.equal(api.analyze().warnings,0);
  assert.equal(api.state.probes.anthropic.data.results.every(r=>r.connected&&r.status===null&&!r.observable),true);
  assert.equal(api.analyze().findings.find(r=>r.id==="dns").status,"note");
  assert.equal(api.analyze().findings.find(r=>r.id==="reputation").status,"unknown");
  assert.ok(api.analyze().unknown>=1);
  assert.ok(net.calls.length<=24);
  assert.ok(net.calls.every(({options:o})=>o.credentials==="omit"&&o.referrerPolicy==="no-referrer"&&!o.headers&&!o.body));
  assert.equal(rtc.connections[0].closed,true);
  assert.equal(report.masked,true);
  assert.equal(saved.length,1);
  assert.doesNotMatch(JSON.stringify(saved),/8\.8\.8\.8|2001:4860|Japan|timezone/);
});

test("慢采样、情报和端点未完成时，已获取的出口、DNS、UDP 与单个端点立即刷新且保持脱敏",async()=>{
  const host={innerHTML:""};
  const {api}=detector({document:{getElementById:id=>id==="claude-network-content"?host:null}}),net=fixture(),rtc=fakeRTC();
  let releaseSample,releaseIntel,releaseEndpoint;
  const sampleGate=new Promise(resolve=>{releaseSample=resolve;}),intelGate=new Promise(resolve=>{releaseIntel=resolve;}),endpointGate=new Promise(resolve=>{releaseEndpoint=resolve;});
  const fetcher=async(url,options)=>{
    if(url.includes("api4.ipify")&&url.endsWith("-1"))await sampleGate;
    if(url.startsWith("/api/network/lookup"))await intelGate;
    if(url.includes("platform.claude.com")||url.includes("www.baidu.com"))await endpointGate;
    return net.fetcher(url,options);
  };
  const running=api.run({fetcher,rtcFactory:rtc.factory,environment});
  try {
    await new Promise(setImmediate);
    assert.equal(api.state.running,true);
    assert.equal(api.state.probes.ipv4.status,"running");
    assert.equal(api.state.probes.ipv4.data.samples.length,1);
    assert.equal(api.state.probes.dns.status,"running");
    assert.equal(api.state.probes.webrtc.status,"running");
    assert.equal(api.currentReport().mainIP,"8.8.8.8");
    assert.match(host.innerHTML,/<span>海外 \/ 主出口<\/span><strong>8\.8\.\*\.\*<\/strong>/);
    assert.match(host.innerHTML,/<dt>DNS 出口<\/dt><dd>9\.9\.\*\.\*<\/dd>/);
    assert.match(host.innerHTML,/<dt>UDP 出口<\/dt><dd>8\.8\.\*\.\*<\/dd>/);
    assert.match(host.innerHTML,/<dt>系统时区<\/dt><dd>Asia\/Tokyo<\/dd>/);
    assert.match(host.innerHTML,/<strong>api\.anthropic\.com<\/strong>[\s\S]*?连接完成/);
    assert.equal(api.currentReport().endpoints.length,2);
    assert.equal(api.currentReport().routing.endpoints.length,2);
    assert.match(host.innerHTML,/实时估分/);
    assert.match(host.innerHTML,/data-cn="share" disabled/);
    assert.match(host.innerHTML,/data-cn="prompt" disabled/);
    assert.doesNotMatch(host.innerHTML,/8\.8\.8\.8|9\.9\.9\.9|2001:4860:4860::8888/);
    releaseSample();
    await new Promise(setImmediate);
    assert.equal(api.state.probes.ipv4.status,"ok");
    releaseIntel();
    await new Promise(setImmediate);
    assert.equal(api.state.running,true);
    assert.equal(api.state.probes.geo.status,"ok");
    assert.match(host.innerHTML,/JP · Tokyo · AS15169/);
    assert.match(host.innerHTML,/住宅家宽 \/ ISP/);
    assert.match(host.innerHTML,/地区一致/);
    assert.match(host.innerHTML,/25\/25/);
  } finally {
    releaseSample();releaseIntel();releaseEndpoint();await running;
  }
  assert.equal(api.state.running,false);
  assert.doesNotMatch(host.innerHTML,/实时估分|结果持续更新/);
  assert.doesNotMatch(host.innerHTML,/data-cn="share" disabled/);
});

test("取消保留实时结果，迟到的分项更新不能覆盖下一轮报告",async()=>{
  const {api}=detector(),net=fixture(),rtc=fakeRTC();
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const fetcher=async(url,options)=>{
    if(url.startsWith("/api/network/lookup"))await gate;
    return net.fetcher(url,options);
  };
  const first=api.run({fetcher,rtcFactory:rtc.factory,environment});
  await new Promise(setImmediate);
  api.cancel();
  assert.equal(api.state.probes.dns.status,"cancelled");
  assert.equal(api.currentReport().dns.resolver,"9.9.9.9");
  assert.match(api.content(),/9\.9\.\*\.\*/);
  const nextRTC=fakeRTC();
  await api.run({fetcher:net.fetcher,rtcFactory:nextRTC.factory,environment});
  const final=JSON.stringify(api.safeReport());
  release();await first;
  assert.equal(JSON.stringify(api.safeReport()),final);
});

test("同族多出口和不同 UDP 出口给出需核对线索，时区差异只作参考",async()=>{
  const {api}=detector(),net=fixture({split:true}),rtc=fakeRTC("9.9.9.9");
  await api.run({fetcher:net.fetcher,rtcFactory:rtc.factory,environment:{...environment,timezone:"Europe/London"}});
  const items=api.analyze().findings;
  assert.equal(items.find(r=>r.id==="route").status,"warn");
  assert.equal(items.find(r=>r.id==="webrtc").status,"warn");
  assert.equal(items.find(r=>r.id==="environment").status,"note");
  assert.match(items.find(r=>r.id==="route").detail,/不等于泄露/);
});

test("显示完整 IP 只影响当前页面；导出、提示词、历史与默认 DOM 均脱敏并转义外部数据",async()=>{
  const {api}=detector(),net=fixture(),rtc=fakeRTC();
  await api.run({fetcher:net.fetcher,rtcFactory:rtc.factory,environment});
  assert.doesNotMatch(api.content(),/8\.8\.8\.8|2001:4860:4860::8888|<img src=x/);
  assert.match(api.content(),/&lt;img src=x onerror=1&gt;/);
  api.state.showIP=true;
  assert.match(api.content(),/8\.8\.8\.8/);
  assert.doesNotMatch(JSON.stringify(api.safeReport()),/8\.8\.8\.8|2001:4860:4860::8888/);
  assert.doesNotMatch(api.repairPrompt(),/8\.8\.8\.8|2001:4860:4860::8888/);
  assert.equal(api.maskIP("2001:4860:4860::8888"),"2001:4860:*:*");
  assert.equal(api.redact("IPv6 [2001:4860:4860::8888] and 8.8.8.8"),"IPv6 [2001:4860:*:*] and 8.8.*.*");
});

test("超时或 CORS 拒绝保留为未知，无 STUN 候选不能推断无泄露",async()=>{
  const {api}=detector(),net=fixture({blocked:true}),rtc=fakeRTC("",{silent:true});
  await api.run({fetcher:net.fetcher,rtcFactory:rtc.factory,environment,rtcTimeout:10});
  assert.equal(api.state.running,false);
  assert.equal(api.state.probes.ipv4.status,"error");
  assert.equal(api.analyze().findings.find(r=>r.id==="webrtc").status,"unknown");
  assert.equal(api.analyze().findings.find(r=>r.id==="region").status,"unknown");
  assert.equal(api.analyze().findings.find(r=>r.id==="endpoints").status,"warn");
  assert.equal(rtc.connections[0].closed,true);
});

test("取消会中止请求并关闭 RTC，迟到结果不能覆盖下一次检测",async()=>{
  const {api}=detector(),rtc=fakeRTC("",{silent:true});
  let aborted=0;
  const fetcher=(_,options)=>new Promise((resolve,reject)=>options.signal.addEventListener("abort",()=>{aborted++;const e=new Error("aborted");e.name="AbortError";reject(e);},{once:true}));
  const first=api.run({fetcher,rtcFactory:rtc.factory,environment});
  await new Promise(setImmediate);
  api.cancel();
  assert.equal(api.state.running,false);
  assert.equal(api.state.probes.ipv4.status,"cancelled");
  const net=fixture(),nextRTC=fakeRTC();
  await api.run({fetcher:net.fetcher,rtcFactory:nextRTC.factory,environment});
  await first;
  assert.ok(aborted>=6);
  assert.equal(rtc.connections[0].closed,true);
  assert.equal(api.state.probes.ipv4.status,"ok");
  assert.equal(api.state.probes.ipv4.data.samples[0],"8.8.8.8");
});

test("每项超时会真正 abort，非法归属与 trace 响应不进入报告",async()=>{
  const {api}=detector();
  let aborted=false;
  await assert.rejects(api.request("https://api4.ipify.org?format=json",{timeout:10,fetcher:(_,o)=>new Promise((resolve,reject)=>o.signal.addEventListener("abort",()=>{aborted=true;reject(new Error("timeout"));}))}));
  assert.equal(aborted,true);
  assert.throws(()=>api.geoData({ip:"127.0.0.1"}));
  assert.throws(()=>api.traceData("ip=not-an-ip"));
});

test("归属服务失败后用国家来源降级，不虚构 ISP 或 ASN；一次采样失败仍保留有效出口",async()=>{
  const {api}=detector(),net=fixture(),rtc=fakeRTC();
  let samples=0;
  const fetcher=async(url,options)=>{
    if(url.includes("ipapi.co")||url.startsWith("/api/network/lookup"))throw new TypeError("Failed to fetch");
    if(url.includes("api.country.is"))return {ok:true,json:async()=>({ip:"8.8.8.8",country:"JP"})};
    if(url.includes("api4.ipify")&&samples++===0)throw new TypeError("temporary error");
    return net.fetcher(url,options);
  };
  await api.run({fetcher,rtcFactory:rtc.factory,environment});
  assert.equal(api.state.probes.geo.data.source,"country.is");
  assert.equal(api.state.probes.geo.data.country,"JP");
  assert.equal(api.state.probes.geo.data.asn,"");
  assert.equal(api.state.probes.geo.data.org,"");
  assert.equal(api.state.probes.ipv4.data.samples.length,1);
  assert.equal(api.state.probes.ipv4.data.failures,1);
  assert.equal(api.analyze().findings.find(r=>r.id==="region").status,"ok");
});

test("DNS 解析器和 HTTP 地址不同不误报泄露，跨区观测仅提示核对，EDNS 网段始终脱敏",async()=>{
  const {api}=detector(),net=fixture(),rtc=fakeRTC();
  const fetcher=(url,options)=>url.includes("/api/network/lookup?ip=9.9.9.9")?Promise.resolve({ok:true,json:async()=>({ip:"9.9.9.9",geo:{country:"CN"},network:{asOrg:"DNS test"}})}):url.includes("edns.ip-api")?Promise.resolve({ok:true,json:async()=>({dns:{ip:"9.9.9.9",geo:"China - Test resolver"},edns:{ip:"1.1.1.0/24",geo:"China"}})}):net.fetcher(url,options);
  await api.run({fetcher,rtcFactory:rtc.factory,environment});
  const finding=api.analyze().findings.find(r=>r.id==="dns");
  assert.equal(finding.status,"warn");
  assert.match(finding.detail,/需要核对跨区解析/);
  assert.doesNotMatch(JSON.stringify(api.safeReport()),/9\.9\.9\.9|1\.1\.1\.0/);
  assert.match(JSON.stringify(api.safeReport()),/1\.1\.\*\.\*\/24/);
  assert.throws(()=>api.dnsData({dns:{ip:"127.0.0.1"}}));
});

test("IPv4 与 IPv6 不能互作一致性样本",()=>{
  const {api}=detector();
  api.state.probes.ipv4={status:"ok",data:{samples:["8.8.8.8","8.8.8.8"]}};
  api.state.probes.geo={status:"ok",data:{ip:"2001:4860:4860::8888",country:"US"}};
  assert.equal(api.analyze().findings.find(r=>r.id==="route").status,"unknown");
});
