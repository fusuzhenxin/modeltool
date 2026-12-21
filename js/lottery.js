/* Round-based points lottery. Participation and results are decided by the server. */
const Lottery = (() => {
  const state={catalog:null,auth:null,mine:null,round:null,tab:'current',quantity:1,error:'',busy:false,confirmation:null};
  const E=value=>UI.esc(value),N=value=>new Intl.NumberFormat('zh-CN').format(value||0);
  const labels={scheduled:'即将开始',open:'报名进行中',closed:'报名已截止',revealing:'等待结果公开',completed:'已开奖',cancelled:'已取消'};
  const date=value=>new Date(value*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  const ticket=value=>String(value).padStart(6,'0');
  const gift='<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M9 21h30v20H9zM6 13h36v8H6zM24 13v28"/><path d="M24 13h-8a5 5 0 1 1 5-5l3 5Zm0 0h8a5 5 0 1 0-5-5l-3 5Z"/></svg>';
  const login=()=>location.assign('login.html?next=lottery.html');
  async function request(path,method='GET',body){
    const headers=body===undefined?{}:{'Content-Type':'application/json'};
    if(method!=='GET'&&state.auth?.csrf)headers['X-Member-CSRF']=state.auth.csrf;
    const response=await fetch('/api/'+path,{method,headers,credentials:'same-origin',cache:'no-store',body:body===undefined?undefined:JSON.stringify(body)});
    const data=await response.json().catch(()=>({}));
    if(!response.ok){if(response.status===401)state.auth={authenticated:false};throw new Error(typeof data.detail==='string'?data.detail:(data.errors||[]).map(e=>e.message).join('；')||'操作未完成，请稍后重试');}
    return data;
  }
  const owned=()=>state.mine?.entries.filter(entry=>entry.round_id===state.round?.id)||[];
  function countdown(){
    const round=state.round;if(!round)return '暂无开放轮次';
    const current=Date.now()/1000;
    let target,label;
    if(round.status==='scheduled'){target=round.opens_at;label='距离开始';}
    else if(round.status==='open'){target=round.closes_at;label='距离截止';}
    else if(round.status==='closed'){target=round.draw_at;label='距离开奖';}
    else if(round.status==='revealing'){target=round.reveal_at;label='距离公开';}
    else return labels[round.status]||'等待更新';
    const seconds=Math.max(0,Math.floor(target-current));
    if(!seconds)return '状态更新中…';
    const days=Math.floor(seconds/86400),hours=Math.floor(seconds%86400/3600),minutes=Math.floor(seconds%3600/60);
    return `${label} ${days?days+'天 ':''}${[hours,minutes,seconds%60].map(n=>String(n).padStart(2,'0')).join(':')}`;
  }
  function statusStrip(){
    const round=state.round;
    if(!round)return '';
    return `<div class="lt-status-bar"><span class="lt-status lt-status--${E(round.status)}"><i></i>${E(labels[round.status])}</span><span>报名截止 <b>${date(round.closes_at)}</b></span><span>开奖 <b>${date(round.draw_at)}</b></span><span>结果公开 <b>${date(round.reveal_at)}</b></span><strong data-lt-countdown>${E(countdown())}</strong></div>`;
  }
  function pool(){
    const round=state.round;
    const image=round.image?`<img src="${E(round.image)}" alt="${E(round.prize_title)}">`:gift;
    return `<section class="lt-pool"><div class="lt-pool-top"><div><span class="lt-eyebrow">本轮奖池 / THE PRIZE POOL</span><h2>${E(round.title)}</h2><p>${E(round.description||'每一份参与，都让下一份惊喜更近一点。')}</p></div><span class="lt-round-label">ROUND · ${E(round.id.slice(-6).toUpperCase())}</span></div><div class="lt-prize-feature"><div class="lt-prize-art">${image}<span class="lt-art-spark">✧</span></div><div class="lt-prize-copy"><span class="lt-prize-category">${E(round.sponsor||'ModelTool 社区福利')}</span><h3>${E(round.prize_title)}</h3><div class="lt-prize-value">${E(round.prize_value||'探索好礼')}<span>× ${round.prize_count} 份</span></div>${round.sponsor_url?`<a class="lt-text-link" href="${E(round.sponsor_url)}" target="_blank" rel="noopener noreferrer sponsored">了解奖品提供方 ↗</a>`:'<p>用积攒的积分，参与这一轮幸运抽取。</p>'}</div><div class="lt-pool-cta"><button class="lt-button lt-primary" data-lt="join" ${round.status!=='open'?'disabled':''}>${round.status==='open'?(state.auth?.authenticated?'立即参与抽奖':'登录后参与'):(labels[round.status]||'暂不可参与')}<span>↗</span></button><small>${round.points?`${N(round.points)} 积分 / 份`:'本轮免费参与'} · 每人最多 ${round.per_member_limit} 份</small></div></div><div class="lt-stats">${[['奖品数量',round.prize_count,'份'],['当前参与',round.participants,'人'],['总抽奖份额',round.tickets,'份'],['每次参与',round.points,'积分']].map(([label,value,unit])=>`<div><span>${label}</span><strong>${N(value)}<small>${unit}</small></strong></div>`).join('')}</div></section>`;
  }
  function personal(){
    const round=state.round,entries=owned(),balance=state.mine?.balance??state.auth?.member?.balance;
    const remaining=Math.max(0,round.per_member_limit-entries.length),available=round.status==='open'&&remaining>0;
    return `<section class="lt-panel lt-personal"><div class="lt-section-title"><h2>我的抽奖</h2><span>YOUR LUCKY NUMBERS</span></div><div class="lt-account-stats"><div><span>当前积分</span><b>${balance===undefined?'—':N(balance)}</b></div><div><span>本轮已参与</span><b>${entries.length}<small> / ${round.per_member_limit}</small></b></div><div><span>每份消耗</span><b>${N(round.points)}<small> 积分</small></b></div></div><div class="lt-ticket-heading"><strong>我的抽奖编号</strong><span>${entries.length?'开奖后在这里查看结果':'参与后自动获得专属编号'}</span></div><div class="lt-tickets">${entries.length?entries.map(entry=>`<span class="lt-ticket ${entry.result==='won'?'is-winner':''}"><small>NO.</small>${ticket(entry.number)}${entry.result==='won'?'<b>中奖</b>':''}</span>`).join(''):`<div class="lt-no-tickets"><span>✧</span><p>${state.auth?.authenticated?'这一轮的幸运编号，正等着你。':'登录后查看你的抽奖编号'}</p></div>`}</div><div class="lt-join-row"><div class="lt-stepper"><button type="button" data-lt="minus" aria-label="减少抽奖份数" ${!available?'disabled':''}>−</button><input type="number" id="lt-quantity" aria-label="抽奖份数" min="1" max="${remaining||1}" value="${state.quantity}" ${!available?'disabled':''}><button type="button" data-lt="plus" aria-label="增加抽奖份数" ${!available?'disabled':''}>＋</button></div><button class="lt-button lt-primary" data-lt="join" ${!available?'disabled':''}>${state.auth?.authenticated?'确认参与':'登录参与'} <span data-lt-cost>${N(state.quantity*round.points)} 积分</span></button></div><p class="lt-fine-print">每个编号独立参与抽取，增加份额可增加机会，但不保证中奖。${round.unique_winners?'本轮每位用户最多中奖一次。':'本轮允许同一用户多个编号中奖。'}</p><a class="lt-text-link" href="points.html">去积分中心赚取积分 →</a></section>`;
  }
  function rules(){
    const round=state.round;
    const items=[['每份参与消耗',round.points+' 积分'],['每人份额上限',round.per_member_limit+' 份'],['中奖限制',round.unique_winners?'每人最多中奖一次':'每个编号独立中奖'],['报名开始',date(round.opens_at)],['报名截止',date(round.closes_at)],['开奖时间',date(round.draw_at)],['结果公开',date(round.reveal_at)],['奖品发放',round.delivery_kind==='code'?'中奖后自动发码':'中奖后由运营发放']];
    return `<section class="lt-panel"><div class="lt-section-title"><h2>本轮规则</h2><span>北京时间 UTC+8</span></div><dl class="lt-rules">${items.map(([label,value])=>`<div><dt>${label}</dt><dd>${E(value)}</dd></div>`).join('')}</dl><div class="lt-rule-note"><b>先报名，后开奖</b><p>截止后停止报名，按设定时间${round.automatic?'自动':'由运营'}开奖。活动取消时，参与积分原路退回；正常开奖后未中奖不退积分。</p></div></section>`;
  }
  function results(){
    const round=state.round;
    if(round.status==='cancelled')return `<section class="lt-panel lt-notice"><h2>本轮活动已取消</h2><p>${E(round.cancellation_reason)}。已参与用户的积分已退回，可前往积分明细查看。</p></section>`;
    if(round.status!=='completed')return '';
    return `<section class="lt-panel lt-results"><div class="lt-section-title"><h2>本轮中奖名单</h2><span>${round.winners.length} 份幸运已揭晓</span></div><div class="lt-winner-grid">${round.winners.map(win=>`<div><span>✦</span><b>${E(win.name)}</b><strong>NO. ${ticket(win.number)}</strong></div>`).join('')||'<p class="lt-muted">本轮没有有效参与编号，未产生中奖者。</p>'}</div><p class="lt-fine-print">中奖者可在“我的记录”中查看领取内容。${round.winners.length<round.prize_count?'有效参与不足时，剩余奖品不产生中奖记录。':''}</p></section>`;
  }
  function transparency(){
    const round=state.round;
    return `<section class="lt-panel lt-transparency"><div class="lt-section-title"><div><span class="lt-eyebrow">A DRAW YOU CAN VERIFY</span><h2>开奖有据，幸运可查。</h2></div><span class="lt-verify-icon">⌘</span></div><p>发布时确定随机种子承诺，截止后固定报名快照，按 SHA-256 与 Fisher–Yates 算法抽取。结果公开后可下载脱敏数据，独立复算中奖编号。</p><div class="lt-proof-grid"><div><span>随机种子承诺 · SHA-256</span><code>${E(round.commitment)}</code></div><div><span>报名快照摘要</span><code>${E(round.snapshot_hash||'报名截止并开奖后公开')}</code></div></div>${round.status==='completed'?`<div class="lt-proof-actions"><button class="lt-button lt-secondary" data-lt="proof">下载验证数据 ↓</button><button class="lt-text-link" data-lt="verify">在浏览器复算结果 ↗</button><span id="lt-verify-result" role="status"></span></div>`:'<p class="lt-fine-print">随机种子与编号快照将在结果公开后展示；当前不会公开任何奖品兑换码。</p>'}</section>`;
  }
  function records(){
    if(!state.auth?.authenticated)return `<section class="lt-panel lt-empty">${gift}<h2>登录后，查看属于你的幸运</h2><p>参与编号、中奖结果和奖品领取内容都会保存在账号中。</p><a class="lt-button lt-primary" href="login.html?next=lottery.html">登录 / 注册 →</a></section>`;
    const entries=state.mine?.entries||[];
    return `<section class="lt-panel"><div class="lt-section-title"><h2>我的参与记录</h2><span>展示最近 ${Math.min(entries.length,200)} 条编号记录</span></div><div class="lt-records">${entries.slice(0,200).map(entry=>`<article><div><span class="lt-record-mark ${entry.result==='won'?'is-winner':''}">${entry.result==='won'?'✦':'#'}</span><div><h3>${E(entry.round_title)}</h3><p>NO. ${ticket(entry.number)} · ${date(entry.created)}</p></div></div><span class="lt-result-tag ${entry.result==='won'?'is-winner':''}">${({pending:'等待开奖',won:'恭喜中奖',not_won:'未中奖',cancelled:'已取消 · 积分退回'})[entry.result]}</span>${entry.result==='won'?`<details class="lt-delivery"><summary>${entry.delivery_status==='delivered'?'查看奖品领取内容':'奖品待发放'}</summary><h4>${E(entry.prize_title)}</h4>${entry.delivery?`<pre>${E(entry.delivery)}</pre>`:'<p>运营正在准备你的奖品，请稍后回来查看。</p>'}<p>${E(entry.instructions)}</p></details>`:''}</article>`).join('')||'<div class="lt-empty"><h3>还没有参与记录</h3><p>挑选当前轮次，领取你的第一个抽奖编号。</p><button class="lt-button lt-secondary" data-lt="current">去参与 →</button></div>'}</div></section>`;
  }
  function history(){
    const history=state.catalog?.history||[];
    return `<section class="lt-panel"><div class="lt-section-title"><h2>历史开奖</h2><span>记录每一轮幸运时刻</span></div><div class="lt-history-grid">${history.map(round=>`<article class="lt-history-card"><div><span class="lt-history-gift">${gift}</span><span class="lt-status lt-status--${E(round.status)}"><i></i>${E(labels[round.status])}</span></div><h3>${E(round.title)}</h3><p>${E(round.prize_title)}</p><div class="lt-history-numbers"><span>奖品<b>${round.prize_count} 份</b></span><span>参与份额<b>${N(round.tickets)}</b></span><span>中奖编号<b>${round.winners.length}</b></span></div><footer><span>${date(round.draw_at)}</span><button class="lt-text-link" data-lt="round" data-id="${E(round.id)}">查看详情 ↗</button></footer></article>`).join('')||'<div class="lt-empty"><h3>幸运正在酝酿</h3><p>首轮开奖后，结果将在这里展示。</p></div>'}</div></section>`;
  }
  function paint(){
    const host=document.getElementById('lottery-content');if(!host)return;
    if(!state.catalog){host.innerHTML=`<div class="lt-panel lt-empty" role="status">${state.error?`<h2>抽奖信息暂时未能加载</h2><p>${E(state.error)}</p><button class="lt-button lt-secondary" data-lt="refresh">重新加载</button>`:'正在准备本轮的幸运补给…'}</div>`;return;}
    const balance=state.mine?.balance??state.auth?.member?.balance;
    const body=state.tab==='records'?records():state.tab==='history'?history():state.round?statusStrip()+pool()+results()+`<div class="lt-two-column">${personal()}${rules()}</div>`+transparency():`<section class="lt-panel lt-empty">${gift}<h2>下一轮惊喜，正在准备中</h2><p>暂时没有开放的抽奖活动，先去积分中心攒一点幸运。</p><a class="lt-button lt-primary" href="points.html">前往积分中心 →</a></section>`;
    host.innerHTML=`<div class="lt-tab-bar"><nav aria-label="抽奖页面切换">${[['current','当前轮次'],['records','我的记录'],['history','历史开奖']].map(([key,label])=>`<button data-lt-tab="${key}" aria-current="${state.tab===key?'page':'false'}">${label}</button>`).join('')}</nav><a class="lt-balance" href="points.html">${state.auth?.authenticated?`我的积分 <b>${N(balance)}</b><span>＋</span>`:'登录查看积分 →'}</a></div>${state.catalog.rounds.length>1&&state.tab==='current'?`<label class="lt-round-picker">选择轮次<select id="lt-round">${state.catalog.rounds.map(round=>`<option value="${E(round.id)}" ${state.round?.id===round.id?'selected':''}>${E(round.title)}</option>`).join('')}</select></label>`:''}${state.error?`<div class="lt-error" role="alert">${E(state.error)}</div>`:''}${body}`;
    host.setAttribute('aria-busy','false');
  }
  async function refresh(){
    const [catalog,auth]=await Promise.all([request('public/lottery'),request('member/session')]);
    state.catalog=catalog;state.auth=auth;
    state.mine=auth.authenticated?await request('member/lottery'):null;
    const id=state.round?.id||new URLSearchParams(location.search).get('round');
    state.round=[...catalog.rounds,...catalog.history].find(round=>round.id===id)||catalog.current;
    state.quantity=Math.max(1,Math.min(state.quantity,(state.round?.per_member_limit||1)-owned().length));
    state.error='';paint();
  }
  function confirm(){
    if(!state.auth?.authenticated){login();return;}
    const round=state.round;if(!round||round.status!=='open')return;
    const remaining=round.per_member_limit-owned().length;
    if(remaining<1)throw new Error('本轮参与次数已用完');
    state.quantity=Math.max(1,Math.min(state.quantity,remaining));
    const cost=state.quantity*round.points;
    if(state.mine.balance<cost)throw new Error('积分不足，先去积分中心领取签到或完成任务吧');
    state.confirmation={id:round.id,quantity:state.quantity,expected_points:round.points,request_id:crypto.randomUUID()};
    const dialog=document.getElementById('lt-confirm');
    dialog.innerHTML=`<button class="lt-dialog-close" data-lt="close" aria-label="关闭参与确认">×</button><span class="lt-dialog-gift">${gift}</span><h2>为这一轮，添一份幸运。</h2><p>${E(round.title)}</p><div class="lt-confirm-stats"><span>参与份额<b>${state.quantity} 份</b></span><span>本次消耗<b>${N(cost)} 积分</b></span></div><p class="lt-fine-print">确认后立即扣除积分并生成编号。参与不保证中奖；正常开奖后不退积分，活动取消则原路退回。</p><div class="lt-dialog-error" role="alert"></div><button class="lt-button lt-primary" data-lt="submit">确认参与 · ${N(cost)} 积分</button><button class="lt-text-link" data-lt="close">再想一想</button>`;
    dialog.showModal();
  }
  async function submit(button){
    if(state.busy||!state.confirmation)return;
    state.busy=true;button.disabled=true;
    try{
      const {id,...body}=state.confirmation;
      await request('member/lottery/'+encodeURIComponent(id)+'/join','POST',body);
      document.getElementById('lt-confirm').close();state.confirmation=null;
      await refresh();UI.toast('参与成功，抽奖编号已放入“我的抽奖”');
    }catch(error){document.querySelector('#lt-confirm .lt-dialog-error').textContent=error.message;}
    finally{state.busy=false;button.disabled=false;}
  }
  async function proof(verify,button){
    const round=state.round;if(!round||round.status!=='completed')return;
    button.disabled=true;
    try{
      const data=await request('public/lottery/'+encodeURIComponent(round.id)+'/proof');
      if(!verify){UI.download('lottery-'+round.id+'-proof.json',data);return;}
      const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),n=>n.toString(16).padStart(2,'0')).join('');
      const output=document.getElementById('lt-verify-result');output.textContent='正在独立复算…';
      const snapshot=JSON.stringify(data.tickets.map(item=>({number:item.number,participant:item.participant})));
      if(await hash(data.seed)!==data.commitment||await hash(snapshot)!==data.snapshot_hash)throw new Error('种子承诺或报名快照摘要不一致');
      const pool=[...data.tickets],selected=[],members=new Set(),maximum=1n<<256n;let counter=0;
      for(let index=0;index<pool.length;index++){
        const size=BigInt(pool.length-index),ceiling=maximum-maximum%size;let value;
        do{value=BigInt('0x'+await hash(`${data.algorithm}:${data.seed}:${data.snapshot_hash}:${counter++}`));}while(value>=ceiling);
        const other=index+Number(value%size);[pool[index],pool[other]]=[pool[other],pool[index]];
        const entry=pool[index];if(data.unique_winners&&members.has(entry.participant))continue;
        members.add(entry.participant);selected.push(entry.number);if(selected.length>=data.prize_count)break;
      }
      if(JSON.stringify(selected)!==JSON.stringify(data.winning_numbers))throw new Error('中奖编号与独立复算结果不一致');
      output.textContent='✓ 种子、报名快照与中奖编号校验一致';
    }finally{button.disabled=false;}
  }
  async function action(button){
    const name=button.dataset.lt;
    if(name==='join')return confirm();if(name==='submit')return submit(button);
    if(name==='close'){if(!state.busy)document.getElementById('lt-confirm').close();return;}
    if(name==='refresh')return refresh();
    if(name==='current'){selectCurrent();return;}
    if(name==='round'){state.round=await request('public/lottery/'+encodeURIComponent(button.dataset.id));state.tab='current';state.quantity=1;paint();return;}
    if(name==='proof'||name==='verify')return proof(name==='verify',button);
    if(name==='plus'||name==='minus'){const limit=Math.max(1,state.round.per_member_limit-owned().length);state.quantity=Math.max(1,Math.min(limit,state.quantity+(name==='plus'?1:-1)));document.getElementById('lt-quantity').value=state.quantity;document.querySelector('[data-lt-cost]').textContent=N(state.quantity*state.round.points)+' 积分';}
  }
  function selectCurrent(){state.tab='current';state.round=state.catalog?.current||null;state.quantity=1;state.error='';paint();}
  function page(){return UI.shell('lottery',`<section class="lt-hero"><div><div class="crumb"><a href="index.html">首页</a><span>/</span><a href="points.html">积分福利</a><span>/</span>积分抽奖</div><span class="lt-eyebrow">MODELTOOL · A LITTLE LUCK, A NEW POSSIBILITY</span><h1>积分抽奖<span>下一份惊喜，也许就是你。</span></h1><p>用日常探索攒下的积分，换一个幸运编号。定时开奖，领取属于你的 AI 补给。</p></div><div class="lt-hero-art" aria-hidden="true"><span>LUCKY<br>TICKET</span><i>✦</i><b>MT.</b></div></section><div id="lottery-content" aria-busy="true"></div><dialog id="lt-confirm" class="lt-dialog" aria-label="确认参与抽奖"></dialog>`,{promo:false});}
  function mount(){
    const host=document.getElementById('lottery-content');if(!host||host.dataset.bound)return;host.dataset.bound='1';
    document.addEventListener('click',event=>{const tab=event.target.closest('[data-lt-tab]');if(tab){if(tab.dataset.ltTab==='current'){selectCurrent();return;}state.tab=tab.dataset.ltTab;state.error='';paint();return;}const button=event.target.closest('[data-lt]');if(button&&!button.disabled)action(button).catch(error=>{state.error=error.message;paint();UI.toast(error.message);});});
    host.addEventListener('change',event=>{if(event.target.id==='lt-quantity'){const limit=Math.max(1,state.round.per_member_limit-owned().length);state.quantity=Math.max(1,Math.min(limit,Math.floor(Number(event.target.value)||1)));event.target.value=state.quantity;document.querySelector('[data-lt-cost]').textContent=N(state.quantity*state.round.points)+' 积分';}if(event.target.id==='lt-round'){state.round=state.catalog.rounds.find(round=>round.id===event.target.value);state.quantity=1;paint();}});
    document.getElementById('lt-confirm').addEventListener('cancel',event=>{if(state.busy)event.preventDefault();});
    refresh().catch(error=>{state.error=error.message;paint();});
    const countdownTimer=setInterval(()=>{const element=host.querySelector('[data-lt-countdown]');if(element)element.textContent=countdown();},1000);
    let refreshing=false;const refreshTimer=setInterval(async()=>{if(document.visibilityState!=='visible'||state.busy||document.getElementById('lt-confirm').open||refreshing)return;refreshing=true;try{await refresh();}catch{}finally{refreshing=false;}},15000);
    window.addEventListener('pagehide',()=>{clearInterval(countdownTimer);clearInterval(refreshTimer);},{once:true});
  }
  return {page,mount};
})();
Pages.lottery=()=>Lottery.page();Pages.mount=Pages.mount||{};Pages.mount.lottery=()=>Lottery.mount();
