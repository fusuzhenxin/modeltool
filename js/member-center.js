/* Public accounts and points. Balances, check-ins and stock are always decided by the server. */
const MemberCenter = (() => {
  const state={auth:null,center:null,catalog:null,tab:'overview',error:'',message:'',challenge:'',retryAt:0,busy:false};
  const E=value=>UI.esc(value);
  const icons={gift:'<path d="M4 10h16v10H4zM3 6h18v4H3zM12 6v14"/><path d="M12 6H8a2.5 2.5 0 1 1 2.5-2.5L12 6Zm0 0h4a2.5 2.5 0 1 0-2.5-2.5L12 6Z"/>',coin:'<circle cx="12" cy="12" r="9"/><path d="m12 6 1.8 3.6 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L6.2 10l4-.6Z"/>',check:'<path d="m5 12 4 4L19 6"/>',calendar:'<rect x="4" y="5" width="16" height="16" rx="3"/><path d="M8 3v4m8-4v4M4 11h16m-11 4 2 2 4-4"/>',arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',list:'<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',spark:'<path d="m12 3 2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6Z"/>',mail:'<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/>',lock:'<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>'};
  const icon=name=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.gift}</svg>`;
  const format=n=>new Intl.NumberFormat('zh-CN').format(n||0);
  const date=n=>new Date(n*1000).toLocaleString('zh-CN',{hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  const logged=()=>!!state.auth?.authenticated;
  const loginURL=()=>`login.html?next=${encodeURIComponent('points.html')}`;
  const safeImage=value=>{try{const u=new URL(value,location.href);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';}catch{return '';}};

  async function api(path,method='GET',body,keepalive=false) {
    const headers=body===undefined?{}:{'Content-Type':'application/json'};
    if(method!=='GET'&&state.auth?.csrf)headers['X-Member-CSRF']=state.auth.csrf;
    const response=await fetch('/api/member/'+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin',cache:'no-store',keepalive});
    const data=await response.json().catch(()=>({}));
    if(!response.ok){if(response.status===401){state.auth={authenticated:false};state.center=null;}throw Object.assign(new Error(typeof data.detail==='string'?data.detail:'操作未完成，请稍后再试'),{status:response.status});}
    return data;
  }
  const visitStorage='modeltool-member-ad-visit-v1';
  function saveVisit(flow){if(flow&&state.adFlow!==flow)return;try{if(flow?.id)sessionStorage.setItem(visitStorage,JSON.stringify({id:flow.id,memberId:flow.memberId,left:flow.left,departed:flow.departed,expires:flow.expires}));else sessionStorage.removeItem(visitStorage);}catch{}}
  function restoreVisit(){try{const flow=JSON.parse(sessionStorage.getItem(visitStorage)||'null');return flow&&typeof flow.id==='string'&&flow.expires*1000>Date.now()?flow:null;}catch{return null;}}
  function clearVisit(flow){if(state.adFlow===flow){state.adFlow=null;saveVisit(null);}}
  function departVisit(flow){
    flow.left=true;saveVisit(flow);
    if(!flow.id||flow.departed)return Promise.resolve();
    if(flow.departing)return flow.departing;
    flow.departing=api('ad-visits/'+flow.id+'/leave','POST',{},true).then(()=>{flow.departed=true;saveVisit(flow);if(flow.opened&&!flow.navigating&&document.visibilityState==='visible'&&document.hasFocus())setTimeout(()=>returnVisit(),0);}).finally(()=>{flow.departing=null;});
    return flow.departing;
  }
  async function returnVisit(){
    const flow=state.adFlow;
    if(!flow?.id||!flow.left||flow.returning||document.visibilityState!=='visible'||!document.hasFocus())return;
    if(!logged()||flow.memberId!==state.auth.member.id){clearVisit(flow);return;}
    flow.returning=true;
    try{
      await departVisit(flow);
      const result=await api('ad-visits/'+flow.id+'/return','POST',{},true);
      clearVisit(flow);await refresh();
      toast(result.points?`浏览完成，+${result.points} 积分`:result.message||(result.already_completed?'这次浏览已处理':'本次未获得积分'));
    }catch(error){
      if(error.status&&error.status<500){clearVisit(flow);toast(error.message,true);}
      else{flow.returning=false;toast('暂时无法核验浏览奖励，返回页面后会再次尝试',true);}
    }
  }
  async function openSponsorVisit(event,link){
    event.preventDefault();event.memberSponsorTaskHandled=true;
    if(state.adOpening)return;
    const href=safeImage(link.href);if(!href)return;
    state.adOpening=true;
    const flow={id:'',memberId:state.auth.member.id,left:false,departed:false};
    state.adFlow=flow;saveVisit(null);
    const popup=window.open('about:blank','_blank');if(popup)popup.opener=null;
    try{
      const visit=await api('ad-visits/start','POST',{token:link.dataset.adToken,view_id:AdAnalytics.view,automated:navigator.webdriver===true});
      if(popup?.closed){clearVisit(flow);toast('浏览页面已关闭，请重新打开赞助内容');return;}
      if(visit.eligible){flow.id=visit.id;flow.expires=visit.expires;saveVisit(flow);}
      else{clearVisit(flow);toast(visit.message);}
      flow.opened=true;
      if(popup&&!popup.closed){popup.location.replace(href);if(document.visibilityState==='hidden'||flow.left){if(visit.eligible)departVisit(flow).catch(()=>{});}}
      else{flow.navigating=true;if(visit.eligible)departVisit(flow).catch(()=>{});location.assign(href);}
    }catch(error){
      clearVisit(flow);
      // A failed reward request still leaves a genuine outbound click in the normal tracker.
      if(typeof AdAnalytics!=='undefined')AdAnalytics.event(link,'click');
      if(popup&&!popup.closed)popup.location.replace(href);else if(!popup)location.assign(href);
      toast('赞助页面已打开，本次未开始积分任务：'+error.message,true);
    }finally{state.adOpening=false;}
  }
  function bindSponsorVisits(){
    if(state.adVisitsBound)return;state.adVisitsBound=true;
    for(const type of ['click','auxclick'])document.addEventListener(type,event=>{
      if(!event.isTrusted||(type==='click'&&event.button!==0)||(type==='auxclick'&&event.button!==1)||!logged()||document.getElementById('member-center')?.dataset.login!=='false'||typeof AdAnalytics==='undefined'||!AdAnalytics.view)return;
      const link=event.target.closest('#app [data-ad-zone] a[data-ad-token]');if(link)openSponsorVisit(event,link);
    },true);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'){if(state.adFlow)departVisit(state.adFlow).catch(()=>{});}else returnVisit();});
    window.addEventListener('blur',()=>{if(state.adFlow)departVisit(state.adFlow).catch(()=>{});});
    window.addEventListener('focus',()=>returnVisit());
    window.addEventListener('pagehide',()=>{if(state.adFlow)departVisit(state.adFlow).catch(()=>{});});
    window.addEventListener('pageshow',()=>returnVisit());
  }
  function page(login=false) {
    return UI.shell('points',`<section class="mc-page-head"><div class="crumb"><a href="index.html">首页</a><span>/</span>${login?'会员登录':'积分兑奖'}</div><h1>${login?'欢迎回来，继续探索':'积分兑奖'}</h1><p>${login?'首次登录即注册，检测工具可免登录使用。':'每天来看看，攒下积分，把喜欢的好礼带回去。'}</p></section><div id="member-center" data-login="${login}" aria-busy="true"><div class="mc-loading" role="status">${icon('spark')}正在准备你的${login?'登录入口':'积分兑奖'}…</div></div>`,{promo:false});
  }
  async function load() {
    [state.auth,state.catalog]=await Promise.all([api('session'),api('catalog')]);
    state.center=logged()?await api('center'):null;
  }
  function toast(message,error=false) {
    const element=document.getElementById('toast');if(!element)return;
    element.textContent=message;element.className='toast'+(error?' error':'');element.hidden=false;
    clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>{element.hidden=true;},4500);
  }
  const forums=[
    {key:'linuxsb', tag:'sb', label:'Linux.SB', badge:'assets/linuxsb.svg'},
    {key:'baipiao', tag:'baipiao', label:'白嫖社区', badge:'assets/baipiao.png'}
  ];
  function forumButton(forum,bind=false) {
    const {key,tag,label,badge}=forum;
    const available=state.catalog[key];
    const title=bind?'绑定 '+label:'使用 '+label+' 登录';
    return `<button class="mc-btn mc-sb-btn" data-mc="${tag}-${bind?'bind':'login'}" type="button"
      aria-label="${title}${available?'':'（暂未开放）'}" ${available?'':'disabled'}>
      <img class="mc-sb-badge" src="${badge}" width="24" height="24" alt=""><span>${bind?title:label}</span>${available?'':'<small>暂未开放</small>'}</button>`;
  }
  function forumProfile(forum) {
    const link=state.center[forum.key];
    return `<div class="mc-sb-profile"><div><strong>${forum.label}</strong><p>${link?E(link.nickname||'论坛账号'):'绑定后可直接登录，积分和记录保留在当前账号。'}</p></div>
      ${link?'<span class="mc-sb-linked">已绑定</span>':forumButton(forum,true)}</div>`;
  }
  async function startForum(forum,bind,button) {
    if(bind&&!window.confirm(`确认将 ${forum.label} 绑定到当前 ModelTool 账号？绑定后可以直接用论坛账号登录。`))return;
    button.disabled=true;
    try {
      const next=UI.safeNext(new URLSearchParams(location.search).get('next')||'points.html');
      const data=await api('oauth/'+forum.key+'/start','POST',{action:bind?'bind':'login',invite_code:bind?'':inviteCode(),next});
      location.assign(data.url);
    }catch(error){button.disabled=false;throw error;}
  }
  function forumResult() {
    const url=new URL(location.href);
    const forum=forums.find(f=>url.searchParams.has(f.tag));
    if(!forum)return;
    const code=url.searchParams.get(forum.tag),label=forum.label;
    const messages=new Map([['bound',label+' 绑定成功'],['cancelled','已取消 '+label+' 授权'],['expired','授权已失效，请重新发起'],
      ['email','请先在白嫖社区验证邮箱，或用原账号登录后在个人资料中绑定。'],
      ['inactive','白嫖社区账号不可用，请先检查社区账号状态。'],
      ['conflict','邮箱或社区账号已被使用。请用原方式登录，在「个人资料」中查看或绑定。'],
      ['disabled','账号已停用，请联系管理员'],['failed',label+' 授权未完成，请稍后重试']]);
    if(!messages.has(code))return;
    url.searchParams.delete(forum.tag);
    history.replaceState(history.state,'',url);
    if(logged()&&document.getElementById('member-center').dataset.login==='false')state.tab='profile';
    if(code==='bound'&&!state.center?.[forum.key])return;
    toast(messages.get(code),!['bound','cancelled'].includes(code));
  }
  function profile() {
    const member=state.center?.member;
    const picture=state.center?.linuxsb?.picture||state.center?.baipiao?.picture;
    return `<aside class="mc-sidebar"><div class="mc-profile"><span class="mc-avatar">${member?E(member.name.slice(-2)):icon('coin')}${picture?`<img src="${E(picture)}" referrerpolicy="no-referrer" alt="" hidden>`:''}</span><strong>${member?E(member.name):'你的探索小金库'}</strong><small>${member?E(member.email):'登录后开启积分之旅'}</small><span class="mc-balance-label">可用积分</span><b class="mc-balance">${member?format(member.balance):'—'}<small>积分</small></b>${member?`<div class="mc-account-stats"><span>累计获得<b>${format(state.center.earned)}</b></span><span>累计使用<b>${format(state.center.spent)}</b></span></div>`:`<a class="mc-btn mc-primary" href="${loginURL()}">登录 / 注册 ${icon('arrow')}</a>`}</div><nav class="mc-side-nav" aria-label="积分兑奖菜单">${[['overview','gift','积分首页'],['lottery','spark','积分抽奖'],['ledger','list','积分明细'],['orders','calendar','兑换记录'],['invite','mail','邀请好友'],['profile','lock','个人资料']].map(([key,symbol,label])=>key==='lottery'?`<a class="mc-side-lottery" href="lottery.html">${icon(symbol)}${label}<span>↗</span></a>`:`<button type="button" data-mc-tab="${key}" aria-current="${state.tab===key?'page':'false'}">${icon(symbol)}${label}<span>›</span></button>`).join('')}</nav><p class="mc-side-note">${icon('lock')}积分跟随账号保存</p>${member?'<button class="mc-logout" type="button" data-mc="logout">退出登录</button>':''}</aside>`;
  }
  function hero() {
    return `<section class="mc-hero"><div><span class="mc-eyebrow">MODELTOOL REWARDS</span><h2>好奇心，也有回礼。</h2><p>签到积攒小确幸，解锁你的下一份惊喜。</p><a href="#mc-shop" class="mc-hero-link">去看看有什么好礼 ${icon('arrow')}</a></div><div class="mc-hero-art" aria-hidden="true"><span class="mc-orbit"></span><span class="mc-coin mc-coin-small">✦</span><span class="mc-gift-box">${icon('gift')}</span><span class="mc-coin mc-coin-main">✦</span><i class="mc-spark-one">✧</i><i class="mc-spark-two">✦</i></div></section>`;
  }
  function lotteryEntry() {
    return `<section class="mc-lottery-entry" aria-labelledby="mc-lottery-title"><span class="mc-lottery-icon">${icon('spark')}</span><div class="mc-lottery-copy"><span>社区福利 · 幸运时刻</span><h2 id="mc-lottery-title">积分抽奖</h2><p>用积分领取幸运编号，查看当期奖池和开奖结果。</p></div><a href="lottery.html" class="mc-btn mc-lottery-cta">去抽奖 ${icon('arrow')}</a></section>`;
  }
  function checkin() {
    const ready=state.center?.checked_in,points=state.catalog.rules.checkin_points;
    const days=state.center?.week||Array.from({length:7},(_,i)=>({date:`第 ${i+1} 天`,checked_in:false}));
    return `<section class="mc-panel mc-checkin"><div class="mc-section-head"><div><span class="mc-section-kicker">每天一点点</span><h2>每日签到 <span>+${points} 积分</span></h2><p>按北京时间每日更新，记得来领取今天的积分。</p></div><button class="mc-btn ${ready?'mc-success':'mc-primary'}" type="button" data-mc="checkin" ${ready?'disabled':''}>${icon(ready?'check':'calendar')}${ready?'今天已签到':logged()?'领取今日积分':'登录并签到'}</button></div><div class="mc-checkin-week">${days.map((d,i)=>`<div class="${d.checked_in?'is-checked':''} ${state.center?.today===d.date?'is-today':''}"><span>${state.center?d.date.slice(5).replace('-','/'):d.date}</span><b>${d.checked_in?icon('check'):icon('coin')}</b><small>${d.checked_in?'已领取':'+'+points}</small></div>`).join('')}</div></section>`;
  }
  function pointCodeEntry() {
    if(!logged())return '';
    return `<section class="mc-panel mc-point-code"><div class="mc-section-head"><div><span class="mc-section-kicker">论坛活动</span><h2>${icon('spark')}兑换积分码</h2><p>输入活动中获得的兑换码，积分会立即存入当前账号。每个兑换码只能使用一次。</p></div></div><form id="mc-point-code-form"><label for="mc-point-code">积分兑换码</label><div class="mc-point-code-row"><input id="mc-point-code" name="code" inputmode="text" autocomplete="off" maxlength="80" placeholder="例如 MT-AB12CD34-EF56GH78" required><button class="mc-btn mc-primary" type="submit">立即兑换</button></div><p class="mc-point-code-status" role="status" aria-live="polite"></p></form></section>`;
  }
  function featuredTasks() {
    const r=state.catalog.rules,p=state.center?.progress||{};
    const card=(type,points,limit,used,title,kicker,description,action,label,unit)=>{
      const done=used>=limit;
      const artwork=type==='invite'?'<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v2"/>':'<path d="m5 3 14 9-6 1-3 6-5-16Z"/><path d="m15 16 4 4M17 3v3m3 2h3"/>';
      return `<article class="mc-feature-card mc-feature-${type}${done?' is-complete':''}"><div class="mc-feature-top"><span class="mc-feature-kicker"><i></i>${kicker}</span><span class="mc-feature-status">${logged()?`今日 ${used} / ${limit} ${unit}`:`每天最多 ${limit} ${unit}`}</span></div><div class="mc-feature-body"><div><h2>${title}</h2><p>${description}</p><strong class="mc-feature-reward">+${points}<small>积分 / ${unit}</small></strong></div><div class="mc-feature-art" aria-hidden="true"><span class="mc-feature-orbit"></span><span class="mc-feature-symbol"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${artwork}</svg></span><span class="mc-feature-coin">✦</span><i class="mc-feature-spark">✧</i></div></div><div class="mc-feature-footer"><span>${type==='invite'?'好友首次注册 · 奖励自动到账':`每天最多 ${limit} 次，同一赞助商每天只算一次`}</span><button type="button" class="mc-feature-cta" data-mc="${action}" ${done?'disabled':''}>${done?'今日已完成':label}${icon(done?'check':'arrow')}</button></div></article>`;
    };
    const cards=(r.invite_points?card('invite',r.invite_points,r.invite_daily_limit,p.invite||0,'邀请好友，一起领奖励','好友同行计划','分享你的专属链接，好友完成注册即得积分。','invite','立即邀请','位'):'')
      +(r.ad_points?card('sponsor',r.ad_points,r.ad_daily_limit,p.ad||0,'浏览赞助内容','赞助商探索计划','点开赞助内容并离开本站 3 秒后返回。','visit-ads','去浏览','次'):'');
    return cards?`<section class="mc-featured-tasks" aria-label="推荐积分活动">${cards}</section>`:'';
  }
  function tasks() {
    const r=state.catalog.rules,p=state.center?.progress||{};
    const item=(symbol,title,points,note,action,done=false)=>`<article><span class="mc-task-icon">${icon(symbol)}</span><div><h3>${title} <b>+${points}</b></h3><p>${note}</p></div>${done?`<span class="mc-done">${icon('check')}已完成</span>`:action}</article>`;
    const button=(action,text)=>`<button class="mc-link" type="button" data-mc="${action}">${text} →</button>`;
    return `<section class="mc-panel"><div class="mc-section-head"><div><span class="mc-section-kicker">探索，也有收获</span><h2>赚取积分</h2></div><span class="mc-subtle">每日任务按北京时间更新</span></div><div class="mc-tasks mc-earn-tasks">`
      +item('mail','新朋友见面礼',r.welcome_points,'首次注册，自动领取。',`<a class="mc-link" href="${loginURL()}">去领取 →</a>`,logged())
      +item('calendar','每天来签到',r.checkin_points,'每天领取一次。',button('checkin','去签到'),state.center?.checked_in)
      +(r.test_points?item('list','完成一次测试',r.test_points,`使用接口完成测试 · 今日 ${p.test||0}/${r.test_daily_limit}。`,`<a class="mc-link" href="basic.html">去测试 →</a>`,(p.test||0)>=r.test_daily_limit):'')
      +(r.profile_points?item('lock','完善个人资料',r.profile_points,'首次填写昵称和简介，领取一次。',button('profile','去完善'),state.center?.profile_rewarded):'')
      +`</div></section>`;
  }
  function shop() {
    const rows=state.catalog.prizes;
    return `<section id="mc-shop" class="mc-shop"><div class="mc-section-head"><div><span class="mc-section-kicker">把积分变成喜欢</span><h2>好礼兑换</h2><p>兑换前请阅读使用说明，积分扣除后可在兑换记录领取。</p></div><span class="mc-shop-count">${rows.length} 款好礼</span></div><div class="mc-prize-grid">${rows.map(prize=>RewardCards.card(prize)).join('')||`<div class="mc-panel mc-empty">${icon('gift')}<h3>好礼正在准备中</h3><p>先签到攒积分，上架后再来挑选。</p></div>`}</div></section>`;
  }
  function invitePage(){
    const r=state.catalog.rules,c=state.center,link=new URL('login.html?invite='+encodeURIComponent(c.invite_code),location.href).href;
    return `<section class="mc-panel mc-invite"><span class="mc-section-kicker">和朋友一起探索</span><h2>邀请好友，每位 +${r.invite_points} 积分</h2><p>好友通过你的专属链接首次注册，奖励自动存入你的账号。每天最多奖励 ${r.invite_daily_limit} 位，已有账号登录不计入邀请。</p><div class="mc-invite-stats"><span>成功邀请<b>${format(c.invite_total)}<small> 人</small></b></span><span>邀请获得<b>${format(c.invite_earned)}<small> 积分</small></b></span></div><label for="mc-invite-link">你的专属邀请链接</label><div class="mc-invite-link"><input id="mc-invite-link" readonly value="${E(link)}"><button class="mc-btn mc-primary" type="button" data-mc="copy-invite">复制邀请链接</button></div></section><section class="mc-panel"><div class="mc-section-head"><h2>我的邀请记录</h2><span class="mc-subtle">最近 50 条</span></div>${c.invitations.length?`<div class="mc-ledger-wrap"><table class="mc-ledger"><thead><tr><th>好友</th><th>注册时间</th><th>奖励</th><th>状态</th></tr></thead><tbody>${c.invitations.map(i=>`<tr><td>${E(i.name)}<br><small>${E(i.email)}</small></td><td>${date(i.created)}</td><td class="mc-positive">+${i.points}</td><td>${i.status==='rewarded'?'已入账':'当日上限 / 奖励已关闭'}</td></tr>`).join('')}</tbody></table></div>`:`<div class="mc-empty">${icon('mail')}<h3>还没有邀请记录</h3><p>把链接分享给朋友，开始一起探索吧。</p></div>`}</section>`;
  }
  function accountForm(){
    const p=state.center.profile;
    return `<section class="mc-panel mc-profile-panel"><div class="mc-section-head"><div><span class="mc-section-kicker">认识一下你</span><h2>个人资料</h2><p>填写昵称和简介，首次完善可获 ${state.catalog.rules.profile_points} 积分。</p></div></div><form id="mc-profile-form"><label for="mc-name">显示昵称</label><input id="mc-name" name="name" value="${E(p.name)}" required minlength="2" maxlength="30" autocomplete="nickname"><label for="mc-bio">个人简介</label><textarea id="mc-bio" name="bio" maxlength="160" placeholder="介绍一下自己，或分享你喜欢的 AI 工具。">${E(p.bio)}</textarea><p class="mc-account-email">${/@(oauth\.linux\.sb|linuxsb\.invalid)$/.test(state.center.member.email)?'虚拟邮箱（不能收信）':'已验证邮箱'}：${E(state.center.member.email)}</p><p class="mc-profile-error" role="alert"></p><button class="mc-btn mc-primary" type="submit">保存资料</button></form>${forums.map(forumProfile).join('')}</section>`;
  }
  function records() {
    if(!logged())return `<section class="mc-panel mc-empty">${icon('lock')}<h2>登录后查看你的记录</h2><p>积分明细和兑换进度，都会保存在账号中。</p><a class="mc-btn mc-primary" href="${loginURL()}">登录 / 注册</a></section>`;
    if(state.tab==='invite')return invitePage();
    if(state.tab==='profile')return accountForm();
    const orders=state.tab==='orders',rows=orders?state.center.redemptions:state.center.ledger;
    return `<section class="mc-panel mc-records"><div class="mc-section-head"><div><span class="mc-section-kicker">每一笔，都有迹可循</span><h2>${orders?'我的兑换':'积分明细'}</h2><p>显示最近 50 条记录。</p></div><span class="mc-record-count">${rows.length} 条</span></div>${rows.length?orders?`<div class="mc-orders">${rows.map(row=>`<article><div class="mc-order-icon">${icon('gift')}</div><div class="mc-order-main"><h3>${E(row.title)} <span class="mc-order-status mc-order-${row.status}">${{delivered:'已发放',pending:'待发放',cancelled:'已退回积分'}[row.status]}</span></h3><small>${date(row.created)} · 兑换编号 ${E(row.id.slice(-8))}</small>${row.delivery?`<div class="mc-delivery"><code>${E(row.delivery)}</code><button class="mc-link" type="button" data-mc-copy="${E(row.id)}">复制</button></div>`:''}<p>${row.status==='pending'?'工作人员正在准备，请留意此处发放结果。':row.status==='cancelled'?'本次兑换已取消，积分已原路退回。':E(row.instructions||'奖品已发放，请按说明使用。')}</p></div><strong>−${format(row.cost)}<small>积分</small></strong></article>`).join('')}</div>`:`<div class="mc-ledger-wrap"><table class="mc-ledger"><thead><tr><th>积分来源 / 用途</th><th>时间</th><th>变动</th><th>变动后余额</th></tr></thead><tbody>${rows.map(row=>`<tr><td>${E(row.reason)}</td><td>${date(row.created)}</td><td class="${row.delta>0?'mc-positive':''}">${row.delta>0?'+':''}${format(row.delta)}</td><td>${format(row.balance)}</td></tr>`).join('')}</tbody></table></div>`:`<div class="mc-empty">${icon(orders?'gift':'coin')}<h3>${orders?'还没有兑换记录':'还没有积分记录'}</h3><p>${orders?'去好礼兑换，挑一份喜欢的礼物吧。':'每天签到，开始积攒第一份惊喜。'}</p><button type="button" class="mc-btn mc-primary" data-mc-tab="overview">返回积分首页</button></div>`}</section>`;
  }
  function rules() {
    return `<section class="mc-rules" id="mc-rules"><h3>${icon('coin')}积分小贴士</h3><p>积分仅用于本站活动兑换，不支持提现或转让。签到以北京时间自然日计算，每天一次；兑换以实际库存为准。兑换码发放后不支持退回，人工发放前取消兑换会退回积分。检测工具无需登录，登录仅用于积分与奖品权益。</p></section>`;
  }
  function inviteCode(){const value=new URLSearchParams(location.search).get('invite')||'';return /^[a-f0-9]{24}$/.test(value)?value:'';}
  function renderLogin() {
    if(logged())return `<div class="mc-login-layout"><section class="mc-login-story"><span class="mc-eyebrow">WELCOME TO MODELTOOL</span><h2>探索的每一步，<br>都值得被记录。</h2><p>你的积分、签到与奖品，在这里相聚。</p><span class="mc-login-coin" aria-hidden="true">✦</span></section><section class="mc-login-card mc-login-ready"><span class="mc-avatar">${icon('check')}</span><h2>你已经登录啦</h2><p>${E(state.auth.member.email)}</p><a class="mc-btn mc-primary" href="${E(UI.safeNext(new URLSearchParams(location.search).get('next')||'points.html'))}">进入积分兑奖 ${icon('arrow')}</a><button class="mc-link" data-mc="logout" type="button">切换账号</button></section></div>`;
    return `<div class="mc-login-layout"><section class="mc-login-story"><span class="mc-eyebrow">WELCOME TO MODELTOOL</span><h2>探索的每一步，<br>都值得被记录。</h2><p>登录后，积分与兑换记录随账号保存。</p><ul><li>${icon('coin')}首次注册赠 ${state.catalog.rules.welcome_points} 积分</li><li>${icon('calendar')}每天签到领 ${state.catalog.rules.checkin_points} 积分</li><li>${icon('gift')}积分兑换专属好礼</li></ul><span class="mc-login-coin" aria-hidden="true">✦</span></section><section class="mc-login-card"><span class="mc-login-icon">${icon('mail')}</span><h2>邮箱登录 / 注册</h2><p>不用记密码，验证码就是你的通行证。</p>${inviteCode()?'<p class="mc-invite-notice">你正在通过好友的邀请注册，完成验证后好友将获得邀请奖励。</p>':''}<form id="mc-login-form"><label for="mc-email">邮箱地址</label><div class="mc-input-wrap">${icon('mail')}<input id="mc-email" type="email" name="email" autocomplete="email" placeholder="请输入你的邮箱" required maxlength="254"></div><label for="mc-code">邮箱验证码</label><div class="mc-code-row"><input id="mc-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="6 位验证码" required ${state.challenge?'':'disabled'}><button type="button" class="mc-send-code" data-mc="send-code">获取验证码</button></div><p class="mc-form-status" role="status" aria-live="polite"></p><button class="mc-btn mc-primary mc-login-submit" type="submit" ${state.challenge?'':'disabled'}>登录 / 注册 ${icon('arrow')}</button><p class="mc-login-footnote">首次验证自动注册，已有账号直接登录。邮箱仅用于身份验证与账号服务。登录前请阅读<a href="privacy.html#data" target="_blank" rel="noopener noreferrer">隐私政策</a>，了解账号、积分和邀请关系的处理；不登录仍可使用检测。</p></form>
      <div class="mc-sb-login"><div class="mc-sb-divider">其他登录方式</div><div class="mc-forum-options">${forums.map(f=>forumButton(f)).join('')}</div>
      <p>已有账号？请先用原方式登录，再到「个人资料」绑定社区账号，保留原有积分。</p></div>
      <a class="mc-login-back" href="index.html">暂不登录，继续使用检测工具 →</a></section></div>`;
  }
  function paint() {
    const root=document.getElementById('member-center');if(!root)return;
    root.setAttribute('aria-busy','false');
    if(state.error&&!state.catalog){root.innerHTML=`<div class="mc-panel mc-empty"><h2>暂时无法加载</h2><p>${E(state.error)}</p><button class="mc-btn mc-primary" data-mc="retry">重新加载</button></div>`;return;}
    root.innerHTML=root.dataset.login==='true'?renderLogin():`<div class="mc-layout">${profile()}<div class="mc-main">${state.tab==='overview'?lotteryEntry()+hero()+featuredTasks()+checkin()+pointCodeEntry()+tasks()+shop():records()}${rules()}</div></div><dialog class="mc-confirm" id="mc-confirm"><form method="dialog"><button class="mc-modal-close" aria-label="关闭兑换确认">×</button></form><div id="mc-confirm-body"></div></dialog>`;
    countdown();
  }
  async function refresh(){state.error='';await load();paint();}
  function countdown(){
    const button=document.querySelector('[data-mc="send-code"]');if(!button)return;
    const seconds=Math.max(0,Math.ceil((state.retryAt-Date.now())/1000));button.disabled=state.busy||seconds>0;button.textContent=seconds?`${seconds} 秒后重发`:'获取验证码';
  }
  async function sendCode() {
    const email=document.getElementById('mc-email');if(!email.reportValidity()||state.busy||state.retryAt>Date.now())return;
    const note=document.querySelector('.mc-form-status');state.busy=true;countdown();note.textContent='正在发送验证码…';note.classList.remove('is-error');
    try{const data=await api('code','POST',{email:email.value.trim(),invite_code:inviteCode()});state.challenge=data.challenge;state.email=email.value.trim();state.retryAt=Date.now()+data.retry_after*1000;document.getElementById('mc-code').disabled=false;document.querySelector('.mc-login-submit').disabled=false;note.textContent='验证码已发送，10 分钟内有效，请查看邮箱。';document.getElementById('mc-code').focus();}
    catch(error){note.textContent=error.message;note.classList.add('is-error');}
    finally{state.busy=false;countdown();}
  }
  async function verify(event) {
    event.preventDefault();if(state.busy||!state.challenge)return;
    const note=document.querySelector('.mc-form-status'),button=document.querySelector('.mc-login-submit');
    if(document.getElementById('mc-email').value.trim()!==state.email){note.textContent='邮箱已更改，请重新获取验证码。';note.classList.add('is-error');return;}
    state.busy=true;button.disabled=true;note.textContent='正在验证…';
    try{state.auth=await api('verify','POST',{challenge:state.challenge,code:document.getElementById('mc-code').value.trim()});location.assign(UI.safeNext(new URLSearchParams(location.search).get('next')||'points.html'));}
    catch(error){note.textContent=error.message;note.classList.add('is-error');button.disabled=false;}
    finally{state.busy=false;}
  }
  function confirmPrize(id) {
    if(!logged()){location.assign(loginURL());return;}
    const prize=state.catalog.prizes.find(row=>row.id===id);if(!prize)return;
    const enough=state.center.member.balance>=prize.cost;
    state.pending={prize_id:id,expected_cost:prize.cost,request_id:crypto.randomUUID().replaceAll('-','')};
    document.getElementById('mc-confirm-body').innerHTML=`<span class="mc-modal-icon">${icon('gift')}</span><h2>确认兑换这份好礼？</h2><h3>${E(prize.title)}</h3><p>${E(prize.description)}</p><div class="mc-modal-cost"><span>本次使用</span><strong>${format(prize.cost)} 积分</strong></div><small>当前余额 ${format(state.center.member.balance)} 积分${enough?' · 兑换后剩余 '+format(state.center.member.balance-prize.cost)+' 积分':''}</small><div class="mc-modal-instructions">${E(prize.instructions||'兑换后请到兑换记录中查看发放结果。')}</div><p class="mc-modal-error" role="alert"></p><button class="mc-btn mc-primary" type="button" data-mc="confirm-redeem" ${enough?'':'disabled'}>${enough?'确认兑换':'积分不足，先去签到吧'}</button>`;
    document.getElementById('mc-confirm').showModal();
  }
  async function action(name,button) {
    const forum=forums.find(f=>name===f.tag+'-login'||name===f.tag+'-bind');
    if(forum)return startForum(forum,name===forum.tag+'-bind',button);
    if(name==='send-code')return sendCode();
    if(name==='invite'||name==='profile'){
      if(!logged()){location.assign(loginURL());return;}
      state.tab=name;paint();return;
    }
    if(name==='copy-invite'){await navigator.clipboard.writeText(document.getElementById('mc-invite-link').value);toast('邀请链接已复制');return;}
    if(name==='visit-ads'){
      if(!logged()){location.assign(loginURL());return;}
      const ad=document.querySelector('.ad-zone--hero a[data-ad-token],.ad-zone a[data-ad-token]');
      if(ad){const zone=ad.closest('.ad-zone');zone?.classList.add('mc-sponsor-spotlight');clearTimeout(state.spotlightTimer);state.spotlightTimer=setTimeout(()=>zone?.classList.remove('mc-sponsor-spotlight'),6000);ad.scrollIntoView({behavior:'smooth',block:'center'});toast(`点击赞助商卡片，离开本站至少 3 秒后返回，领取 ${state.catalog.rules.ad_points} 积分`);}
      else toast('暂时没有可参与积分活动的广告，请稍后再来');return;
    }
    if(name==='retry')return refresh();
    if(name==='logout'){await api('logout','POST',{});if(state.adFlow)clearVisit(state.adFlow);state.challenge='';state.auth={authenticated:false};state.center=null;paint();toast('已退出登录');return;}
    if(name==='checkin'){
      if(!logged()){location.assign(loginURL());return;}
      button.disabled=true;
      try{const data=await api('checkin','POST',{});await refresh();toast(data.credited?`签到成功，+${data.points} 积分`:'今天已经签过到啦');}catch(error){button.disabled=false;throw error;}
    }
    if(name==='confirm-redeem'){
      button.disabled=true;
      try{await api('redeem','POST',state.pending);document.getElementById('mc-confirm').close();state.tab='orders';
        try{await refresh();toast('兑换成功，请查看发放结果');}catch{toast('兑换已成功，请刷新页面查看兑换记录');}
      }catch(error){document.querySelector('.mc-modal-error').textContent=error.message;button.disabled=false;}
    }
  }
  async function mount() {
    const root=document.getElementById('member-center');if(!root||root.dataset.bound)return;root.dataset.bound='1';
    root.addEventListener('load',event=>{if(event.target.matches?.('.mc-avatar img'))event.target.hidden=false;},true);
    root.addEventListener('submit',async event=>{
      if(event.target.id==='mc-login-form')return verify(event);
      if(event.target.id==='mc-profile-form'){
        event.preventDefault();const form=event.target,button=form.querySelector('[type=submit]');button.disabled=true;
        try{const f=new FormData(form),data=await api('profile','PUT',{name:f.get('name'),bio:f.get('bio')});await refresh();toast(data.points?'资料已保存，+'+data.points+' 积分':'资料已保存');}
        catch(error){form.querySelector('.mc-profile-error').textContent=error.message;button.disabled=false;}
      }
      if(event.target.id==='mc-point-code-form'){
        event.preventDefault();
        const form=event.target,button=form.querySelector('[type=submit]'),note=form.querySelector('.mc-point-code-status');
        button.disabled=true;note.textContent='正在核验兑换码…';note.classList.remove('is-error');
        try{const data=await api('points/redeem','POST',{code:form.elements.code.value.trim()});form.reset();await refresh();toast(`兑换成功，+${format(data.points)} 积分`);}
        catch(error){note.textContent=error.message;note.classList.add('is-error');}
        finally{button.disabled=false;}
      }
    });
    root.addEventListener('click',event=>{
      const target=event.target.closest('[data-mc],[data-mc-tab],[data-mc-prize],[data-mc-copy]');if(!target||target.disabled)return;
      if(target.dataset.mcTab){state.tab=target.dataset.mcTab;paint();return;}
      if(target.dataset.mcPrize)return confirmPrize(target.dataset.mcPrize);
      if(target.dataset.mcCopy){const row=state.center?.redemptions.find(row=>row.id===target.dataset.mcCopy);if(row)navigator.clipboard.writeText(row.delivery).then(()=>toast('已复制奖品信息')).catch(()=>toast('请手动选择并复制',true));return;}
      action(target.dataset.mc,target).catch(error=>toast(error.message,true));
    });
    clearInterval(state.timer);state.timer=setInterval(countdown,1000);
    if(state.focusHandler)window.removeEventListener('focus',state.focusHandler);
    state.focusHandler=()=>{if(!state.adFlow&&document.getElementById('member-center')?.dataset.login==='false'&&state.tab!=='profile'&&!document.getElementById('mc-confirm')?.open)refresh().catch(()=>{});};
    window.addEventListener('focus',state.focusHandler);
    window.addEventListener('pagehide',()=>clearInterval(state.timer),{once:true});
    try{await load();forumResult();paint();state.adFlow=restoreVisit();bindSponsorVisits();await returnVisit();}catch(error){state.error=error.message;paint();}
  }
  return {state,page,mount,safeImage};
})();
Pages.points=()=>MemberCenter.page(false);
Pages.login=()=>MemberCenter.page(true);
Pages.mount.points=()=>MemberCenter.mount();
Pages.mount.login=()=>MemberCenter.mount();
if(typeof module!=='undefined'&&module.exports)module.exports=MemberCenter;
