/* Masked report snapshots and locally rendered PNGs. No upload or external image renderer. */
const ClaudeNetworkShare = (()=>{
  const keys=["region","ip","leak","env","routing"],maxima=[25,35,15,15,10];
  const labels=["地区合规","IP 纯净度","防泄露","环境一致","分流路径"];
  const severity=value=>["pass","info","warn","danger"].includes(value)?value:"info";
  const clean=(value,max=180)=>ClaudeNetwork.redact(typeof value==="string"?value.slice(0,max):"");
  const finite=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
  function normalize(report) {
    if(!report||report.version!==2||!report.assessment||!finite(report.assessment.score,100))throw new Error("分享报告格式无效");
    const a=report.assessment;
    if(!Array.isArray(a.categories)||a.categories.length!==5)throw new Error("评分维度不完整");
    const categories=keys.map((key,i)=>{const row=a.categories.find(row=>row?.key===key);if(!row||row.maxScore!==maxima[i]||!finite(row.score,maxima[i]))throw new Error("评分超出范围");return {key,label:labels[i],score:row.score,maxScore:maxima[i],status:severity(row.status)};});
    const time=typeof report.completedAt==="string"&&Number.isFinite(Date.parse(report.completedAt))?new Date(report.completedAt).toISOString():null;
    if(!time)throw new Error("分享报告时间无效");
    const findings=(Array.isArray(a.findings)?a.findings:[]).slice(0,28).map(row=>({id:clean(row.id,50),category:keys.includes(row.category)?row.category:"routing",severity:severity(row.severity),title:clean(row.title,90),detail:clean(row.detail,380),deduction:finite(row.deduction,35)?row.deduction:0,remediation:clean(row.remediation,220)}));
    const open=findings.filter(row=>["warn","danger"].includes(row.severity)&&row.remediation);
    const grade=a.score>=90?"S":a.score>=75?"A":a.score>=55?"B":a.score>=30?"C":"F";
    const gradeLabel={S:"环境优秀 · 风险较低",A:"整体可用 · 少量优化",B:"建议优化 · 关注差异",C:"高风险 · 优先修复",F:"高风险 · 先核对环境"}[grade];
    const geo=report.geo||{},dns=report.dns||{},rtc=report.webrtc||{},domestic=report.domestic||{};
    const cli=(Array.isArray(a.cliRecommendations)?a.cliRecommendations:[]).filter(row=>["CLAUDE_CODE_PROXY_RESOLVES_HOSTS","DISABLE_TELEMETRY","CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"].includes(row.envKey)).slice(0,3).map(row=>({envKey:row.envKey,envValue:"1",priority:["required","recommended","optional"].includes(row.priority)?row.priority:"optional",title:clean(row.title,60),reason:clean(row.reason,180)}));
    return {version:2,type:"claude-network",masked:true,shared:true,startedAt:time,completedAt:time,mainIP:clean(report.mainIP,64),geo:{country:clean(geo.country,2),countryName:clean(geo.countryName,50),city:clean(geo.city,80),region:clean(geo.region,80),org:clean(geo.org),asn:clean(geo.asn,30),timezone:clean(geo.timezone,80),source:clean(geo.source,40),heuristicType:clean(geo.heuristicType,30),intel:{}},ipv4:{},ipv6:{ip:clean(report.ipv6?.ip,64)},edge:{country:clean(report.edge?.country,2)},dns:{resolver:clean(dns.resolver,64),resolverGeo:clean(dns.resolverGeo),clientSubnet:clean(dns.clientSubnet,80),country:clean(dns.country,2),status:["leaked","safe","unknown"].includes(dns.status)?dns.status:"unknown"},webrtc:{addresses:(Array.isArray(rtc.addresses)?rtc.addresses:[]).slice(0,4).map(s=>clean(s,64)),status:["leaked","matched","unknown"].includes(rtc.status)?rtc.status:"unknown",ipDetails:[]},domestic:{ip:clean(domestic.ip,64),locationLabel:clean(domestic.locationLabel),isChinaDirect:domestic.isChinaDirect===true,available:domestic.available===true},env:{timezone:clean(report.env?.timezone,80),language:clean(report.env?.language,30),detectedChineseFonts:[],webViewApp:clean(report.env?.webViewApp,40),webdriver:report.env?.webdriver===true},routing:{endpoints:[],summary:clean(report.routing?.summary,180)},endpoints:(Array.isArray(report.endpoints)?report.endpoints:[]).filter(row=>["claude.ai","api.anthropic.com","platform.claude.com"].includes(row.host)).slice(0,3).map(row=>({host:row.host,connected:row.connected===true,elapsedMs:finite(row.elapsedMs,120000)?row.elapsedMs:0,observable:false,status:null})),exitHistory:{status:["first","same","changed"].includes(report.exitHistory?.status)?report.exitHistory.status:"first"},assessment:{score:a.score,grade,gradeLabel,categories,ipTierLabel:clean(a.ipTierLabel,60),findings,open,partial:a.partial===true,recommendations:open.map(row=>row.remediation),cliRecommendations:cli,method:"reference-weights-v1"},source:clean(report.source,50),partial:report.partial===true};
  }
  function encode(report) {
    const bytes=new TextEncoder().encode(JSON.stringify(normalize(report)));
    if(bytes.length>22000)throw new Error("报告过长，请使用图片分享");
    return btoa(Array.from(bytes,b=>String.fromCharCode(b)).join("")).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
  }
  function decode(token) {
    if(typeof token!=="string"||token.length>30000||!/^[\w-]+$/.test(token))throw new Error("无效分享数据");
    const raw=atob(token.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-token.length%4)%4));
    if(raw.length>22000)throw new Error("分享数据过长");
    return normalize(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(raw,c=>c.charCodeAt(0)))));
  }
  function link(report,base=location.href) {
    const url=new URL(base);if(!["http:","https:"].includes(url.protocol))throw new Error("请在 HTTP 页面分享");
    url.search="";url.hash="network="+encode(report);return url.href;
  }
  function fromLocation() {try{return location.hash.startsWith("#network=")?decode(location.hash.slice(9)):null;}catch(_){return null;} }
  function shareText(report) {
    const r=normalize(report),a=r.assessment;
    return `Claude 环境检测 · ${a.score}/100 · ${a.grade} 级\n${a.gradeLabel}\n主出口：${r.mainIP||"未知"} · ${r.geo.country||"未知"}\n网络类型：${a.ipTierLabel}\n${a.categories.map(row=>`${row.label} ${row.score}/${row.maxScore}`).join(" · ")}\n待处理：${a.open.length} 项${a.partial?" · 含未知情报":""}\n检测时间：${new Date(r.completedAt).toLocaleString("zh-CN",{hour12:false})}\nIP 已脱敏。分数为网络启发式参考，不代表账号可用性。`;
  }
  async function poster(report,{format="portrait",theme="light",base=location.href}={}) {
    const r=normalize(report),a=r.assessment;
    if (typeof QR === "undefined" && typeof PageAssets !== "undefined") await PageAssets.qr();
    const canvas=document.createElement("canvas");canvas.width=1080;canvas.height=format==="square"?1080:1440;
    const ctx=canvas.getContext("2d");if(!ctx)throw new Error("当前浏览器不支持图片生成");
    const dark=theme==="dark",palette={bg:dark?"#11161e":"#f4f6f9",card:dark?"#1d2430":"#ffffff",ink:dark?"#edf1f7":"#20252c",muted:dark?"#a3afbf":"#748090",line:dark?"#313c4c":"#e6ebf0",soft:dark?"#242d3b":"#f5f7fa",blue:"#4b63ff",pass:"#268564",warn:"#ad772b",danger:"#b9504a"};
    const box=(x,y,w,h,radius,fill)=>{ctx.beginPath();ctx.roundRect(x,y,w,h,radius);ctx.fillStyle=fill;ctx.fill();};
    const draw=(value,x,y,size=22,color=palette.ink,weight=400,max=900)=>{ctx.font=`${weight} ${size}px "Microsoft YaHei","PingFang SC",sans-serif`;ctx.fillStyle=color;ctx.textBaseline="middle";let s=String(value||"—");while(s.length>1&&ctx.measureText(s).width>max)s=s.slice(0,-2)+"…";ctx.fillText(s,x,y);};
    const hr=y=>{ctx.fillStyle=palette.line;ctx.fillRect(76,y,928,1);};
    box(0,0,canvas.width,canvas.height,0,palette.bg);box(38,38,1004,canvas.height-76,26,palette.card);
    box(76,76,36,36,10,palette.blue);draw("✓",83,95,25,"#ffffff",700,30);draw("大模型降智检测",126,95,22,palette.ink,650);draw("MODELTOOL · NETWORK REPORT",76,144,13,palette.muted,600);
    draw("Claude 环境检测",76,210,42,palette.ink,700,650);draw(a.gradeLabel,76,266,23,["C","F"].includes(a.grade)?palette.danger:palette.muted,500,620);
    const centerX=908,centerY=224,radius=66;
    ctx.lineWidth=9;ctx.strokeStyle=palette.line;ctx.beginPath();ctx.arc(centerX,centerY,radius,0,Math.PI*2);ctx.stroke();ctx.strokeStyle=palette.ink;ctx.lineCap="round";ctx.beginPath();ctx.arc(centerX,centerY,radius,-Math.PI/2,-Math.PI/2+Math.PI*2*a.score/100);ctx.stroke();
    ctx.textAlign="center";draw(a.score,centerX,215,48,palette.ink,700,120);draw(a.grade+" 级",centerX,256,16,palette.muted,500,120);ctx.textAlign="left";
    draw(`${a.ipTierLabel} · ${a.open.length} 项待处理${a.partial?" · 部分情报未确认":""}`,76,314,18,palette.muted,400,900);
    a.categories.forEach((row,index)=>{const x=76+index*188;draw(row.label,x,370,16,palette.muted,400,174);draw(`${row.score}/${row.maxScore}`,x,409,24,palette.ink,650,174);box(x,439,166,5,3,palette.line);box(x,439,Math.max(1,166*row.score/row.maxScore),5,3,row.status==="danger"?palette.danger:row.status==="warn"?palette.warn:palette.ink);});
    hr(480);draw("国内直连出口",76,521,16,palette.muted);draw(r.domestic.isChinaDirect?r.domestic.ip:"未检出 / 未确认",76,559,23,palette.ink,600,400);draw("海外 / 主出口",568,521,16,palette.muted);draw(r.mainIP,568,559,23,palette.ink,600,420);draw([r.geo.country,r.geo.city,r.geo.asn?"AS"+r.geo.asn:""].filter(Boolean).join(" · "),568,595,15,palette.muted,400,420);
    const footer=canvas.height-215,limit=format==="square"?2:5;
    draw("待处理事项",76,650,23,palette.ink,650,900);
    if(!a.open.length)draw("暂无已确认的待处理事项；未知情报仍应单独复核。",76,701,18,palette.muted,400,880);
    a.open.slice(0,limit).forEach((finding,index)=>{const y=698+index*72;if(y>footer-45)return;box(76,y-17,7,7,4,finding.severity==="danger"?palette.danger:palette.warn);draw(finding.title,96,y-4,20,palette.ink,550,850);draw(finding.remediation,96,y+26,15,palette.muted,400,850);});
    hr(footer);draw("IP 已脱敏 · 用户分享快照",76,footer+42,18,palette.ink,600,680);draw("网络启发式评分，不代表账号、认证或模型可用性。",76,footer+77,15,palette.muted,400,720);draw(new Date(r.completedAt).toLocaleString("zh-CN",{hour12:false}),76,footer+112,15,palette.muted,400,680);
    try{if(typeof QR!=="undefined"){const u=new URL(base),matrix=QR.matrix(u.origin+u.pathname+"?via=qr"),side=112,cell=side/(matrix.length+8),x=868,y=footer+25;box(x,y,side,side,5,"#ffffff");ctx.fillStyle="#20252c";matrix.forEach((row,ry)=>row.forEach((on,rx)=>{if(on)ctx.fillRect(x+(rx+4)*cell,y+(ry+4)*cell,Math.ceil(cell),Math.ceil(cell));}));draw("扫码打开检测工具",856,footer+158,12,palette.muted,400,150);}}catch(_){}
    return canvas;
  }
  function open(report) {
    const safe=normalize(report);document.querySelector("dialog.cn-share")?.close();
    const dialog=document.createElement("dialog");dialog.className="cn-share";dialog.setAttribute("aria-labelledby","cn-share-title");
    dialog.innerHTML=`<header><div><span class="cn-eyebrow">SHARE YOUR REPORT</span><h2 id="cn-share-title">分享网络体检报告</h2></div><button class="cn-share-close" aria-label="关闭分享">×</button></header><div class="cn-share-body"><div class="cn-share-preview" aria-live="polite">正在生成脱敏图片…</div><aside class="cn-share-settings"><h3>图片尺寸</h3><div class="cn-segments" data-setting="format"><button data-value="portrait" class="active">竖版</button><button data-value="square">方形</button></div><h3>图片风格</h3><div class="cn-segments" data-setting="theme"><button data-value="light" class="active">浅色</button><button data-value="dark">深色</button></div><h3>分享文案</h3><textarea readonly aria-label="脱敏分享文案"></textarea><button class="cn-text-button" data-share="text">复制分享文案 ↗</button><p class="cn-share-privacy">图片、文案和链接始终脱敏。链接包含用户提供的报告快照，非服务器认证报告。二维码打开检测工具。${["localhost","127.0.0.1","[::1]"].includes(location.hostname)?"当前为本地预览，链接仅本机可访问；下载图片可直接分享。":""}</p></aside></div><footer><span class="cn-share-status" role="status">图片在本机生成，不上传</span><div class="cn-share-actions"><button class="cn-button cn-button--secondary" data-share="link">复制链接</button><button class="cn-button cn-button--secondary" data-share="image" disabled>复制图片</button><a class="cn-button cn-button--primary" data-share="download" aria-disabled="true">下载图片</a></div></footer>`;
    document.body.appendChild(dialog);dialog.querySelector("textarea").value=shareText(safe);
    const linkGroup=document.createElement("div");linkGroup.className="cn-share-link";
    const linkTitle=document.createElement("h3");linkTitle.textContent="脱敏快照链接";
    const linkInput=document.createElement("input");linkInput.readOnly=true;linkInput.setAttribute("aria-label","脱敏快照链接");
    const previewLink=document.createElement("a");previewLink.textContent="打开分享快照 ↗";previewLink.className="cn-text-button";previewLink.target="_blank";previewLink.rel="noopener noreferrer";
    try{linkInput.value=link(safe);previewLink.href=linkInput.value;}catch(_){linkInput.value="报告过长，请使用图片分享";previewLink.hidden=true;}
    linkGroup.append(linkTitle,linkInput,previewLink);dialog.querySelector(".cn-share-settings").appendChild(linkGroup);
    const count = metric => { if (typeof ShareStats !== "undefined") ShareStats.track(metric, {kind: "network"}); };
    let format="portrait",theme="light",url="",blob=null,revision=0,closed=false;
    const status=message=>{dialog.querySelector(".cn-share-status").textContent=message;};
    const render=async()=>{
      const mine=++revision;blob=null;dialog.querySelector('[data-share="image"]').disabled=true;dialog.querySelector('[data-share="download"]').setAttribute("aria-disabled","true");
      try{
        await document.fonts?.ready;
        const canvas=await poster(safe,{format,theme}),next=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
        if(closed||mine!==revision)return;if(!next)throw new Error("图片生成失败");
        if(url)URL.revokeObjectURL(url);blob=next;url=URL.createObjectURL(blob);
        const image=new Image();image.src=url;image.alt="脱敏的 Claude 网络风险报告";dialog.querySelector(".cn-share-preview").replaceChildren(image);
        const download=dialog.querySelector('[data-share="download"]');download.href=url;download.download=`modeltool-claude-${format}-${safe.completedAt.slice(0,10)}.png`;download.setAttribute("aria-disabled","false");dialog.querySelector('[data-share="image"]').disabled=false;status("图片已生成 · 完整 IP 已隐藏");count("poster");
      }catch(_){if(!closed)status("图片生成失败，可先复制分享文案或链接");}
    };
    const clipboard=async(value,message,metric)=>{try{await navigator.clipboard.writeText(value);status(message);if(metric)count(metric);}catch(_){status("浏览器未允许复制，请手动选择文案或下载图片");}};
    dialog.addEventListener("click",async event=>{
      if(event.target.closest(".cn-share-close")){dialog.close();return;}
      const option=event.target.closest("[data-setting] button");
      if(option){const group=option.closest("[data-setting]");group.querySelectorAll("button").forEach(button=>button.classList.toggle("active",button===option));if(group.dataset.setting==="format")format=option.dataset.value;else theme=option.dataset.value;render();return;}
      const button=event.target.closest("[data-share]");if(!button)return;
      if(button.dataset.share==="text")clipboard(shareText(safe),"已复制脱敏分享文案");
      if(button.dataset.share==="link")try{clipboard(link(safe),"已复制脱敏快照链接","copy");}catch(_){status("报告过长，请使用图片或文案分享");}
      if(button.dataset.share==="download"){if(!blob)event.preventDefault();else count("download");}
      if(button.dataset.share==="image"&&blob)try{await navigator.clipboard.write([new ClipboardItem({"image/png":blob})]);status("已复制脱敏图片");}catch(_){status("浏览器未允许复制图片，请使用下载图片");}
    });
    dialog.addEventListener("close",()=>{closed=true;++revision;if(url)URL.revokeObjectURL(url);dialog.remove();},{once:true});
    dialog.addEventListener("click",event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();}});
    dialog.showModal();render();return dialog;
  }
  return {normalize,encode,decode,link,fromLocation,shareText,poster,open};
})();
if(typeof module!=="undefined"&&module.exports)module.exports=ClaudeNetworkShare;
