/* Lottery operations use existing admin authentication and audited server commands. */
const AdminLottery={
 roundId:'',tab:'overview',
 labels:{draft:'草稿',scheduled:'待开始',open:'报名进行中',closed:'报名截止',revealing:'待公开',completed:'已开奖',cancelled:'已取消'},
 esc:v=>AdminAdAnalytics.esc(v),
 date:t=>new Date(t*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),
 inputDate:t=>new Date((t+8*3600)*1000).toISOString().slice(0,16),
 query(){return new URLSearchParams({round_id:this.roundId}).toString();},
 render(data){
  this.data=data;const E=this.esc,D=this.date,round=data.selected;this.roundId=round?.id||'';
  const active=data.rounds.filter(r=>r.state==='published').length,tickets=data.rounds.reduce((sum,r)=>sum+r.tickets,0),wins=data.rounds.reduce((sum,r)=>sum+r.winners.length,0);
  const rows=(headers,values)=>`<div class="table-scroll"><table><thead><tr>${headers.map(v=>`<th>${v}</th>`).join('')}</tr></thead><tbody>${values.join('')||`<tr><td colspan="${headers.length}" class="al-empty">暂无记录</td></tr>`}</tbody></table></div>`;
  let detail='';
  if(round){
   const actions=[...(round.state==='draft'?[['edit','编辑配置'],['publish','发布轮次']]:[]),...(round.state==='published'&&round.draw_at<=Date.now()/1000?[['draw','执行开奖']]:[]),...(!['drawn','cancelled'].includes(round.state)?[['cancel','取消活动']]:[])];
   const summary=`<section class="card al-round-detail"><div class="al-detail-head"><div><span class="al-eyebrow">ROUND · ${E(round.id.slice(-6).toUpperCase())}</span><h2>${E(round.title)}</h2><p>${E(round.description||'未填写活动介绍')}</p></div><span class="chip ${round.status==='open'?'green':round.status==='completed'?'blue':''}">${this.labels[round.status]}</span></div><div class="al-detail-stats">${[['奖品',round.prize_title],['奖品数量',round.prize_count+' 份'],['参与积分',round.points+' / 份'],['每人上限',round.per_member_limit+' 份']].map(([label,value])=>`<div><span>${label}</span><b>${E(value)}</b></div>`).join('')}</div><div class="al-timeline">${[['报名开始',round.opens_at],['报名截止',round.closes_at],['开奖时间',round.draw_at],['结果公开',round.reveal_at]].map(([label,time])=>`<div><i></i><span>${label}</span><b>${E(D(time))}</b></div>`).join('')}</div><div class="al-detail-foot"><span>${round.automatic?'到点自动开奖':'到点后人工开奖'} · ${round.unique_winners?'每人最多中奖一次':'允许多次中奖'} · ${round.delivery_kind==='code'?`自动发码，待分配 ${round.available_codes} 个`:'人工发放奖品'}</span><div>${actions.map(([action,label])=>`<button class="btn ${action==='publish'?'primary':''} ${action==='cancel'?'al-danger':''}" data-al="${action}">${label}</button>`).join('')}${round.state!=='draft'?`<a class="btn" href="/lottery.html?round=${E(round.id)}" target="_blank" rel="noopener">前台预览 ↗</a>`:''}</div></div></section>`;
   let content='';
   if(this.tab==='overview')content=`<section class="card"><div class="card-head"><h2>活动说明与发放规则</h2><span>发布后规则锁定</span></div><div class="al-info-body"><h3>${E(round.prize_title)} ${E(round.prize_value)}</h3><p>${E(round.instructions||'未填写额外领取说明。')}</p><div class="al-proof"><span>随机种子承诺 · SHA-256</span><code>${E(round.commitment)}</code></div><p class="tabs-note">参与以事务扣除积分并分配唯一编号。取消未开奖活动会退回全部参与积分；已开奖不能取消，也不能重新抽取。</p>${round.cancellation_reason?`<p class="al-cancellation">取消原因：${E(round.cancellation_reason)}</p>`:''}</div></section>`;
   if(this.tab==='participants')content=`<section class="card"><div class="card-head"><h2>参与用户</h2><span>${round.participants} 人 · ${round.tickets} 份编号</span></div>${rows(['用户','邮箱','参与份额','首次报名'],data.participants.map(p=>`<tr><td><strong>${E(p.name)}</strong></td><td>${E(p.email)}</td><td>${p.tickets} 份</td><td>${E(D(p.joined_at))}</td></tr>`))}${round.participants>500?'<p class="tabs-note al-table-note">当前展示最近报名的 500 位用户。</p>':''}</section>`;
   if(this.tab==='winners')content=`<section class="card"><div class="card-head"><h2>中奖与奖品发放</h2><span>${round.winners.length} 位 · ${round.status==='revealing'?'结果尚未向用户公开':'结果按公开时间展示'}</span></div>${rows(['名次 / 编号','中奖用户','邮箱','发放状态','操作'],round.winners.map(win=>`<tr><td><strong>#${win.position}</strong><span class="sub">NO. ${String(win.number).padStart(6,'0')}</span></td><td>${E(win.name)}</td><td>${E(win.email)}</td><td><span class="chip ${win.status==='delivered'?'green':'orange'}">${win.status==='delivered'?'已发放':'待发放'}</span></td><td>${win.status==='pending'?`<button class="text-btn" data-al="fulfill" data-id="${E(win.id)}">填写领取内容</button>`:'自动或人工发放完成'}</td></tr>`))}</section>`;
   detail=summary+`<div class="al-tabs">${[['overview','活动配置'],['participants','参与用户'],['winners','中奖发放']].map(([key,label])=>`<button data-al-tab="${key}" class="${this.tab===key?'active':''}">${label}${key==='participants'?` <small>${round.participants}</small>`:key==='winners'?` <small>${round.winners.length}</small>`:''}</button>`).join('')}</div>`+content;
  }else detail='<section class="card al-empty"><h2>创建你的第一轮抽奖</h2><p>设置奖品、参与积分和开奖时间，保存草稿后发布。</p><button class="btn primary" data-al="new">＋ 新建抽奖</button></section>';
  return `<div class="lottery-admin"><div class="page-heading"><div><div class="eyebrow">COMMUNITY / LOTTERY</div><h1>抽奖活动</h1><p>把社区福利安排好，让每一份幸运都有据可查。</p></div><div class="heading-actions"><a class="btn" href="/lottery.html" target="_blank" rel="noopener">查看前台 ↗</a><button class="btn primary" data-al="new">＋ 新建抽奖</button></div></div><div class="al-summary">${[['活动轮次',data.rounds.length,'全部历史与草稿'],['进行中的活动',active,'含待开始和待开奖'],['累计参与份额',tickets,'每个编号独立记录'],['已抽中奖品',wins,'可在中奖发放中处理']].map(([label,value,note])=>`<div class="card"><span>${label}</span><b>${value}</b><small>${note}</small></div>`).join('')}</div><div class="al-workspace"><aside class="card al-round-list"><header><h2>活动轮次</h2><button class="text-btn" data-al="refresh">刷新</button></header>${data.rounds.map(r=>`<button class="al-round-item ${r.id===round?.id?'active':''}" data-al-round="${E(r.id)}"><span><i class="al-dot al-dot--${E(r.status)}"></i>${this.labels[r.status]}<small>${r.tickets} 份</small></span><strong>${E(r.title)}</strong><time>${E(D(r.draw_at))}</time></button>`).join('')||'<p class="al-empty">还没有抽奖活动</p>'}</aside><div class="al-main">${detail}</div></div></div>`;
 },
 mount(root,context){this.context=context;root.querySelectorAll('[data-al]').forEach(button=>button.addEventListener('click',()=>Promise.resolve(this.action(button.dataset.al,button.dataset.id)).catch(error=>context.toast(error.message,true))));root.querySelectorAll('[data-al-round]').forEach(button=>button.addEventListener('click',()=>{this.roundId=button.dataset.alRound;context.refresh();}));root.querySelectorAll('[data-al-tab]').forEach(button=>button.addEventListener('click',()=>{this.tab=button.dataset.alTab;context.refresh();}));},
 dialog(title,body,save,label='保存草稿'){
  const c=this.context;c.openDialog(this.esc(title),body,'lottery-editor',label);const dialog=document.getElementById('editor'),form=dialog.querySelector('form');dialog.classList.add('lottery-admin-dialog');
  form.addEventListener('submit',async event=>{event.preventDefault();event.stopPropagation();const button=form.querySelector('[type=submit]'),error=form.querySelector('.error-box');button.disabled=true;error.textContent='';try{const result=await save(new FormData(form));if(result?.id)this.roundId=result.id;dialog.close();dialog.classList.remove('lottery-admin-dialog');c.toast('操作已保存');await c.refresh();}catch(e){error.textContent=e.message;}finally{button.disabled=false;}});
  return form;
 },
 values(form){const value=name=>String(form.get(name)||'').trim(),number=name=>Number(form.get(name));return {title:value('title'),description:value('description'),prize_title:value('prize_title'),prize_value:value('prize_value'),prize_count:number('prize_count'),image:value('image'),sponsor:value('sponsor'),sponsor_url:value('sponsor_url'),instructions:value('instructions'),points:number('points'),per_member_limit:number('per_member_limit'),ticket_limit:number('ticket_limit'),unique_winners:form.has('unique_winners'),automatic:form.has('automatic'),delivery_kind:value('delivery_kind'),...Object.fromEntries(['opens_at','closes_at','draw_at','reveal_at'].map(key=>[key,new Date(value(key)+':00+08:00').toISOString()])),codes:this.parseCodes(value('codes')).rows.map(row=>row.value)};},
 codeEditor(append){
  return `<div class="field al-codes">
   <div class="al-code-bar">
    <label for="f-codes">${append?'追加':'奖品'}兑换码 <span>每行一个</span></label>
    <div class="al-code-counts" role="status"><span data-al-count></span><strong data-al-stock></strong></div>
   </div>
   <div class="al-code-input">
    <div class="al-code-gutter" aria-hidden="true"><div></div></div>
    <textarea name="codes" id="f-codes" rows="6" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" aria-describedby="al-code-hint al-code-error" placeholder="粘贴兑换码，按回车分隔。空行会自动忽略。"></textarea>
   </div>
   <div class="al-code-bar">
    <span id="al-code-hint">每条最多 2,000 个字符。点选任一行可切换预览。</span>
    <button type="button" class="btn small al-preview-toggle" aria-expanded="false" aria-controls="al-code-preview" disabled>
     <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
     <span>预览中奖效果</span>
    </button>
   </div>
   <div id="al-code-error" role="alert"></div>
   <section id="al-code-preview" aria-label="中奖用户视角" hidden>
    <div class="al-code-bar">
     <b>中奖用户视角</b>
     <div class="al-code-nav">
      <button type="button" class="btn small" data-al-step="-1">上一条</button>
      <span data-al-index aria-live="polite"></span>
      <button type="button" class="btn small" data-al-step="1">下一条</button>
     </div>
    </div>
    <div class="lt-records">
     <article>
      <div><span class="lt-record-mark is-winner">✦</span><div><h3 data-al-round-title></h3><p>NO. 000001 · 示例编号</p></div></div>
      <span class="lt-result-tag is-winner">恭喜中奖</span>
      <details class="lt-delivery" open>
       <summary>查看奖品领取内容</summary>
       <h4></h4><pre></pre><p></p>
      </details>
     </article>
    </div>
    <div class="al-code-meta"><span data-al-line></span><span>仅预览本次输入，实际仅中奖者可见</span></div>
   </section>
  </div>`;
 },
 parseCodes(text){
  const rows=[],seen=new Map();
  let valid=0,firstError='';
  const lines=text.split(/\r?\n/);
  for(let i=0;i<lines.length;i++){
   const value=lines[i].trim();
   if(!value)continue;
   const line=i+1;
   const length=Array.from(value).length;
   let error='';
   if(length>2000)error=`共 ${length} 个字符，超过 2,000 个字符`;
   else if(/[\x00-\x1f]/.test(value))error='包含制表符或其他控制字符';
   else if(seen.has(value))error=`与第 ${seen.get(value)} 行重复`;
   else {seen.set(value,line);valid++;}
   if(error&&!firstError)firstError=`第 ${line} 行${error}，请修改后再保存。`;
   rows.push({line,value,length,error});
  }
  if(rows.length>1000)firstError='一次最多导入 1,000 条，请分批追加。';
  return {rows,valid,firstError,lines:lines.length};
 },
 bindCodes(form,round){
  const field=name=>form.elements.namedItem(name);
  const panel=form.querySelector('.al-codes'),find=selector=>panel.querySelector(selector);
  const codes=field('codes'),gutter=find('.al-code-gutter div');
  const stock=find('[data-al-stock]'),toggle=find('.al-preview-toggle'),preview=find('#al-code-preview');
  const prev=find('[data-al-step="-1"]'),next=find('[data-al-step="1"]');
  const available=round?.available_codes||0;
  let index=0,batch;
  function showCode(){
   const {rows}=batch;
   index=Math.min(index,Math.max(rows.length-1,0));
   const item=rows[index];
   if(!item||panel.hidden)preview.hidden=true;
   toggle.disabled=!item;
   toggle.setAttribute('aria-expanded',String(!preview.hidden));
   toggle.querySelector('span').textContent=preview.hidden?'预览中奖效果':'收起预览';
   const content=find('pre');
   const value=preview.hidden?'':item.value;
   if(content.textContent!==value){
    content.textContent=value;
    content.scrollTop=0;
   }
   if(preview.hidden)return;
   find('[data-al-index]').textContent=`${index+1} / ${rows.length}`;
   prev.disabled=index===0;
   next.disabled=index===rows.length-1;
   find('[data-al-round-title]').textContent=field('title').value.trim()||'活动名称';
   find('h4').textContent=field('prize_title').value.trim()||'奖品名称';
   find('.lt-delivery p').textContent=field('instructions').value.trim();
   const meta=find('[data-al-line]');
   meta.textContent=`第 ${item.line} 行 · ${item.error || item.length+' 个字符'}`;
   meta.classList.toggle('is-invalid',!!item.error);
  }
  function syncLines(){
   if(!batch)return;
   const height=parseFloat(getComputedStyle(codes).lineHeight);
   const first=Math.floor(codes.scrollTop/height);
   const count=Math.min(batch.lines-first,Math.ceil(codes.clientHeight/height)+1);
   gutter.textContent=Array.from({length:count},(_,i)=>first+i+1).join('\n');
   gutter.style.transform=`translateY(${first*height-codes.scrollTop}px)`;
  }
  function update(event){
   const name=event?.target.name;
   if(event&&!['codes','prize_count','delivery_kind','title','prize_title','instructions'].includes(name))return;
   panel.hidden=field('delivery_kind').value!=='code';
   codes.disabled=panel.hidden;
   if(!batch||name==='codes'){
    batch=AdminLottery.parseCodes(codes.value);
    codes.setCustomValidity(batch.firstError);
    find('#al-code-error').textContent=batch.firstError;
    if(!codes.value)index=0;
   }
   if(!panel.hidden){
    const needed=Number(field('prize_count').value);
    const missing=needed-available-batch.valid;
    const count=round?`库存 ${available} · 新增 ${batch.rows.length}`:`已输入 ${batch.rows.length} 条`;
    find('[data-al-count]').textContent=count+(batch.firstError?` · 有效 ${batch.valid} 条`:'');
    stock.hidden=!needed;
    stock.dataset.state=batch.firstError?'error':missing>0?'short':'ready';
    stock.textContent=batch.firstError?'请检查':missing>0?`还差 ${missing} 条`:'数量充足';
    syncLines();
   }
   showCode();
  }
  toggle.addEventListener('click',()=>{
   preview.hidden=!preview.hidden;
   find('details').open=true;
   showCode();
   if(!preview.hidden)preview.scrollIntoView({block:'nearest'});
  });
  for(const button of [prev,next])button.addEventListener('click',()=>{
   index+=Number(button.dataset.alStep);
   find('details').open=true;
   showCode();
  });
  codes.addEventListener('click',()=>{
   const line=codes.value.slice(0,codes.selectionStart).split('\n').length;
   const target=batch.rows.findIndex(row=>row.line===line);
   if(target===-1)return;
   index=target;
   find('details').open=true;
   showCode();
  });
  codes.addEventListener('scroll',syncLines);
  const resize=new ResizeObserver(syncLines);
  resize.observe(codes);
  form.closest('dialog').addEventListener('close',()=>{
   resize.disconnect();
   codes.value='';
   find('pre').textContent='';
   batch=null;
  },{once:true});
  form.addEventListener('input',update);
  field('delivery_kind').addEventListener('change',update);
  update();
 },
 edit(round){
  const c=this.context,now=Date.now()/1000,p=round||{points:20,prize_count:5,per_member_limit:3,ticket_limit:10000,delivery_kind:'code',unique_winners:true,automatic:true,opens_at:now,closes_at:now+86400,draw_at:now+93600,reveal_at:now+93600};
  const section=(number,title,body)=>`<section class="al-form-section"><h3><span>${number}</span>${title}</h3>${body}</section>`;
  const basics=section('01','活动与奖品',c.input('title','活动名称',p.title||'','text','','required maxlength="80" placeholder="例如：每日抽奖 · AI 灵感补给"')+c.area('description','活动介绍',p.description||'','','maxlength="500" rows="2"')+`<div class="field-row">${c.input('prize_title','奖品名称',p.prize_title||'','text','','required maxlength="80" placeholder="例如：$100 API Key"')}${c.input('prize_value','展示面额',p.prize_value||'','text','仅用于展示，不影响积分扣除','maxlength="40" placeholder="$100"')}</div>`+`<div class="field-row">${c.input('prize_count','奖品数量',p.prize_count,'number','','required min="1" max="500"')}${c.select('delivery_kind','发放方式',[['code','中奖后自动发码'],['manual','运营人工发放']],p.delivery_kind)}</div>`+this.codeEditor(!!round)+c.input('image','奖品图片链接（可选）',p.image||'','url','','maxlength="500"')+`<div class="field-row">${c.input('sponsor','奖品提供方（可选）',p.sponsor||'','text','','maxlength="80"')}${c.input('sponsor_url','提供方网址（可选）',p.sponsor_url||'','url','','maxlength="500"')}</div>`);
  const rules=section('02','参与规则',`<div class="field-row">${c.input('points','每份消耗积分',p.points,'number','0 表示免费参与','required min="0" max="100000"')}${c.input('per_member_limit','每人本轮最多份数',p.per_member_limit,'number','','required min="1" max="100"')}</div>`+c.input('ticket_limit','本轮总份额上限',p.ticket_limit,'number','','required min="1" max="100000"')+`<label class="check-field"><input type="checkbox" name="unique_winners" ${p.unique_winners?'checked':''}>每个账号最多中奖一次</label>`);
  const timing=section('03','开奖安排',`<p class="tabs-note">全部时间按北京时间（UTC+8）保存与展示。</p><div class="field-row">${c.input('opens_at','报名开始',this.inputDate(p.opens_at),'datetime-local','','required')}${c.input('closes_at','报名截止',this.inputDate(p.closes_at),'datetime-local','','required')}</div><div class="field-row">${c.input('draw_at','开奖时间',this.inputDate(p.draw_at),'datetime-local','','required')}${c.input('reveal_at','结果公开',this.inputDate(p.reveal_at),'datetime-local','','required')}</div><label class="check-field"><input type="checkbox" name="automatic" ${p.automatic?'checked':''}>到达开奖时间自动抽取</label>`+c.area('instructions','中奖后的领取说明',p.instructions||'','','maxlength="1500" rows="3"'));
  const form=this.dialog(round?'编辑抽奖草稿':'新建抽奖活动',`<div class="al-editor-layout"><div>${basics}${rules}${timing}</div><aside class="al-editor-aside"><span class="al-eyebrow">PRIZE PREVIEW</span><div class="al-editor-preview"><span>✦</span><h3 data-al-preview-title>你的下一份惊喜</h3><strong data-al-preview-value>探索好礼</strong><p data-al-preview-summary></p></div><h4>发布前核对</h4><ul><li>奖品内容和领取说明已确认</li><li>自动发码时，码库数量充足</li><li>截止、开奖与公开时间正确</li></ul><p>先保存为草稿，再从活动配置发布。发布后规则锁定，不能修改赔率或重抽。</p></aside></div>`,f=>c.api('admin/lottery/rounds'+(round?'/'+round.id:''),round?'PUT':'POST',{...this.values(f),...(round?{version:round.version}:{})}));
  const preview=()=>{form.querySelector('[data-al-preview-title]').textContent=form.elements.namedItem('prize_title').value||'你的下一份惊喜';form.querySelector('[data-al-preview-value]').textContent=form.elements.namedItem('prize_value').value||'探索好礼';form.querySelector('[data-al-preview-summary]').textContent=`${form.elements.namedItem('prize_count').value} 份奖品 · ${form.elements.namedItem('points').value} 积分 / 份`;};
  form.addEventListener('input',preview);
  preview();
  this.bindCodes(form,round);
 },
 async action(action,id){
  const c=this.context,round=this.data.selected,E=this.esc;
  if(action==='new'||action==='edit')return this.edit(action==='edit'?round:null);
  if(action==='refresh')return c.refresh();
  if(action==='fulfill')return this.dialog('发放中奖奖品',c.area('delivery','用户可见的领取内容','','填写兑换码、领取链接或明确的使用步骤。','required maxlength="2000" rows="5"'),f=>c.api('admin/lottery/wins/'+id+'/fulfill','POST',{delivery:f.get('delivery')}),'确认发放');
  if(action==='publish')return this.dialog('发布抽奖活动',`<p>发布「${E(round.title)}」后，用户可在报名期内使用 ${round.points} 积分换取一份编号。</p><div class="al-confirm-note">发布后，奖品、参与积分、限额和时间均锁定。请确认已准备好奖品。</div>`,()=>c.api('admin/lottery/rounds/'+round.id+'/publish','POST',{version:round.version}),'确认发布');
  if(action==='draw')return this.dialog('执行本轮开奖',`<p>将按已公开的算法，从 ${round.tickets} 个参与编号中抽取最多 ${round.prize_count} 份奖品。</p><div class="al-confirm-note">结果一经生成不可重抽。用户将在设定的结果公开时间查看名单和奖品。</div>`,()=>c.api('admin/lottery/rounds/'+round.id+'/draw','POST',{version:round.version}),'确认开奖');
  if(action==='cancel')return this.dialog('取消活动并退回积分',`<p>取消「${E(round.title)}」后，将按原参与记录退回已消耗的积分。已开奖的活动不能取消。</p>`+c.area('reason','取消原因','','将向参与用户展示','required minlength="2" maxlength="200" rows="3"'),f=>c.api('admin/lottery/rounds/'+round.id+'/cancel','POST',{version:round.version,reason:f.get('reason')}),'取消并退款');
 }
};
