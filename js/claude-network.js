/* Browser-side Claude network diagnostics. No account, API key or server-side IP probe. */
const ClaudeNetwork = (() => {
  const definitions = [
    ["ipv4", "IPv4 出口与采样"], ["ipv6", "IPv6 出口"], ["geo", "IP 归属信息"],
    ["edge", "Cloudflare 路径"], ["dns", "DNS 出口观测"], ["webrtc", "WebRTC UDP"],
    ["environment", "浏览器环境"], ["anthropic", "Claude 官方端点"], ["domestic", "国内直连出口"], ["routing", "分流延迟探针"]
  ];
  // Anthropic Supported Regions Policy, checked 2026-12-03. IP location alone does not establish eligibility.
  const supported = new Set("AL DZ AD AO AG AR AM AU AT AZ BS BH BD BB BE BZ BJ BT BO BA BW BR BN BG BF BI CV KH CM CA CF TD CL CO KM CG CD CR CI HR CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FJ FI FR GA GM GE DE GH GR GD GT GN GW GY HT HN HU IS IN ID IQ IE IL IT JM JP JO KZ KE KI KW KG LA LV LB LS LR LY LI LT LU MG MW MY MV ML MT MH MR MU MX FM MD MC MN ME MA MZ NA NR NP NL NZ NI NE NG MK NO OM PK PW PS PA PG PY PE PH PL PT QA RO RW KN LC VC WS SM ST SA SN RS SC SL SG SK SI SO SB ZA KR SS ES LK SD SR SE CH TW TJ TZ TH TL TG TO TT TN TR TM TV UG UA AE GB US UY UZ VU VA VN ZM ZW".split(" "));
  const territories = {AS:"US",GU:"US",MP:"US",PR:"US",UM:"US",VI:"US",AI:"GB",BM:"GB",IO:"GB",KY:"GB",FK:"GB",GI:"GB",MS:"GB",PN:"GB",SH:"GB",TC:"GB",VG:"GB",GF:"FR",GP:"FR",MQ:"FR",RE:"FR",YT:"FR",BL:"FR",MF:"FR",PM:"FR",TF:"FR",WF:"FR",PF:"FR",NC:"FR",AX:"FI",FO:"DK",GL:"DK",AW:"NL",CW:"NL",SX:"NL",BQ:"NL",CK:"NZ",NU:"NZ",TK:"NZ",CC:"AU",CX:"AU",HM:"AU",NF:"AU",BV:"NO",SJ:"NO"};
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const text = (value, max = 180) => typeof value === "string" ? value.slice(0, max) : "";
  const blank = () => ({ running:false, startedAt:null, completedAt:null, showIP:false, imported:null, exitHistory:null, probes:Object.fromEntries(definitions.map(([id])=>[id,{status:"pending",data:null,elapsedMs:0}])) });
  let state = blank(), generation = 0, controller = null;

  function ip(value) {
    if (typeof value !== "string" || value.length > 64) return "";
    const clean = value.trim();
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(clean)) return clean.split(".").every(p=>Number(p)<=255 && String(Number(p))===p) ? clean : "";
    if (!clean.includes(":") || /[^0-9a-f:.]/i.test(clean)) return "";
    try { return new URL(`http://[${clean}]/`).hostname.slice(1,-1).toLowerCase(); } catch (_) { return ""; }
  }
  function publicIP(value) {
    const clean = ip(value);
    if (!clean) return false;
    if (clean.includes(":")) return /^[23][0-9a-f]{0,3}:/.test(clean) && !clean.startsWith("2001:db8:");
    const [a,b,c] = clean.split(".").map(Number);
    return !(a===0 || a===10 || a===127 || a>=224 || a===169&&b===254 || a===172&&b>=16&&b<=31 || a===192&&b===168 || a===100&&b>=64&&b<=127 || a===192&&b===0 || a===198&&(b===18||b===19||b===51&&c===100) || a===203&&b===0&&c===113);
  }
  function maskIP(value) {
    const clean = ip(value);
    if (!clean) return "—";
    return clean.includes(":") ? clean.split(":").filter(Boolean).slice(0,2).join(":")+":*:*" : clean.split(".").slice(0,2).join(".")+".*.*";
  }
  function redact(value) {
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,redact(v)]));
    if (typeof value !== "string") return value;
    return value.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, s=>ip(s)?maskIP(s):s)
      .replace(/(?:[0-9a-f]{0,4}:){2,}[0-9a-f:.]{0,39}/gi,s=>ip(s)?maskIP(s):s);
  }
  function abortError() { const error = new Error("检测已取消"); error.name="AbortError"; return error; }
  function environment() {
    const language=typeof navigator!=="undefined"?text(navigator.language,40):"";
    const languages=typeof navigator!=="undefined"?Array.from(navigator.languages||[language]).slice(0,8):[language];
    const ua=typeof navigator!=="undefined"?navigator.userAgent||"":"";
    const fonts=[];
    try {
      const ctx=document.createElement("canvas").getContext("2d"),sample="mmmmmmmmmmlli中文测试123";
      if(ctx) {
        const base=Object.fromEntries(["monospace","sans-serif","serif"].map(font=>{ctx.font=`72px ${font}`;return [font,ctx.measureText(sample).width];}));
        for(const name of ["PingFang SC","Microsoft YaHei","SimHei","Hiragino Sans GB","STHeiti","Noto Sans CJK SC","Source Han Sans SC"])if(Object.keys(base).some(font=>{ctx.font=`72px "${name}",${font}`;return ctx.measureText(sample).width!==base[font];}))fonts.push(name);
      }
    } catch(_) {}
    return {timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||"Unknown",language,languages,offsetMinutes:-new Date().getTimezoneOffset(),timezoneOffsetMin:new Date().getTimezoneOffset(),hasChineseLanguage:languages.some(l=>/^zh(-|_|$)/i.test(l)),detectedChineseFonts:fonts,webViewApp:/MicroMessenger/i.test(ua)?"微信 WebView":/QQ\//i.test(ua)?"QQ WebView":/AlipayClient/i.test(ua)?"Alipay WebView":/DingTalk/i.test(ua)?"DingTalk WebView":/Weibo/i.test(ua)?"Weibo WebView":null,webdriver:typeof navigator!=="undefined"&&navigator.webdriver===true,secure:typeof isSecureContext!=="undefined"&&isSecureContext};
  }
  async function request(url, {fetcher=fetch,signal,timeout=8000,opaque=false} = {}) {
    const abort = new AbortController();
    const stop = () => abort.abort();
    if (signal?.aborted) throw abortError();
    signal?.addEventListener("abort",stop,{once:true});
    const timer = setTimeout(stop,timeout);
    try {
      const response = await fetcher(url,{method:"GET",mode:opaque?"no-cors":"cors",credentials:"omit",referrerPolicy:"no-referrer",cache:"no-store",signal:abort.signal});
      if (opaque) return {observable:response.type!=="opaque",status:response.type==="opaque"?null:response.status};
      if (!response.ok) throw new Error(`服务返回 HTTP ${response.status}`);
      return await (url.includes("/cdn-cgi/trace")?response.text():response.json());
    } finally { clearTimeout(timer); signal?.removeEventListener("abort",stop); }
  }
  async function rtc({signal,timeout=6000,rtcFactory,onProgress} = {}) {
    const Factory = rtcFactory || (typeof RTCPeerConnection!=="undefined" ? config=>new RTCPeerConnection(config) : null);
    if (!Factory) return {supported:false,addresses:[],localCandidates:0,mdnsCandidates:0,errors:0};
    const pc = Factory({iceServers:[{urls:"stun:stun.cloudflare.com:3478"},{urls:"stun:stun.l.google.com:19302"}],iceTransportPolicy:"all"});
    const addresses = new Set();
    let localCandidates=0,mdnsCandidates=0,errors=0,timer,onAbort;
    try {
      await new Promise((resolve,reject)=>{
        onAbort=()=>reject(abortError());
        if (signal?.aborted) { reject(abortError()); return; }
        signal?.addEventListener("abort",onAbort,{once:true});
        timer=setTimeout(resolve,timeout);
        pc.onicecandidate=event=>{
          if (!event.candidate) { resolve(); return; }
          const fields=String(event.candidate.candidate||"").split(/\s+/);
          const address=ip(event.candidate.address||fields[4]||"");
          const type=event.candidate.type||fields[fields.indexOf("typ")+1];
          if (publicIP(address) && ["srflx","host"].includes(type)) addresses.add(address);
          else if (/\.local\b/i.test(event.candidate.address||fields[4]||"")) mdnsCandidates++;
          else if (address) localCandidates++;
          onProgress?.({supported:true,addresses:[...addresses],localCandidates,mdnsCandidates,errors});
        };
        pc.onicecandidateerror=()=>{ errors++; };
        Promise.resolve().then(()=>pc.createDataChannel("network-check")).then(()=>pc.createOffer()).then(offer=>pc.setLocalDescription(offer)).catch(reject);
      });
      return {supported:true,addresses:[...addresses],localCandidates,mdnsCandidates,errors};
    } finally { clearTimeout(timer); signal?.removeEventListener("abort",onAbort); pc.onicecandidate=null; pc.onicecandidateerror=null; pc.close(); }
  }
  function geoData(data, source="ipapi") {
    if (!data || data.error || !publicIP(data.ip)) throw new Error("IP 信息服务没有返回有效出口");
    const country=text(source==="country.is"?data.country:data.country_code,2).toUpperCase();
    let countryName=text(data.country_name,80);
    if (!countryName&&/^[A-Z]{2}$/.test(country)) { try { countryName=new Intl.DisplayNames(["zh-CN"],{type:"region"}).of(country); } catch (_) {} }
    return {source,ip:ip(data.ip),country,countryName,region:text(data.region,80),org:text(data.org),asn:text(data.asn,40),timezone:text(data.timezone,80)};
  }
  function traceData(raw) {
    const lines=Object.fromEntries(String(raw).slice(0,8000).split(/\r?\n/).filter(l=>l.includes("=")).map(l=>{const n=l.indexOf("=");return [l.slice(0,n),l.slice(n+1)];}));
    if (!publicIP(lines.ip)) throw new Error("Cloudflare 没有返回有效出口");
    return {ip:ip(lines.ip),country:text(lines.loc,2),colo:text(lines.colo,12),warp:text(lines.warp,20),http:text(lines.http,20)};
  }
  function dnsData(data) {
    if(!data||!publicIP(data.dns?.ip))throw new Error("DNS 观测服务未返回有效解析器出口");
    const subnet=text(data.edns?.ip,80);
    const [address,prefix]=subnet.split("/");
    const validSubnet=publicIP(address)&&(prefix===undefined||/^\d{1,3}$/.test(prefix)&&Number(prefix)<=(ip(address).includes(":")?128:32));
    return {resolver:ip(data.dns.ip),resolverGeo:text(data.dns.geo),clientSubnet:validSubnet?ip(address)+(prefix===undefined?"":"/"+prefix):"",clientGeo:validSubnet?text(data.edns?.geo):"",source:"edns.ip-api.com"};
  }
  function countryFromLabel(value) {
    const label=text(value).split(/\s+-\s+/)[0].trim();
    if(/^[A-Z]{2}$/.test(label))return label;
    try {
      const names=new Intl.DisplayNames(["en"],{type:"region"});
      for(const code of [...supported,"AF","BY","CN","CU","HK","IR","KP","MO","RU","SY","VE","YE"]) if(names.of(code)?.toLowerCase()===label.toLowerCase())return code;
    } catch(_) {}
    return "";
  }
  function analyze(snapshot=state) {
    const p=snapshot.probes;
    const data=id=>p[id]?.data||null;
    const v4=data("ipv4"),v6=data("ipv6"),geo=data("geo"),edge=data("edge"),dns=data("dns"),udp=data("webrtc"),env=data("environment"),endpoints=data("anthropic");
    const findings=[];
    const add=(id,label,status,detail,action)=>findings.push({id,label,status,detail,action});
    if (geo?.country) {
      const code=territories[geo.country]||geo.country;
      if (code==="UA") add("region","地区支持","unknown","出口定位为乌克兰，部分地区存在限制，仅凭国家代码无法确认。","按实际所在地区核对 Anthropic 官方地区政策。");
      else add("region","地区支持",supported.has(code)?"ok":"warn",`${geo.countryName||geo.country}（IP 信息服务出口定位）；${supported.has(code)?"在所核对的支持名单中":"不在所核对的支持名单中"}。IP 定位不代表用户实际所在地或使用资格。`,supported.has(code)?"":"核对实际所在地区与 Anthropic 官方支持地区政策。");
    } else add("region","地区支持","unknown","未取得有效的出口地区，不能判断地区支持。","检查 IP 信息服务是否被拦截，或手动核对官方地区政策。");
    const observed=[...(v4?.samples||[]),v6?.ip,geo?.ip,edge?.ip].filter(Boolean);
    const sameFamily=values=>[new Set(values.filter(a=>!a.includes(":"))),new Set(values.filter(a=>a.includes(":")))];
    const family=sameFamily(observed),different=family.some(s=>s.size>1),crossSource=[v4?.samples?.[0],geo?.ip,edge?.ip].filter(Boolean);
    const canCompare=crossSource.filter(a=>!a.includes(":")).length>=2||crossSource.filter(a=>a.includes(":")).length>=2;
    add("route","出口一致性",different?"warn":canCompare?"ok":"unknown",different?"同一地址族出现多个出口，可能存在分流、多出口或地址轮换；这本身不等于泄露。":canCompare?"本轮可读取的同地址族出口一致；无法据此确认 Claude 域名采用相同路由。":"有效出口样本不足，无法交叉比较。",different?"核对各检测服务与 Claude 域名的路由规则，确认是否符合预期。":"");
    const udpPublic=udp?.addresses||[];
    const comparable=udpPublic.filter(a=>observed.some(b=>a.includes(":")===b.includes(":")));
    const mismatch=comparable.filter(a=>!observed.includes(a));
    add("webrtc","WebRTC 路径",mismatch.length?"warn":comparable.length?"ok":"unknown",mismatch.length?"UDP 公网候选地址与已知 HTTP 出口不同，需要核对是否为预期路由。":comparable.length?"已观测到的 UDP 公网候选与 HTTP 出口一致。":"未获得可比较的 UDP 公网候选；可能是浏览器隐私保护、UDP 不通或未支持 WebRTC，不能判定无泄露。",mismatch.length?"核对 WebRTC 与 HTTP 的网络路径；如无通话需求，可按浏览器说明限制 WebRTC 公网地址暴露。":"");
    const dnsCountry=countryFromLabel(dns?.resolverGeo),dnsDifferent=!!(dnsCountry&&geo?.country&&dnsCountry!==geo.country);
    add("dns","DNS 路径",dnsDifferent?"warn":dns?"note":"unknown",dns?`DNS 服务观测到解析器 ${dns.resolver}（${dns.resolverGeo||"地区未知"}）${dns.clientSubnet?`，EDNS 客户端网段 ${dns.clientSubnet}`:"，未返回 EDNS 客户端网段"}。${dnsDifferent?"解析器观测地区与 HTTP 归属信息不同，需要核对跨区解析或 DNS 分流。":"递归解析器与 HTTP 出口通常是不同地址，不能仅凭 IP 不同认定泄露。"}`:"没有取得 DNS 观测证据；浏览器无法直接读取完整系统 DNS 配置。",dnsDifferent||!dns?"核对解析器是否符合本机 DNS 和分流配置；必要时用独立的随机子域回连检测复核。":dns.clientSubnet?"核对 DNS 服务的 EDNS 客户端网段策略是否符合你的隐私需求。":"");
    const timeDifferent=geo?.timezone&&env?.timezone&&geo.timezone!==env.timezone;
    add("environment","环境参考",timeDifferent?"note":geo?.timezone&&env?.timezone?"ok":"unknown",timeDifferent?`系统时区 ${env.timezone}，出口信息时区 ${geo.timezone}。跨时区工作或旅行也会产生差异，不能据此认定风控风险。`:geo?.timezone&&env?.timezone?"浏览器时区与 IP 信息服务时区一致。":"时区或归属信息不足。","");
    add("reputation","IP 风险标签","unknown","当前公开归属数据不提供经过验证的代理、Tor、住宅或机房风险标签，不计算“纯净度”。","如需 IP 风险判断，结合有明确来源和更新时间的 IP 情报服务核对。");
    const failed=endpoints?.results.filter(r=>!r.connected)||[];
    add("endpoints","官方端点",failed.length?"warn":endpoints?"note":"unknown",endpoints?`${endpoints.results.length-failed.length}/3 个端点完成连接探测。跨域响应通常不可读，不能确认 HTTP 状态、登录、授权或模型可用性。`:"端点探测未完成。",failed.length?"检查本机到失败端点的 DNS、TLS 和网络连接；不要仅凭浏览器错误认定服务宕机。":"");
    const warnings=findings.filter(f=>f.status==="warn").length;
    const unknown=findings.filter(f=>f.status==="unknown").length;
    return {findings,warnings,unknown,observed,completed:Object.values(p).filter(x=>!["pending","running"].includes(x.status)).length,title:!snapshot.startedAt?"还没有开始检测":snapshot.running?"正在检查当前网络…":Object.values(p).some(x=>x.status==="cancelled")?"检测已取消，保留已完成结果":warnings?`发现 ${warnings} 项需要核对`:"检测完成，部分项目仍需确认"};
  }
  function currentReport() {
    if(state.imported)return state.imported;
    const read=id=>state.probes[id]?.data||{};
    const geo=read("geo"),v4=read("ipv4"),v6=read("ipv6"),edge=read("edge"),dns=read("dns"),rtc=read("webrtc"),env=read("environment");
    const mainIP=geo.ip||v4.samples?.[0]||edge.ip||v6.ip||"";
    const country=geo.country||edge.country||"";
    const countryCode=territories[country]||country;
    const tier1=new Set("US GB CA AU NZ JP KR SG DE FR NL CH SE NO DK FI IE AT BE LU TW".split(" "));
    const regionPolicy=countryCode==="UA"?"unknown":supported.has(countryCode)?tier1.has(countryCode)?"tier1":"supported_other":countryCode?"blocked":"unknown";
    const input={mainIP,country,city:geo.city||geo.region,regionPolicy,timezone:geo.timezone,org:geo.org,intel:geo.intel||{},heuristicType:geo.heuristicType||"unknown",domestic:{...read("domestic"),isChinaDirect:!!(mainIP&&read("domestic").available&&read("domestic").country==="CN"&&read("domestic").ip!==mainIP)},dns:{...dns,status:country&&dns.country?country===dns.country?"safe":"leaked":"unknown"},dual:{available:!!(v4.samples?.length||v6.ip),hasIpv6:!!v6.ip,mismatch:!!(mainIP&&(mainIP.includes(":")?v4.samples?.length||v6.ip&&v6.ip!==mainIP:v6.ip||v4.samples?.some(ip=>ip!==mainIP)))},webrtc:{...rtc,status:mainIP&&rtc.addresses?.length?rtc.addresses.some(ip=>ip!==mainIP)?"leaked":"matched":"unknown"},routing:read("routing"),env:{...env,languages:env.languages||[env.language||""],hasChineseLanguage:env.hasChineseLanguage??/^zh(-|_|$)/i.test(env.language||""),timezoneOffsetMin:env.timezoneOffsetMin??-env.offsetMinutes}};
    const assessment=typeof ClaudeRisk!=="undefined"?ClaudeRisk.assess(input):null;
    return {version:2,type:"claude-network",startedAt:state.startedAt,completedAt:state.completedAt,mainIP,geo,ipv4:v4,ipv6:v6,edge,dns:input.dns,webrtc:input.webrtc,domestic:input.domestic,routing:input.routing,env:input.env,endpoints:read("anthropic").results||[],exitHistory:state.exitHistory||{status:"first"},assessment,source:geo.source||"未取得完整情报",partial:assessment?.partial||!geo.country,shared:false};
  }
  function safeReport() {
    return redact({...currentReport(),masked:true,probes:state.imported?undefined:state.probes,limitations:["风险分数为公开参考规则的启发式计算，不代表账号、认证、模型或额度可用。","浏览器探测不等于 CLI、服务器或容器网络；未知情报按未知处理。","DNS 为单次公共服务观测，不覆盖全部系统解析器。"],regionPolicy:{url:"https://www.anthropic.com/legal/supported-regions",checkedAt:"2026-12-03"}});
  }
  function repairPrompt() {
    const report=safeReport(),a=report.assessment;
    const items=(a?.open||[]).map(f=>`- ${f.title}：${f.detail}\n  核查动作：${f.remediation}`).join("\n");
    return `请根据以下脱敏的 Claude 浏览器网络报告协助排查。先核对只读证据，再提出修复方案；不要自动修改系统网络、凭据或安全设置。弱环境信号不代表账号状态。\n检测时间：${report.completedAt||report.startedAt}\n启发式评分：${a?.score??"未知"} / 100 · ${a?.grade||"待检测"}\n${items||"现有证据没有确认待处理项目，请先人工复核。"}\n\n未知、已通过与仅供参考的项目不作修复指令。不要要求用户公开 API 密钥或完整 IP。`;
  }
  function cliConfig() { return (currentReport().assessment?.cliRecommendations||[]).map(row=>`export ${row.envKey}="${row.envValue}"`).join("\n"); }
  async function updateBaseline() {
    const owner=state;
    const report=currentReport();
    if(!report.mainIP||typeof crypto==="undefined"||!crypto.subtle||typeof TextEncoder==="undefined")return;
    try {
      const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("modeltool-network-baseline-v1:"+report.mainIP));
      const hash=Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
      let previous=null;try{previous=JSON.parse(localStorage.getItem("modeltool-claude-exit-baseline")||"null");}catch(_){}
      if(owner!==state)return;
      state.exitHistory={status:previous?.hash?previous.hash===hash?"same":"changed":"first",previousCountry:previous?.country||"",previousAsn:previous?.asn||"",previousAt:previous?.at||""};
      localStorage.setItem("modeltool-claude-exit-baseline",JSON.stringify({hash,country:report.geo.country||"",asn:report.geo.asn||"",at:state.completedAt}));
    }catch(_){}
  }
  function viewIP(value) { return state.showIP?ip(value)||"—":maskIP(value); }
  function fields(rows) { return `<dl class="cn-fields">${rows.map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(state.showIP?v||"—":redact(v||"—"))}</dd></div>`).join("")}</dl>`; }
  function paint() {
    if (typeof document==="undefined") return;
    const host=document.getElementById("claude-network-content");
    if (host) host.innerHTML=content();
  }
  function history() { try { const rows=JSON.parse(localStorage.getItem("modeltool-claude-network-history")||"[]"); return Array.isArray(rows)?rows.filter(r=>typeof r?.time==="string"&&Number.isInteger(r.warnings)&&Number.isInteger(r.unknown)).slice(0,5):[]; } catch (_) { return []; } }
  function saveHistory() {
    try { const a=analyze(); localStorage.setItem("modeltool-claude-network-history",JSON.stringify([{time:state.completedAt,warnings:a.warnings,unknown:a.unknown},...history()].slice(0,5))); } catch (_) {}
  }
  let usageRun;
  async function run(options={}) {
    if (state.running) return;
    if (typeof TestUsage !== "undefined") usageRun=TestUsage.start("claude");
    controller?.abort();
    const mine=++generation;
    controller=new AbortController();
    state=blank(); state.running=true; state.startedAt=new Date().toISOString(); paint();
    const config={fetcher:options.fetcher||fetch,timeout:options.timeout||3600,signal:controller.signal};
    const execute=async(id,fn)=>{
      state.probes[id].status="running";paint();
      const start=Date.now();
      const publish=data=>{
        if(mine!==generation||config.signal.aborted)return;
        state.probes[id]={status:"running",data,elapsedMs:Date.now()-start};
        paint();
      };
      try {
        const data=await fn(publish);
        if (mine!==generation) return;
        state.probes[id]={status:"ok",data,elapsedMs:Date.now()-start};
      } catch (error) {
        if (mine!==generation) return;
        state.probes[id]={status:"error",data:state.probes[id].data,elapsedMs:Date.now()-start,error:config.signal.aborted?"检测已取消":error?.name==="AbortError"?"请求超时，未取得结果":error?.name==="TypeError"?"网络或跨域限制，未取得可读结果":text(error?.message)||"未取得可读结果"};
      }
      if (mine===generation) paint();
    };
    const tasks={};
    const job=(id,fn)=>(tasks[id]=execute(id,fn));
    const lookup=async address=>{
      const raw=await request(`/api/network/lookup?ip=${encodeURIComponent(address)}`,{...config,timeout:Math.max(config.timeout,12000)});
      if(!raw?.geo||!raw.network||ip(raw.ip)!==ip(address))throw new Error("IP 情报返回内容不完整");
      return raw;
    };
    job("ipv4",async publish=>{
      const samples=[];let failures=0;
      for(let i=0;i<2;i++)try{const result=await request(`https://api4.ipify.org?format=json&sample=${mine}-${i}`,config);if(!publicIP(result.ip)||ip(result.ip).includes(":"))throw new Error();samples.push(ip(result.ip));publish({samples:[...samples],failures});}catch(error){if(config.signal.aborted)throw error;failures++;}
      if(!samples.length)throw new Error("未取得 IPv4 出口，可能是网络、超时或跨域限制");return {samples,failures};
    });
    job("ipv6",async()=>{const data=await request("https://api6.ipify.org?format=json",config);if(!publicIP(data.ip)||!ip(data.ip).includes(":"))throw new Error("未取得公网 IPv6");return {ip:ip(data.ip)};});
    job("edge",async()=>traceData(await request("https://www.cloudflare.com/cdn-cgi/trace",config)));
    job("geo",async()=>{
      await tasks.ipv4;
      if(config.signal.aborted)throw abortError();
      const address=state.probes.ipv4.data?.samples?.[0];
      if(address)try{
        const raw=await lookup(address);
        return {source:raw.source,ip:ip(raw.ip),country:text(raw.geo.country,2),countryName:text(raw.geo.country,2),region:text(raw.geo.region,80),city:text(raw.geo.city,80),org:text(raw.network.asOrg),asn:text(raw.network.asn,30),timezone:text(raw.geo.timezone,80),intel:raw.network.intel||{},heuristicType:text(raw.network.heuristicType,30),warnings:raw.warnings||[]};
      }catch(error){if(config.signal.aborted)throw error;}
      try{return geoData(await request("https://ipapi.co/json/",config));}catch(error){if(config.signal.aborted)throw error;return geoData(await request("https://api.country.is/",config),"country.is");}
    });
    job("dns",async publish=>{const data=dnsData(await request("https://edns.ip-api.com/json",config));publish({...data});try{const raw=await lookup(data.resolver);data.country=text(raw.geo.country,2);data.resolverOrg=text(raw.network.asOrg);}catch(_){}return data;});
    job("webrtc",async publish=>{
      const data=await rtc({signal:config.signal,timeout:options.rtcTimeout||5000,rtcFactory:options.rtcFactory,onProgress:publish});
      publish({...data});
      data.ipDetails=(await Promise.all(data.addresses.slice(0,3).map(address=>lookup(address).catch(()=>null)))).filter(Boolean).map(raw=>({ip:raw.ip,country:raw.geo.country,org:raw.network.asOrg}));return data;
    });
    job("environment",async()=>options.environment||environment());
    const reach=async(url,kind="overseas")=>{const start=Date.now();try{const result=await request(url,{...config,timeout:options.timeout||3000,opaque:kind!=="edge"});return {host:url.startsWith("/")?"本站 Edge":new URL(url).hostname,connected:true,reachable:true,region:kind,...(typeof result==="object"?result:{}),elapsedMs:Date.now()-start,rttMs:Date.now()-start};}catch(_){return {host:url.startsWith("/")?"本站 Edge":new URL(url).hostname,connected:false,reachable:false,region:kind,observable:false,status:null,elapsedMs:Date.now()-start,rttMs:null};}};
    job("anthropic",async publish=>{
      const results=[];
      await Promise.all(["https://claude.ai/favicon.ico","https://api.anthropic.com/","https://platform.claude.com/favicon.ico"].map(async(url,index)=>{results[index]=await reach(url);publish({results:results.filter(Boolean)});}));
      return {results};
    });
    job("domestic",async()=>{
      const raw=await request("https://myip.ipip.net/json",config);if(raw?.ret!=="ok"||!publicIP(raw.data?.ip))throw new Error("国内观测服务未返回有效结果");
      const parts=(raw.data.location||[]).filter(v=>typeof v==="string").map(v=>text(v,60));
      const china=parts[0]?.includes("中国")||/^china$/i.test(parts[0]||"");return {ip:ip(raw.data.ip),locationLabel:parts.join(" "),isp:parts.at(-1)||"",available:true,isChinaDirect:!!(china&&raw.data.ip!==state.probes.ipv4.data?.samples?.[0]),country:china?"CN":"",source:"myip.ipip.net"};
    });
    job("routing",async publish=>{
      const endpoints=[];
      await Promise.all([["/api/network/ping","edge"],["https://claude.ai/favicon.ico","overseas"],["https://www.baidu.com/favicon.ico","cn"]].map(async([url,kind],index)=>{endpoints[index]=await reach(url,kind);publish({endpoints:endpoints.filter(Boolean),summary:"已显示返回的延迟结果，其余端点检测中。"});}));
      const cn=endpoints.find(row=>row.region==="cn"),overseas=endpoints.find(row=>row.region==="overseas");
      const suspectedSplitTunnel=!!(cn.reachable&&overseas.reachable&&cn.rttMs<110&&overseas.rttMs>cn.rttMs*1.6);
      return {endpoints,suspectedSplitTunnel,summary:suspectedSplitTunnel?`国内 ${cn.rttMs} ms，Claude ${overseas.rttMs} ms，呈现规则分流延迟特征。`:endpoints.every(row=>!row.reachable)?"延迟探针未取得有效结果。":"未观察到明显的国内快速直连与海外延迟差异。"};
    });
    await Promise.all(Object.values(tasks));
    if (mine!==generation) return;
    if (usageRun) TestUsage.finish(usageRun,Object.values(state.probes).some(p=>p.status==="ok")?"success":"failed");
    state.running=false;state.completedAt=new Date().toISOString();await updateBaseline();if(mine!==generation)return;saveHistory();paint();
    if (typeof document!=="undefined") document.getElementById("cn-completion")?.focus({preventScroll:true});
    return safeReport();
  }
  function cancel() {
    if (!state.running) return;
    if (usageRun) TestUsage.finish(usageRun,"cancelled");
    ++generation;controller?.abort();state.running=false;state.completedAt=new Date().toISOString();
    for (const record of Object.values(state.probes)) if (["pending","running"].includes(record.status)) { record.status="cancelled";record.error="检测已取消"; }
    paint();
  }
  function content() {
    const report=currentReport(),p=state.probes,finished=!!state.completedAt,ready=finished&&!!report.mainIP;
    const hasMainIP=!!report.mainIP,liveScore=hasMainIP&&(state.running||finished);
    const available=id=>report.shared||!!p[id]?.data;
    const waiting=id=>state.running?"检测中":labels[p[id]?.status]||"待检测";
    const categoryProbes={region:["geo","edge"],ip:["geo"],leak:["ipv4","ipv6","geo","dns","webrtc"],env:["environment","geo"],routing:["domestic","routing","environment"]};
    const categoryReady=key=>ready||hasMainIP&&categoryProbes[key].every(id=>!["pending","running"].includes(p[id]?.status));
    const a=report.assessment||{score:0,grade:"",gradeLabel:"待检测",ipTierLabel:"待检测",categories:Object.keys(ClaudeRisk.weights).map(key=>({key,label:{region:"地区合规",ip:"IP 纯净度",leak:"防泄露",env:"环境一致",routing:"分流路径"}[key],score:0,maxScore:ClaudeRisk.weights[key],status:"info"})),open:[],findings:[],cliRecommendations:[]};
    const labels={pending:"待检测",running:"检测中",ok:"已完成",error:"未取得结果",cancelled:"已取消"};
    const icon=name=>typeof UI!=="undefined"?UI.icon(name):"";
    const value=raw=>state.showIP&&!report.shared?raw:redact(raw);
    const showIP=raw=>report.shared?raw||"—":viewIP(raw);
    const flag=raw=>typeof raw==="boolean"?raw?"是":"否":"未知";
    const pill=(label,tone="info")=>`<span class="cn-status cn-status--${tone}"><i></i>${esc(label)}</span>`;
    const card=(title,status,body,foot="")=>`<article class="cn-card"><header><h3>${esc(title)}</h3>${status}</header>${body}${foot?`<p class="cn-card-note">${esc(foot)}</p>`:""}</article>`;
    const badge=id=>pill(report.shared?"报告快照":(p[id]?.status==="running"&&available(id)?"已获取 · 补充中":labels[p[id]?.status]||"待检测"),p[id]?.status==="ok"?"pass":p[id]?.status==="error"?"warn":"info");
    const geo=report.geo||{},dns=report.dns||{},rtc=report.webrtc||{},env=report.env||{},domestic=report.domestic||{},route=report.routing||{},intel=geo.intel||{};
    const stable={first:"已建立基线",same:"稳定未变",changed:"出口已变更"}[report.exitHistory?.status]||"已建立基线";
    const completed=Object.values(p).filter(row=>!["pending","running"].includes(row.status)).length;
    const statusName={leaked:"发现路径差异",matched:"出口一致",safe:"地区一致",unknown:"未确认"};
    const riskTone=["C","F"].includes(a.grade)?"danger":a.grade==="B"?"warn":"pass";
    const date=report.completedAt?new Date(report.completedAt).toLocaleString("zh-CN",{hour12:false}):"";
    const fieldRows=(rows,id)=>fields(rows.map(([key,v])=>[key,value(v||(!available(id)?waiting(id):state.running?"补充检测中":"—"))]));
    return `<div class="cn-toolbar"><div class="cn-tags"><span>实时网络探针</span><span>IP 默认脱敏</span><span>无需安装</span><button type="button" class="cn-text-button" data-cn="reveal" aria-pressed="${state.showIP}" ${!state.startedAt||report.shared?"disabled":""}>${icon("info")}${state.showIP?"隐藏完整 IP":"显示完整 IP"}</button></div><div class="cn-buttons"><button type="button" class="cn-button cn-button--secondary" data-cn="share" ${!ready?"disabled":""}>${icon("out")}分享报告</button>${state.running?'<button type="button" class="cn-button cn-button--primary" data-cn="cancel">取消检测</button>':`<button type="button" class="cn-button cn-button--primary" data-cn="start">${icon(ready?"refresh":"play")}${ready?"重新检测":"开始检测"}<span class="cn-button-arrow">→</span></button>`}</div></div>
      <details class="cn-privacy-note"><summary>检测与隐私说明${report.shared?" · 当前为脱敏分享快照，未经本站验真":""}</summary><p>开始后，浏览器连接 ipify、ipip.net、Cloudflare、ip-api DNS、STUN、Baidu 与 Claude 端点；本站向公开情报服务查询所观测 IP 的归属和风险标签，IP 情报仅在内存短暂缓存。完整报告不上传保存，分享与导出始终脱敏。评分反映当前浏览器的启发式风险，不代表账号、认证、额度或模型可用性。</p></details>
      ${report.shared?'<div class="cn-shared-note">这是一份用户分享的脱敏快照，尚未验证真实性或当前状态。点击重新检测可检查你自己的网络。</div>':""}
      <section class="cn-report" aria-label="网络体检报告"><div class="cn-report-main"><div class="cn-report-copy"><span class="cn-report-kicker"><i></i>网络体检报告</span><h2 id="cn-completion" tabindex="-1">${state.running?"正在检查你的网络…":ready?esc(a.gradeLabel):finished?"当前检测证据不足":"还没有开始检测"}</h2><p>${state.running?`正在汇总出口与网络环境，${completed} / ${definitions.length} 组探针已结束，已获取的信息实时展示。`:ready?`本次发现 ${a.open.length} 项待处理信号${a.partial?"，部分情报尚未确认":""}。优先核对高风险项目，再根据实际需要调整网络与客户端环境。`:finished?"未取得有效主出口，暂不展示风险分数。可以重新检测或检查本机连接。":"点击开始，查看出口 IP、风险等级与逐项建议。检测开始前不会发送探针请求。"}</p><div class="cn-exits"><div><span>国内直连出口</span><strong>${domestic.available?hasMainIP&&!domestic.isChinaDirect?"未检出":esc(showIP(domestic.ip)):waiting("domestic")}</strong><small>${domestic.available?esc(value(domestic.locationLabel||"国内观测服务未返回结果")):waiting("domestic")}${domestic.isChinaDirect?' · <b>规则分流</b>':""}</small></div><div><span>海外 / 主出口</span><strong>${hasMainIP?esc(showIP(report.mainIP)):state.running?"检测中":"—"}</strong><small>${hasMainIP?esc(value([geo.country||report.edge?.country,geo.city||geo.region,geo.asn?"AS"+geo.asn:"",geo.org].filter(Boolean).join(" · ")||waiting("geo"))):waiting("ipv4")}</small></div><div><span>出口稳定性</span><strong>${state.exitHistory||report.shared?stable:state.running?"比对中":finished?"未确认":"—"}</strong><small>${state.exitHistory||report.shared?esc(report.exitHistory?.previousCountry?[report.exitHistory.previousCountry,report.exitHistory.previousAsn?"AS"+report.exitHistory.previousAsn:""].filter(Boolean).join(" · "):"仅在此浏览器保存散列基线"):state.running?"检测完成后核对本地基线":"待检测"}</small></div></div></div><aside class="cn-score"><div class="cn-score-layout"><div class="cn-score-dial ${state.running?"is-scanning":""}" aria-label="${liveScore?a.score+"/100 · "+(state.running?"实时估分 · ":"")+a.grade+" 级":state.running?"检测中":"待检测"}"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="cn-dial-track" cx="60" cy="60" r="51" pathLength="100"/><circle class="cn-dial-value" cx="60" cy="60" r="51" pathLength="100" style="stroke-dasharray:${liveScore?a.score:0} ${liveScore?100-a.score:100}"/></svg><div><strong>${liveScore?a.score:"--"}</strong><span>${liveScore?(state.running?"暂估 ":"")+a.grade+" 级":state.running?"检测中":"待检测"}</span></div></div><div class="cn-score-caption">${pill(state.running?"检测中 · 实时估分":ready?a.gradeLabel:"待检测",ready?riskTone:"info")}<span>${available("geo")?esc(a.ipTierLabel):state.running?"正在获取网络信息":"实时网络探针"}</span>${liveScore&&a.partial?'<small>含未知项 · 详见审计</small>':""}</div></div><div class="cn-grade-track">${["F","C","B","A","S"].map(grade=>`<span class="${ready&&a.grade===grade?"active":""}">${grade}</span>`).join("")}</div><small class="cn-score-note">${state.running?"结果持续更新 · 完成后生成最终评分":"启发式网络评分 · 不代表账号状态"}</small></aside></div>
      <div class="cn-categories">${a.categories.map(row=>`<div class="cn-category"><div>${pill(row.label,categoryReady(row.key)?row.status:"info")}<b>${categoryReady(row.key)?row.score+"/"+row.maxScore:state.running?"检测中":"—"}</b></div><span class="cn-meter"><i class="cn-meter--${row.status}" style="width:${categoryReady(row.key)?row.score/row.maxScore*100:0}%"></i></span></div>`).join("")}</div>
      <div class="cn-agent"><div><div class="cn-agent-label"><span>${icon("code")}</span>AGENT 修复简报${ready?`<b>${a.open.length} OPEN</b>`:""}</div><h2>${!ready?"检测后生成修复 Prompt":a.open.length?`${a.open.length} 项待处理，交给 Agent 修复`:"暂无已确认的待处理项目"}</h2><p>Prompt 仅包含未解决项目与处理动作，已通过和仅供参考的项目不会重复下发。</p><ul>${(ready?a.open.slice(0,3):[{title:"IP 属性与安全",severity:"info"},{title:"DNS 泄露检测",severity:"info"},{title:"WebRTC UDP",severity:"info"}]).map(f=>`<li><i class="cn-dot--${f.severity}"></i>${esc(f.title)}</li>`).join("")}${ready&&a.open.length>3?`<li>+${a.open.length-3}</li>`:""}</ul></div><div class="cn-agent-action"><span>适配 Claude Code / Codex</span><button type="button" class="cn-agent-button" data-cn="prompt" ${!ready||!a.open.length?"disabled":""}>${icon("doc")}复制修复 Prompt <b>↗</b></button><small>脱敏报告 · 先核对再修改</small></div></div></section>
      <div class="cn-detail-grid">${card("IP 属性与安全",available("geo")?pill(a.ipTierLabel,a.categories.find(c=>c.key==="ip").status):badge("geo"),fieldRows([["网络性质",available("geo")?a.ipTierLabel:waiting("geo")],["ISP / 机构",geo.org],["ASN",geo.asn?"AS"+geo.asn:"—"],["IPv6",report.ipv6?.ip?showIP(report.ipv6.ip):waiting("ipv6")]],"geo"),`机房：${flag(intel.isDatacenter)} · Proxy：${flag(intel.isProxy)} · VPN：${flag(intel.isVpn)} · Tor：${flag(intel.isTor)} · 滥用：${flag(intel.isAbuser)}。来源 ${geo.source||"未取得"}${geo.heuristicType==="datacenter"&&intel.isDatacenter!==true?"，网络性质含机构名称推测":""}。`)}
      ${card("DNS 泄露检测",available("dns")&&dns.status!=="unknown"?pill(statusName[dns.status],dns.status==="leaked"?"danger":"pass"):badge("dns"),fieldRows([["DNS 出口",dns.resolver?showIP(dns.resolver):null],["归属地",dns.resolverGeo||dns.country],["EDNS 网段",dns.clientSubnet||(available("dns")?"未返回":null)]],"dns"),"仅反映公共 DNS 服务的本次观测；递归解析器与 HTTP 出口地址不同本身不是泄露证据。")}
      ${card("WebRTC UDP",available("webrtc")&&rtc.status!=="unknown"?pill(statusName[rtc.status],rtc.status==="leaked"?"danger":"pass"):badge("webrtc"),fieldRows([["UDP 出口",rtc.addresses?.map(showIP).join(" / ")],["归属地",rtc.ipDetails?.map(row=>row.country).join(" / ")],["运营商",rtc.ipDetails?.map(row=>row.org).join(" / ")]],"webrtc"),`无需音视频权限；${rtc.localCandidates??0} 个本地候选、${rtc.mdnsCandidates??0} 个隐藏候选。无公网候选时保留未知。`)}
      ${card("环境与可达性",badge("environment"),fieldRows([["系统时区",env.timezone],["首选语言",env.language],["中文字体",env.detectedChineseFonts?.join("、")|| (available("environment")?"未检出":null)],["内置浏览器",env.webViewApp|| (available("environment")?"未检出":null)],["自动化标记",available("environment")?flag(env.webdriver):null]],"environment"),"语言、字体与时区是参考规则中的弱一致性信号，不能单独说明账号风险。")}
      ${card("分流路径",badge("routing"),`<div class="cn-route-list">${(route.endpoints||[]).map(row=>`<div><span>${esc(row.host)}</span>${pill(row.reachable?row.rttMs+" ms":"未取得连接",row.reachable?"pass":"info")}</div>`).join("")||'<p class="cn-empty">检测后显示国内、海外与本站延迟。</p>'}</div>`,route.summary||"国内出口观测与延迟对比共同提供路由线索。")}
      ${card("实时探针",pill(`${completed} / ${definitions.length}`),`<ul class="cn-probe-list">${definitions.map(([id,name])=>`<li><span>${esc(name)}</span>${badge(id)}<small>${p[id]?.elapsedMs?`${p[id].elapsedMs} ms`:"—"}</small></li>`).join("")}</ul>`)}</div>
      <section class="cn-card cn-endpoints"><header><div><span class="cn-eyebrow">ANTHROPIC 端点可达性</span><h2>Web、API 与 OAuth 分别探测</h2></div>${badge("anthropic")}</header><div class="cn-endpoint-grid">${["claude.ai","api.anthropic.com","platform.claude.com"].map((host,index)=>{const row=report.endpoints.find(r=>r.host===host);return `<div><strong>${host}</strong>${pill(!row?waiting("anthropic"):row.connected?"连接完成":"连接探测失败",!row?"info":row.connected?"pass":"warn")}<small>${["Web","API & CLI","Console & OAuth"][index]}${row?` · ${row.elapsedMs} ms`:""}</small></div>`;}).join("")}</div><p class="cn-card-note">跨域连接完成可能返回登录跳转、验证页或错误页，不能据此确认认证、额度或模型可用性。</p></section>
      <section class="cn-card cn-cli"><header><div><span class="cn-eyebrow">修复建议</span><h2>Claude Code 环境变量建议</h2></div><button type="button" class="cn-button cn-button--secondary" data-cn="config" ${!ready?"disabled":""}>${icon("doc")}复制 export 配置</button></header><p class="cn-card-note">仅生成候选配置，不自动修改系统；采用前核对当前 Claude Code 版本和代理支持情况。</p><div class="cn-cli-grid">${a.cliRecommendations.map(row=>`<article>${pill({required:"强烈建议",recommended:"推荐",optional:"按需开启"}[row.priority],row.priority==="required"?"warn":"info")}<code>${esc(row.envKey)}=${esc(row.envValue)}</code><strong>${esc(row.title)}</strong><p>${esc(row.reason)}</p></article>`).join("")}</div></section>
      <details class="cn-card cn-audit" ${ready?"open":""}><summary>风控审计明细 <span>${ready?a.findings.length:0}</span></summary>${ready?a.findings.map(f=>`<article>${pill({pass:"通过",info:"参考",warn:"关注",danger:"高风险"}[f.severity],f.severity)}<div><h3>${esc(f.title)}</h3><p>${esc(value(f.detail))}</p>${f.remediation?`<p class="cn-remediation">${esc(f.remediation)}</p>`:""}</div><b>${f.deduction?"−"+f.deduction:"—"}</b></article>`).join(""):'<p class="cn-card-note">检测后列出判断依据与处理建议。</p>'}</details>
      <details class="cn-card cn-method"><summary>评分方法与能力边界</summary><p>采用参考检测的五项权重和扣分规则：地区 25、IP 纯净度 35、防泄露 15、环境一致 15、分流路径 10。S ≥ 90、A ≥ 75、B ≥ 55、C ≥ 30，其余 F；受限地区总分上限 24。未知字段不按全通过处理。不同 IP 情报来源、探测时间与网络路径可能产生不同分数。</p><p>语言、字体、时区及自动化标记属于启发式环境信号，不是账号状态或封禁预测。DNS、UDP 和双栈差异应结合预期分流规则核对。<a href="https://www.anthropic.com/legal/supported-regions" target="_blank" rel="noopener noreferrer">地区名单核对日期：2026-12-03 ↗</a></p></details>
      <section class="cn-card cn-terminal"><header><h2>终端自查出口 IP</h2><button type="button" class="cn-text-button" data-cn="terminal">复制命令 ${icon("doc")}</button></header><p class="cn-card-note">读取出口、地区、ASN 与风险标签。访问本机服务时标记为服务进程出口；CLI 的独立代理配置可能不同。</p><pre><code>${esc(terminalCommand())}</code></pre></section>
      <footer class="cn-bottom"><span>大模型降智检测 · Claude 环境检测</span><span>${date?"检测于 "+esc(date):"本地分析"}${report.shared?" · 用户分享快照":""}</span><button class="cn-text-button" type="button" data-cn="export" ${!finished?"disabled":""}>导出脱敏 JSON</button></footer><p id="cn-message" class="cn-message" role="status" aria-live="polite"></p>`;
  }

  async function copy(value, success="已复制脱敏排查建议") {
    try { await navigator.clipboard.writeText(value);message(success); }
    catch (_) { message("无法访问剪贴板，请使用导出脱敏报告"); }
  }
  function message(value) { const node=document.getElementById("cn-message");if(node)node.textContent=value; }
  function terminalCommand() { return `curl -sS "${typeof location!=="undefined"?location.origin:"http://127.0.0.1:8882"}/api/network/inspect?format=text&mask=1"`; }
  function page() {
    return UI.shell("claude",`<section class="cn-page-head"><span class="cn-page-label"><i></i>Claude 网络环境检测</span><h1>Claude 环境检测</h1><p>检查出口 IP、DNS 与 WebRTC 路径，查看 Claude 和 API 连接的风险等级与修复建议。</p>${UI.sponsorCard()}</section><div id="claude-network-content">${content()}</div>`,{promo:false});
  }
  function mount() {
    const host=document.getElementById("claude-network-content");
    if (!host || host.dataset.cnBound) return;
    host.dataset.cnBound="1";
    host.addEventListener("click",event=>{
      const button=event.target.closest("[data-cn]");if(!button||button.disabled)return;
      const action=button.dataset.cn;
      if(action==="start"){if(typeof location!=="undefined"&&location.hash.startsWith("#network="))window.history.replaceState(null,"",location.pathname+location.search);run();}
      if(action==="cancel")cancel();
      if(action==="reveal"){state.showIP=!state.showIP;paint();}
      if(action==="prompt"&&state.completedAt)copy(repairPrompt());
      if(action==="config"&&state.completedAt)copy(cliConfig(),"已复制候选配置，请核对版本支持后自行采用");
      if(action==="terminal")copy(terminalCommand(),"已复制只读自查命令");
      if(action==="share"&&state.completedAt&&typeof ClaudeNetworkShare!=="undefined")ClaudeNetworkShare.open(safeReport());
      if(action==="export"&&state.completedAt)UI.download(`claude-network-${new Date().toISOString().slice(0,10)}.json`,safeReport());
    });
    if(typeof ClaudeNetworkShare!=="undefined"&&typeof location!=="undefined"){const shared=ClaudeNetworkShare.fromLocation();if(shared){state.imported=shared;state.startedAt=shared.startedAt;state.completedAt=shared.completedAt;paint();}}
    window.addEventListener("pagehide",cancel,{once:true});
  }
  return {definitions,ip,publicIP,maskIP,redact,request,rtc,geoData,traceData,dnsData,countryFromLabel,analyze,currentReport,safeReport,repairPrompt,cliConfig,terminalCommand,run,cancel,page,mount,content,get state(){return state;}};
})();
if (typeof Pages!=="undefined") { Pages.claude=()=>ClaudeNetwork.page();Pages.mount=Pages.mount||{};Pages.mount.claude=()=>ClaudeNetwork.mount(); }
if (typeof module!=="undefined"&&module.exports) module.exports=ClaudeNetwork;
