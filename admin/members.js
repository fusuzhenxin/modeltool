function memberLoginSource(m){
  const sbRegistered=m.linuxsb&&/@(oauth\.linux\.sb|linuxsb\.invalid)$/.test(m.email);
  const source=sbRegistered?'Linux.SB 注册 · 虚拟邮箱':m.baipiao_registered?'白嫖社区注册':'邮箱注册';
  const links=[];
  if(m.linuxsb&&!sbRegistered)links.push('Linux.SB');
  if(m.baipiao&&!m.baipiao_registered)links.push('白嫖社区');
  return links.length?source+' · 已绑定 '+links.join('、'):source;
}
/* Member operations, referrals, rewards and the shared live prize preview. */
const AdminMembers={
 section:'prizes',search:'',page:1,memberFilter:'',
 esc:v=>AdminAdAnalytics.esc(v),date:t=>new Date(t*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),
 labels:{prizes:'奖品管理',members:'用户信息',invitations:'邀请好友记录',ledger:'积分流水',redemptions:'兑换订单'},
 query(){return new URLSearchParams({section:this.section,q:this.search,page:this.page,page_size:20,member_id:this.memberFilter}).toString();},
 table(h,r){return `<div class="table-scroll"><table><thead><tr>${h.map(v=>`<th>${v}</th>`).join('')}</tr></thead><tbody>${r.join('')||`<tr><td colspan="${h.length}" style="padding:40px;text-align:center" class="muted">暂无匹配记录</td></tr>`}</tbody></table></div>`;},
 render(d){
  this.data=d;const E=this.esc,D=this.date,T=(h,r)=>this.table(h,r);let body='';
  if(this.section==='prizes')body=T(['奖品','积分 / 库存','发放方式','状态','操作'],d.prizes.map(p=>`<tr><td><strong>${E(p.title)}</strong><span class="sub">${E(p.category)} · 每人限 ${p.per_member_limit} 份</span></td><td>${p.cost} 积分<span class="sub">库存 ${p.stock} 份${p.kind==='code'?' · 已发 '+p.used_codes+' 码':''}</span></td><td>${p.kind==='code'?'兑换码自动发放':'人工发放'}</td><td><span class="chip ${p.enabled?'green':''}">${p.enabled?'已上架':'已下架'}</span></td><td class="am-actions">${[['preview','预览'],['edit','编辑'],['toggle',p.enabled?'下架':'上架'],...(p.kind==='code'?[['codes','添加兑换码']]:[]),['delete','删除']].map(([a,l])=>`<button class="text-btn ${a==='delete'?'danger':''}" data-members="${a}" data-id="${E(p.id)}">${l}</button>`).join('')}</td></tr>`));
  if(this.section==='members')body=T(['邮箱 / 用户','可用积分','资料','状态','注册 / 最近登录','操作'],d.members.map(m=>`<tr><td><strong>${E(m.email)}</strong><span class="sub">${E(m.name)} · ${memberLoginSource(m)}</span><small class="sub">ID ${E(m.id)}</small></td><td>${m.balance}</td><td class="am-bio">${E(m.bio)||'尚未填写'}</td><td>${m.enabled?'正常':'已停用'}</td><td>${E(D(m.created))}<span class="sub">${E(D(m.last_login))}</span></td><td><button class="text-btn" data-members="account" data-id="${E(m.id)}">详情 / 编辑</button><button class="text-btn" data-members="user-ledger" data-id="${E(m.id)}">积分流水</button><button class="text-btn" data-members="user-invites" data-id="${E(m.id)}">邀请记录</button></td></tr>`));
  if(this.section==='ledger')body=T(['用户','积分来源 / 用途','变动','变动后余额','时间'],d.ledger.map(l=>`<tr><td>${E(l.email)}</td><td>${E(l.reason)}<small class="sub">${E(l.event_key)}</small></td><td class="${l.delta>0?'am-positive':''}">${l.delta>0?'+':''}${l.delta}</td><td>${l.balance}</td><td>${E(D(l.created))}</td></tr>`));
  if(this.section==='invitations')body=T(['邀请人','受邀好友','奖励','状态','注册时间'],d.invitations.map(i=>`<tr><td>${E(i.inviter_email)}</td><td>${E(i.invitee_email)}</td><td class="am-positive">+${i.points} 积分</td><td>${i.status==='rewarded'?'已入账':'达到当日上限 / 奖励已关闭'}</td><td>${E(D(i.created))}</td></tr>`));
  if(this.section==='redemptions')body=T(['用户','奖品 / 订单','积分','状态','时间','操作'],d.redemptions.map(o=>`<tr><td>${E(o.email)}</td><td><strong>${E(o.title)}</strong><small class="sub">${E(o.id)}</small></td><td>${o.cost}</td><td>${{pending:'待发放',delivered:'已发放',cancelled:'已退回积分'}[o.status]}</td><td>${E(D(o.created))}</td><td>${o.status==='pending'?`<button class="text-btn" data-members="fulfill" data-id="${E(o.id)}">发放奖品</button><button class="text-btn danger" data-members="cancel" data-id="${E(o.id)}">取消并退积分</button>`:'—'}</td></tr>`));
  const total=d.counts[this.section],pages=Math.max(1,Math.ceil(total/d.page_size));
  return `<div class="page-heading"><div><div class="eyebrow">MEMBERS & REWARDS</div><h1>用户与积分</h1><p>用户资料、邀请关系、积分账本与好礼兑换，集中管理。</p></div><div class="heading-actions"><a class="btn" href="/points.html" target="_blank" rel="noopener">打开积分中心 ↗</a><a class="btn" href="#point-codes">兑换码管理</a><button class="btn" data-members="point-codes">生成积分兑换码</button><button class="btn" data-members="rules">获取积分规则</button><button class="btn primary" data-members="new">上架奖品</button></div></div><div class="am-metrics">${[['注册用户',d.totals.members],['用户持有积分',d.totals.balance],['成功邀请',d.totals.invitations],['邀请好友奖励','+'+d.rules.invite_points]].map(([l,n])=>`<div><small>${l}</small><b>${n}</b></div>`).join('')}</div><div class="am-tabs" role="tablist" aria-label="用户积分管理">${Object.entries(this.labels).map(([k,l])=>`<button type="button" role="tab" aria-selected="${k===this.section}" data-members-tab="${k}">${l}<span>${d.counts[k]}</span></button>`).join('')}</div><section class="card"><div class="am-table-head"><div><h2>${this.labels[this.section]}</h2>${this.memberFilter?'<button class="text-btn" data-members="clear-filter">正在查看单个用户 · 清除筛选</button>':''}</div><form id="members-search"><input aria-label="搜索用户、奖品或记录" type="search" name="q" value="${E(this.search)}" placeholder="搜索邮箱、名称或记录…"><button class="btn" type="submit">搜索</button></form></div>${body}<div class="table-footer"><span>共 ${total} 条记录</span><div class="pager"><button data-members="prev" ${this.page<=1?'disabled':''}>←</button><span>${this.page} / ${pages}</span><button data-members="next" ${this.page>=pages?'disabled':''}>→</button></div></div></section>`;
 },
 mount(root,c){this.context=c;root.querySelectorAll('[data-members]').forEach(b=>b.addEventListener('click',()=>Promise.resolve(this.action(b.dataset.members,b.dataset.id)).catch(e=>c.toast(e.message,true))));root.querySelectorAll('[data-members-tab]').forEach(b=>b.addEventListener('click',()=>{this.section=b.dataset.membersTab;this.page=1;this.memberFilter='';c.refresh();}));root.querySelector('#members-search').addEventListener('submit',e=>{e.preventDefault();this.search=new FormData(e.target).get('q').trim();this.page=1;c.refresh();});},
 dialog(title,body,save,label='保存'){
  const c=this.context;c.openDialog(this.esc(title),body,'members-editor',label);const form=document.querySelector('#editor form');document.getElementById('editor').classList.toggle('member-prize-dialog',!!form.querySelector('[data-prize-preview]'));
  if(!save){form.querySelector('[type=submit]').hidden=true;return form;}
  form.addEventListener('submit',async e=>{e.preventDefault();e.stopPropagation();const b=form.querySelector('[type=submit]'),error=form.querySelector('.error-box');b.disabled=true;error.textContent='';try{await save(new FormData(form));document.getElementById('editor').close();c.toast('操作已保存');await c.refresh();}catch(e){error.textContent=e.message;}finally{b.disabled=false;}});return form;
 },
 values(f){
  const prize=Object.fromEntries(['title','description','category','kind','tone','image','instructions'].map(key=>[key,String(f.get(key)||'')]));
  for(const key of ['cost','stock','per_member_limit','order'])prize[key]=Number(f.get(key));
  return {...prize,enabled:f.has('enabled')};
 },
 codeEditor(append,required=false){
  return AdminPrizeCodes.editor({append,required,limit:200,action:'兑换',note:'仅预览本次输入，每次兑换发放一条',receipt:`
   <div class="mc-orders member-page">
    <article>
     <div class="mc-order-main">
      <h3><span data-prize-name></span> <span class="mc-order-status mc-order-delivered">已发放</span></h3>
      <div class="mc-delivery"><code data-al-content></code><button type="button" class="mc-link" data-prize-copy>复制</button></div>
      <p data-prize-instructions></p>
     </div>
     <strong>−<span data-prize-cost></span><small>积分</small></strong>
    </article>
   </div>`});
 },
 bindCodes(form,row){
  form.querySelector('[data-prize-copy]').addEventListener('click',async ()=>{
   try{
    await navigator.clipboard.writeText(form.querySelector('[data-al-content]').textContent);
    this.context.toast('已复制当前兑换码');
   }catch{this.context.toast('复制失败，请手动选中兑换码复制',true);}
  });
  return AdminPrizeCodes.bind(form,{kind:'kind',available:row?.stock,render(find,field){
   const value=name=>field(name)?.value.trim()??row?.[name];
   find('[data-prize-name]').textContent=value('title')||'奖品名称';
   find('[data-prize-cost]').textContent=Number(value('cost')).toLocaleString('zh-CN');
   find('[data-prize-instructions]').textContent=value('instructions')||'奖品已发放，请按说明使用。';
  }});
 },
 preview(p){return `<div class="am-prize-preview member-page"><div class="am-preview-title"><strong>前台效果预览</strong><span class="chip ${p.enabled?'green':''}">${p.enabled?'将上架':'未上架'}</span></div>${RewardCards.card(p,true)}<h3>兑换说明</h3><p class="am-instructions">${this.esc(p.instructions||'兑换后可在兑换记录查看领取结果。')}</p></div>`;},
 editPrize(row){
  const c=this.context,p=row||{cost:100,stock:0,kind:'code',enabled:false,tone:'blue',per_member_limit:1,order:0};
  const fields=c.input('title','奖品名称',p.title||'','text','','required maxlength="80"')+c.area('description','奖品介绍',p.description||'','','maxlength="350"')+`<div class="field-row">${c.input('category','分类',p.category||'体验权益','text','','required maxlength="30"')}${c.input('cost','兑换积分',p.cost,'number','','required min="1" max="1000000"')}</div>`+c.select('kind','发放方式',row?[[p.kind,p.kind==='code'?'兑换码自动发放':'人工发放']]:[['code','兑换码自动发放'],['manual','人工发放']],p.kind)+this.codeEditor(!!row)+`<div class="field-row"><div data-manual-stock>${c.input('stock','人工发放剩余库存',p.stock,'number','','required min="0" max="100000"')}</div>${c.input('per_member_limit','每人兑换上限',p.per_member_limit,'number','','required min="1" max="100"')}</div>`+c.select('tone','卡片颜色',[['blue','晴空蓝'],['purple','浅紫色'],['orange','暖金色'],['green','薄荷绿']],p.tone)+c.imageField('image','奖品图片（可选）',p.image||'')+c.area('instructions','兑换及使用说明',p.instructions||'','','maxlength="800"')+c.input('order','展示顺序',p.order,'number','数字越小越靠前','required min="-10000" max="10000"')+`<label class="check-field"><input type="checkbox" name="enabled" ${p.enabled?'checked':''}>上架展示</label>`;
  const form=this.dialog(row?'编辑奖品':'上架奖品',`<div class="am-editor-layout"><div>${fields}</div><aside data-prize-preview>${this.preview(p)}</aside></div>`,f=>c.api('admin/members/prizes'+(row?'/'+row.id:''),row?'PUT':'POST',{...this.values(f),codes:AdminPrizeCodes.values(f,200),...(row?{version:row.version}:{})}));
  const validCount=this.bindCodes(form,row);
  const update=()=>{
   const automatic=form.elements.namedItem('kind').value==='code';
   form.querySelector('[data-manual-stock]').hidden=automatic;
   form.elements.namedItem('stock').disabled=automatic;
   const prize=this.values(new FormData(form));
   if(automatic)prize.stock=(row?.stock||0)+validCount();
   form.querySelector('[data-prize-preview]').innerHTML=this.preview(prize);
  };
  form.addEventListener('input',update);
  form.addEventListener('change',update);
  update();
 },
 async action(a,id){
  const c=this.context,E=this.esc,row=this.data.prizes.find(p=>p.id===id);
  if(a==='prev'||a==='next'){this.page+=a==='prev'?-1:1;return c.refresh();}
  if(a==='clear-filter'){this.memberFilter='';this.page=1;return c.refresh();}
  if(a==='user-ledger'||a==='user-invites'){this.section=a==='user-ledger'?'ledger':'invitations';this.memberFilter=id;this.search='';this.page=1;return c.refresh();}
  if(a==='new'||a==='edit')return this.editPrize(row);
  if(a==='preview')return this.dialog('奖品预览',`<div class="am-preview-only" data-prize-preview>${this.preview(row)}</div>`,null);
  if(a==='toggle'){const {id:_,used_codes,...spec}=row;await c.api('admin/members/prizes/'+id,'PUT',{...spec,enabled:!row.enabled});return c.refresh();}
  if(a==='delete')return this.dialog('删除奖品',`<p>确认删除「${E(row.title)}」？删除后不再展示和兑换，已产生的订单及发放记录会保留。</p>`,()=>c.api('admin/members/prizes/'+id,'DELETE'),'删除奖品');
  if(a==='codes'){
   const form=this.dialog('添加兑换码 · '+row.title,this.codeEditor(true,true),
    f=>c.api('admin/members/prizes/'+id+'/codes','POST',{codes:AdminPrizeCodes.values(f,200)}),'导入兑换码');
   this.bindCodes(form,row);
   return;
  }
  if(a==='fulfill')return this.dialog('发放奖品',c.area('delivery','用户可见的领取内容','','填写兑换码、领取说明或物流单号。','required maxlength="1000"'),f=>c.api('admin/members/redemptions/'+id+'/fulfill','POST',{delivery:f.get('delivery')}),'确认发放');
  if(a==='cancel'){const o=this.data.redemptions.find(o=>o.id===id);return this.dialog('取消兑换并退回积分',`<p>确认取消「${E(o.title)}」？将退回 ${o.cost} 积分并恢复库存。</p>`,()=>c.api('admin/members/redemptions/'+id+'/cancel','POST',{}),'取消并退回积分');}
  if(a==='point-codes')return AdminPointCodes.generate(c);
  if(a==='rules'){
   const labels={welcome_points:['首次注册积分',10000],checkin_points:['每日签到积分',1000],invite_points:['邀请好友注册积分',1000],invite_daily_limit:['每天最多奖励的邀请人数',100],ad_points:['浏览赞助内容积分',100],ad_daily_limit:['每天最多奖励的不同广告数',20],test_points:['完成一次测试积分',100],test_daily_limit:['每天最多奖励的测试次数',20],profile_points:['首次完善资料积分',1000]};
   return this.dialog('获取积分规则','<p class="tabs-note">按北京时间计算。分值填 0 可关闭对应任务奖励（每日签到除外）。测试须有服务器核验的有效响应，赞助内容须从积分中心点开并离开本站至少 3 秒后返回，同一赞助商每天仅奖励一次。邀请仅对新用户首次注册生效，已领取积分不随规则修改。</p><div class="field-row">'+Object.entries(labels).map(([k,[label,max]])=>c.input(k,label,this.data.rules[k],'number','','required min="'+(k.endsWith('limit')||k==='checkin_points'?1:0)+'" max="'+max+'"')).join('')+'</div>',f=>c.api('admin/members/rules','PUT',Object.fromEntries(Object.keys(labels).map(k=>[k,Number(f.get(k))]))));
  }
  if(a==='account'){
   const m=await c.api('admin/members/accounts/'+id);
   return this.dialog('用户详情与资料',`<div class="notice"><strong>${E(m.email)}</strong><br>${memberLoginSource(m)}${m.linuxsb_name?' · Linux.SB：'+E(m.linuxsb_name):''}${m.baipiao_name?' · 白嫖社区：'+E(m.baipiao_name):''}<br>ID / 邀请码：${E(m.id)}<br>可用积分：${m.balance}<br>邀请人：${E(m.inviter_email)||'自主注册'}<br>注册：${E(this.date(m.created))} · 最近登录：${E(this.date(m.last_login))}</div>`+c.input('name','显示昵称',m.name,'text','','required minlength="2" maxlength="30"')+c.area('bio','个人简介',m.bio,'','maxlength="160"')+`<label class="check-field"><input type="checkbox" name="enabled" ${m.enabled?'checked':''}>启用账号（停用后退出全部会话）</label>`+c.input('reason','修改原因','','text','记录到后台操作日志。','required minlength="2" maxlength="200"'),f=>c.api('admin/members/accounts/'+id,'PUT',{name:f.get('name'),bio:f.get('bio'),enabled:f.has('enabled'),reason:f.get('reason')}));
  }
 }
};
