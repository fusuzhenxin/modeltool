/* Shared by the public catalog and the operator's live prize preview. */
const RewardCards={
  esc:value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
  image(value){try{const u=new URL(value,location.href);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';}catch{return '';}},
  card(prize,preview=false){
    const E=this.esc,image=prize.image&&this.image(prize.image),tone=['blue','purple','orange','green'].includes(prize.tone)?prize.tone:'blue';
    const art=prize.category?.includes('周边')?'<path d="M4 10h16v10H4zM3 6h18v4H3zM12 6v14M12 6H8a2.5 2.5 0 1 1 2.5-2.5L12 6Zm0 0h4a2.5 2.5 0 1 0-2.5-2.5L12 6Z"/>':'<path d="m12 3 2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6Z"/>';
    return `<article class="mc-prize"><div class="mc-prize-art mc-tone-${tone}">${image?`<img src="${E(image)}" alt="${E(prize.title)}" loading="lazy">`:`<span class="mc-prize-art-circle"></span><span class="mc-prize-symbol"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${art}</svg></span>`}<span class="mc-prize-category">${E(prize.category||'体验权益')}</span><small>${prize.kind==='code'?'兑换即发':'人工发放'}</small></div><div class="mc-prize-copy"><h3>${E(prize.title||'奖品名称')}</h3><p>${E(prize.description||'填写奖品介绍，让用户了解这份好礼。')}</p><div class="mc-prize-stock"><span>剩余 ${Number(prize.stock)||0} 份</span><span>每人限兑 ${Number(prize.per_member_limit)||1} 份</span></div><footer><strong>${(Number(prize.cost)||0).toLocaleString('zh-CN')}<small>积分</small></strong><button class="mc-btn mc-redeem" type="button" ${preview?'disabled aria-label="兑换按钮预览"':`data-mc-prize="${E(prize.id)}" ${prize.stock<=0?'disabled':''}`}>${prize.stock<=0?'已兑完':'立即兑换'}</button></footer></div></article>`;
  }
};
if(typeof module!=='undefined'&&module.exports)module.exports=RewardCards;
