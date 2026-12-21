/* Transparent, browser-network heuristic. Category weights and deductions match the reference check. */
const ClaudeRisk = (() => {
  const weights={region:25,ip:35,leak:15,env:15,routing:10};
  const labels={region:"地区合规",ip:"IP 纯净度",leak:"防泄露",env:"环境一致",routing:"分流路径"};
  function assess(input={}) {
    const scores={...weights},findings=[];
    const policy=input.regionPolicy||"unknown",intel=input.intel||{},env=input.env||{};
    const add=(id,category,severity,title,detail,deduction=0,remediation="")=>{
      scores[category]-=deduction;findings.push({id,category,severity,title,detail,deduction,remediation});
    };
    if(policy==="blocked")add("region-blocked","region","danger",`出口地区受限（${input.country||"未知"}）`,"出口未在核对的官方支持名单中；IP 定位不能证明用户实际所在地或使用资格。",25,"按实际所在地区核对 Anthropic 当前支持政策。");
    else if(policy==="tier1")add("region-tier1","region","pass",`常见支持地区（${input.country}）`,`${input.country} · ${input.city||"城市未知"}，名单核对日期为 2026-12-03。`);
    else if(policy==="supported_other")add("region-other","region","info",`其他支持地区（${input.country}）`,"在支持名单内，仍以服务实际返回为准。",4);
    else add("region-unknown","region","warn","出口地区未知","无法确认地区，未知结果不按通过处理。",10,"检查 IP 归属数据后，核对官方支持地区。");
    const datacenter=intel.isDatacenter===true||intel.companyType==="hosting"||intel.asnType==="hosting"||input.heuristicType==="datacenter";
    const residential=!datacenter&&(intel.companyType==="isp"||intel.asnType==="isp"||intel.isMobile===true||input.heuristicType==="residential");
    const complete=["isDatacenter","isProxy","isVpn","isTor","isAbuser"].every(key=>typeof intel[key]==="boolean");
    let ipTierLabel="未分类网络";
    if(intel.isTor===true){ipTierLabel="Tor";add("ip-tor","ip","danger","命中 Tor 出口节点",`情报来源：${intel.source||"未知"}。`,35,"核对线路来源与实际服务限制，使用可信网络后复测。");}
    else if(intel.isAbuser===true){ipTierLabel="滥用记录 IP";add("ip-abuser","ip","danger","IP 命中滥用记录",`公开情报 ${intel.source||"未知"} 返回滥用标记，可能存在误报或时效差异。`,26,"结合情报更新时间与服务实际返回复核，必要时联系网络提供商。");}
    else if(intel.isProxy===true||intel.isVpn===true){ipTierLabel="代理 / VPN 网络";add("ip-proxy","ip","warn","识别为代理或 VPN",`标签来源：${intel.source||"未知"}。共享线路可能产生额外验证。`,18,"确认网络提供商、线路共享情况与稳定性，按需要复测。");}
    else if(datacenter){ipTierLabel="机房 / VPS";add("ip-dc","ip","warn","机房或云服务器 IP",`${input.org||"未知机构"}。${intel.isDatacenter===true?"公开情报返回机房标记。":"网络性质由机构类型或名称启发式判断，可能存在误差。"}`,15,"网页端频繁验证时，核对线路类型与服务支持情况。");}
    else if(residential&&complete){ipTierLabel=intel.isMobile?"移动蜂窝网络":"住宅家宽 / ISP";add("ip-residential","ip","pass","住宅或移动网络 IP",`运营商：${intel.companyName||input.org||"未知"}；已返回标签没有代理、Tor 或滥用标记。`);}
    else add("ip-business","ip","info","网络类型未完全确认",`机构：${input.org||"未知"}。情报字段不足，住宅、机房与风险属性仍需核对。`,6);
    const rtc=input.webrtc||{};
    if(rtc.status==="leaked")add("webrtc-leak","leak","danger","WebRTC 暴露不同公网 IP","UDP 候选与主 HTTP 出口不同，提示可能存在路径暴露，也可能是预期的多出口。",8,"核对 UDP 转发与 WebRTC 路由；按实际通话需求调整后复测。");
    else if(rtc.status==="matched")add("webrtc-matched","leak","pass","WebRTC 与 HTTP 出口一致","本轮已取得的公网候选与主出口一致。");
    else add("webrtc-unknown","leak","info","WebRTC 检测未完成","无公网候选可能来自隐私保护、UDP 受限或超时，不能判为安全。",2);
    const dns=input.dns||{};
    if(dns.status==="leaked")add("dns-leak","leak","danger","DNS 解析出口与代理地区不一致",`DNS 观测地区 ${dns.country||dns.resolverGeo||"未知"}，主出口地区 ${input.country||"未知"}。跨区解析或分流也会造成差异。`,5,"核对 DNS、代理远端解析与隧道配置，必要时使用随机子域回连复核。");
    else if(dns.status==="safe")add("dns-safe","leak","pass","DNS 解析出口与代理地区一致",`本轮 DNS 与主出口归属地区均为 ${input.country}；不代表覆盖所有系统解析器。`);
    else add("dns-unknown","leak","info","DNS 检测未完成","没有可核对的解析器归属证据，未知不按正常处理。",2);
    const dual=input.dual||{};
    if(dual.mismatch)add("dualstack-mismatch","leak","warn","IPv4 / IPv6 路径差异","另一地址族或额外公网地址与主出口不同；可能有协议栈绕过代理，需要核对预期配置。",4,"确认 IPv4 与 IPv6 路由是否均符合预期，再决定是否调整 IPv6 设置。");
    else if(dual.available)add("dualstack-ok","leak","pass",dual.hasIpv6?"双栈路径已核对":"未发现额外公开 IPv6 出口","本轮已观测地址未发现与主出口冲突。");
    else add("dualstack-unknown","leak","info","双栈检测未完成","没有取得足够的 IPv4 / IPv6 结果。",2);
    const chineseTimezone=["Asia/Shanghai","Asia/Chongqing","Asia/Harbin","Asia/Urumqi"].includes(env.timezone)||env.timezoneOffsetMin===-480;
    if(input.timezone){
      if(env.timezone&&env.timezone!=="Unknown"&&env.timezone!==input.timezone&&policy!=="blocked")add("env-tz-mismatch","env",chineseTimezone?"danger":"warn","系统时区与出口不一致",`浏览器 ${env.timezone}，IP 归属时区 ${input.timezone}。旅行或跨时区工作也会产生差异。`,chineseTimezone?8:4,"确有环境一致性需求时，再核对设备时区与出口地区。");
      else add("env-tz-ok","env","pass","系统时区与出口一致",`当前时区 ${env.timezone||"未知"}。`);
    }else add("env-tz-unknown","env","info","出口时区未知","缺少出口时区，无法完成时区比较。",3);
    if(env.hasChineseLanguage&&policy!=="blocked")add("env-lang-zh","env","warn","浏览器语言包含中文",`语言列表：${(env.languages||[env.language]).slice(0,3).join("、")}。这是参考规则的弱一致性信号，中文使用本身没有问题。`,5,"只在确有环境一致性需求时检查首选语言设置。");
    else add("env-lang-ok","env","pass","未发现语言弱信号冲突",`首选语言 ${env.language||"未知"}。`);
    if(env.detectedChineseFonts?.length&&policy!=="blocked")add("env-fonts-zh","env","info","检测到中文字体",`${env.detectedChineseFonts.slice(0,4).join("、")}。字体是弱辅助信号，不代表账号状态。`,2);
    const domestic=input.domestic||{},routing=input.routing||{};
    if(domestic.isChinaDirect)add("routing-cn-direct","routing","warn","检出国内直连出口","国内观测服务返回与主出口不同的国内地址，符合规则分流特征。",4,"核对国内与海外域名的分流规则是否符合你的预期。");
    else if(routing.suspectedSplitTunnel)add("routing-split","routing","warn","疑似规则分流",routing.summary||"国内与海外延迟呈现分流特征。",4,"确需统一路径时，检查客户端域名路由和代理规则。");
    else if(!domestic.available&&(routing.endpoints||[]).every(x=>!x.reachable))add("routing-unknown","routing","info","分流检测未完成","国内出口及延迟探针没有提供足够证据。",2);
    else add("routing-clean","routing","pass","未发现明显分流异常",routing.summary||"本轮路由观测未发现明显分流特征。");
    if(env.webViewApp)add("client-webview","routing","danger",`运行于 ${env.webViewApp}`,"内置 WebView 的连接行为可能不同于系统浏览器。",4,"在系统浏览器中打开后复测。");
    if(env.webdriver)add("client-webdriver","routing","info","浏览器暴露自动化标记","navigator.webdriver=true，仅是当前浏览器环境信号。",4);
    Object.keys(scores).forEach(key=>scores[key]=Math.max(0,scores[key]));
    let score=Object.values(scores).reduce((sum,v)=>sum+v,0);if(policy==="blocked")score=Math.min(score,24);
    const grade=policy==="blocked"?"F":score>=90?"S":score>=75?"A":score>=55?"B":score>=30?"C":"F";
    const gradeLabel={S:"环境优秀 · 风险较低",A:"整体可用 · 少量优化",B:"建议优化 · 关注差异",C:"高风险 · 优先修复",F:"高风险 · 先核对环境"}[grade];
    const order={pass:0,info:1,warn:2,danger:3};
    const categories=Object.keys(weights).map(key=>({key,label:labels[key],score:scores[key],maxScore:weights[key],status:findings.filter(f=>f.category===key).reduce((s,f)=>order[f.severity]>order[s]?f.severity:s,"pass")}));
    const open=findings.filter(f=>["danger","warn"].includes(f.severity)&&f.remediation);
    const needDns=[dns.status,rtc.status].includes("leaked")||domestic.isChinaDirect||routing.suspectedSplitTunnel;
    return {score,grade,gradeLabel,ipTierLabel,categories,findings,open,recommendations:[...new Set(open.map(f=>f.remediation))],cliRecommendations:[
      {envKey:"CLAUDE_CODE_PROXY_RESOLVES_HOSTS",envValue:"1",priority:needDns?"required":"recommended",title:"由代理远端解析 DNS",reason:"使用代理时核对远端 DNS 支持，避免本地解析路径偏离预期。"},
      {envKey:"DISABLE_TELEMETRY",envValue:"1",priority:env.hasChineseLanguage||chineseTimezone?"recommended":"optional",title:"关闭非必要遥测",reason:"按需减少非必要环境信息发送。"},
      {envKey:"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",envValue:"1",priority:"optional",title:"减少非核心后台请求",reason:"按需减少后台非核心连接；采用前核对当前 Claude Code 版本支持情况。"}
    ],method:"reference-weights-v1",partial:findings.some(f=>f.id.endsWith("unknown")||f.id==="ip-business")};
  }
  return {assess,weights};
})();
if(typeof module!=="undefined"&&module.exports)module.exports=ClaudeRisk;
