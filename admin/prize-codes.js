"use strict";

// Shared by prize redemption and lottery forms. Only unsaved codes enter the preview.
const AdminPrizeCodes={
 editor({append,limit,action,receipt,note,required=false}){
  return `<div class="field al-codes" data-limit="${limit}">
   <div class="al-code-bar">
    <label for="f-codes">${append?'追加':'奖品'}兑换码 <span>每行一个</span></label>
    <div class="al-code-counts" role="status"><span data-al-count></span><strong data-al-stock></strong></div>
   </div>
   <div class="al-code-input">
    <div class="al-code-gutter" aria-hidden="true"><div></div></div>
    <textarea name="codes" id="f-codes" rows="6" ${required?'required':''} wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" aria-describedby="al-code-hint al-code-error" placeholder="粘贴兑换码，按回车分隔。空行会自动忽略。"></textarea>
   </div>
   <div class="al-code-bar">
    <span id="al-code-hint">每批最多 ${limit.toLocaleString('zh-CN')} 条，每条最多 2,000 个字符。点选行可切换预览。</span>
    <button type="button" class="btn small al-preview-toggle" aria-expanded="false" aria-controls="al-code-preview" disabled>
     <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
     <span>预览${action}效果</span>
    </button>
   </div>
   <div id="al-code-error" role="alert"></div>
   <section id="al-code-preview" aria-label="${action}用户视角" hidden>
    <div class="al-code-bar">
     <b>${action}用户视角</b>
     <div class="al-code-nav">
      <button type="button" class="btn small" data-al-step="-1">上一条</button>
      <span data-al-index aria-live="polite"></span>
      <button type="button" class="btn small" data-al-step="1">下一条</button>
     </div>
    </div>
    ${receipt}
    <div class="al-code-meta"><span data-al-line></span><span>${note}</span></div>
   </section>
  </div>`;
 },
 parse(text,limit){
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
  if(rows.length>limit)firstError=`一次最多导入 ${limit.toLocaleString('zh-CN')} 条，请分批追加。`;
  return {rows,valid,firstError,lines:lines.length};
 },
 values(form,limit){
  const batch=this.parse(String(form.get('codes')||''),limit);
  if(batch.firstError)throw new Error(batch.firstError);
  return batch.rows.map(item=>item.value);
 },
 bind(form,{kind,available,render,quantity}){
  const field=name=>form.elements.namedItem(name);
  const panel=form.querySelector('.al-codes'),find=selector=>panel.querySelector(selector);
  const codes=field('codes'),gutter=find('.al-code-gutter div');
  const stock=find('[data-al-stock]'),toggle=find('.al-preview-toggle'),preview=find('#al-code-preview');
  const prev=find('[data-al-step="-1"]'),next=find('[data-al-step="1"]');
  const limit=Number(panel.dataset.limit),delivery=field(kind);
  const content=find('[data-al-content]'),details=find('details');
  const label=toggle.querySelector('span'),initialLabel=label.textContent;
  let index=0,batch;
  function showCode(){
   const {rows}=batch;
   index=Math.min(index,Math.max(rows.length-1,0));
   const item=rows[index];
   if(!item||panel.hidden)preview.hidden=true;
   toggle.disabled=!item;
   toggle.setAttribute('aria-expanded',String(!preview.hidden));
   label.textContent=preview.hidden?initialLabel:'收起预览';
   const value=preview.hidden?'':item.value;
   if(content.textContent!==value){
    content.textContent=value;
    content.scrollTop=0;
   }
   if(preview.hidden)return;
   find('[data-al-index]').textContent=`${index+1} / ${rows.length}`;
   prev.disabled=index===0;
   next.disabled=index===rows.length-1;
   render(find,field);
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
   if(event&&!['codes',quantity,kind,'title','prize_title','instructions','cost'].includes(name))return;
   panel.hidden=!!delivery&&delivery.value!=='code';
   codes.disabled=panel.hidden;
   if(!batch||name==='codes'){
    batch=AdminPrizeCodes.parse(codes.value,limit);
    if(codes.required&&codes.value&&!batch.rows.length)batch.firstError='请至少填写一条兑换码。';
    codes.setCustomValidity(batch.firstError);
    find('#al-code-error').textContent=batch.firstError;
    if(!codes.value)index=0;
   }
   if(!panel.hidden){
    const count=available==null?`已输入 ${batch.rows.length} 条`:`库存 ${available} · 新增 ${batch.rows.length}`;
    find('[data-al-count]').textContent=count+(batch.firstError?` · 有效 ${batch.valid} 条`:'');
    const total=(available||0)+batch.valid;
    const needed=quantity?Number(field(quantity).value):0;
    const missing=needed-total;
    stock.hidden=!!quantity&&!needed;
    stock.dataset.state=batch.firstError?'error':missing>0?'short':'ready';
    stock.textContent=batch.firstError?'请检查':!quantity?`保存后 ${total} 份`:missing>0?`还差 ${missing} 条`:'数量充足';
    syncLines();
   }
   showCode();
  }
  toggle.addEventListener('click',()=>{
   preview.hidden=!preview.hidden;
   if(details)details.open=true;
   showCode();
   if(!preview.hidden)preview.scrollIntoView({block:'nearest'});
  });
  for(const button of [prev,next])button.addEventListener('click',()=>{
   index+=Number(button.dataset.alStep);
   if(details)details.open=true;
   showCode();
  });
  codes.addEventListener('click',()=>{
   const line=codes.value.slice(0,codes.selectionStart).split('\n').length;
   const target=batch.rows.findIndex(row=>row.line===line);
   if(target===-1)return;
   index=target;
   if(details)details.open=true;
   showCode();
  });
  codes.addEventListener('scroll',syncLines);
  const resize=new ResizeObserver(syncLines);
  resize.observe(codes);
  form.closest('dialog').addEventListener('close',()=>{
   resize.disconnect();
   codes.value='';
   content.textContent='';
   batch=null;
  },{once:true});
  form.addEventListener('input',update);
  delivery?.addEventListener('change',update);
  update();
  return ()=>batch?.valid||0;
 },
};
