const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('js/engine.js','utf8');
const helper=source.slice(source.indexOf('const MemberRewards ='),source.indexOf('const Api ='));
function client(fetch){const context=vm.createContext({fetch,AbortController,setTimeout,clearTimeout,UI:{toast(){}}});vm.runInContext(helper,context);return vm.runInContext('MemberRewards',context);}
const response=data=>({ok:true,json:async()=>data});

test('anonymous and unavailable accounts never block normal detection or create reward headers',async()=>{
  for(const fetch of [async()=>response({authenticated:false}),async()=>{throw Error('offline');}]){
    const rewards=client(fetch);assert.equal(await rewards.begin('task_fixture','ability'),null);assert.equal(Object.keys(rewards.headers()).length,0);
  }
});

test('test tickets attach only during the active task and completion is sent once with CSRF',async()=>{
  const requests=[];
  const rewards=client(async(url,options)=>{requests.push({url,options});return response(url.endsWith('/session')?{authenticated:true,csrf:'fixture-csrf'}:url.endsWith('/start')?{id:'fixture-ticket'}:{points:5});});
  await rewards.begin('task_fixture','candy');assert.equal(rewards.headers()['X-Member-Test'],'fixture-ticket');
  await rewards.finish('different-task');assert.equal(rewards.headers()['X-Member-Test'],'fixture-ticket');
  await rewards.finish('task_fixture');await rewards.finish('task_fixture');assert.equal(Object.keys(rewards.headers()).length,0);
  const completed=requests.filter(r=>r.url.endsWith('/complete'));assert.equal(completed.length,1);assert.equal(completed[0].options.headers['X-Member-CSRF'],'fixture-csrf');assert.equal(completed[0].options.keepalive,true);
  assert.equal(requests.some(r=>JSON.stringify(r).includes('apiKey')),false);
});

test('a late reply from a cancelled task cannot replace a newer test ticket',async()=>{
  let finishOld;
  const rewards=client(async(url,options)=>{
    if(url.endsWith('/session'))return response({authenticated:true,csrf:'fixture'});
    const task=JSON.parse(options.body).task_id;
    return task==='old_task'?new Promise(resolve=>{finishOld=()=>resolve(response({id:'old-ticket'}));}):response({id:'new-ticket'});
  });
  const old=rewards.begin('old_task','ability');await new Promise(setImmediate);
  await rewards.begin('new_task','candy');finishOld();await old;
  assert.equal(rewards.headers()['X-Member-Test'],'new-ticket');
});

test('public prize cards and admin previews escape text and reject executable image addresses',()=>{
  const context=vm.createContext({URL,location:{href:'https://example.com/points.html'},module:{exports:{}}});vm.runInContext(fs.readFileSync('js/reward-card.js','utf8'),context);
  const cards=context.module.exports;
  const prize={id:'safe-id',title:'<img src=x onerror=alert(1)>',description:'<script>bad()</script>',category:'<b>礼包</b>',image:'javascript:alert(1)',cost:80,stock:3,kind:'code',tone:'blue',per_member_limit:1};
  for(const preview of [false,true]){
    const html=cards.card(prize,preview);assert.doesNotMatch(html,/<script>|src="javascript:|<img src=x/);assert.match(html,/&lt;img/);assert.match(html,/剩余 3 份/);
    if(preview){assert.match(html,/disabled aria-label="兑换按钮预览"/);assert.doesNotMatch(html,/data-mc-prize/);}else assert.match(html,/data-mc-prize="safe-id"/);
  }
});
