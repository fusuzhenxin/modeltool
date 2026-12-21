const test=require('node:test');
const assert=require('node:assert/strict');
const Risk=require('../js/claude-risk.js');
function baseline(overrides={}){return {mainIP:'8.8.8.8',country:'US',city:'Los Angeles',regionPolicy:'tier1',timezone:'America/Los_Angeles',org:'Example ISP',intel:{isDatacenter:false,isProxy:false,isVpn:false,isTor:false,isAbuser:false,companyType:'isp',asnType:'isp',source:'fixture'},domestic:{available:true,isChinaDirect:false},webrtc:{status:'matched'},dns:{status:'safe'},dual:{available:true,hasIpv6:false,mismatch:false},routing:{endpoints:[{reachable:true}],suspectedSplitTunnel:false},env:{timezone:'America/Los_Angeles',timezoneOffsetMin:480,language:'en-US',languages:['en-US'],hasChineseLanguage:false,detectedChineseFonts:[],webViewApp:null,webdriver:false},...overrides};}
test('五项权重、52 分示例与 C 风险等级和参考公开算法一致',()=>{
 const input=baseline();input.intel.isDatacenter=true;input.domestic.isChinaDirect=true;input.webrtc.status='leaked';input.dns.status='unknown';input.dual.mismatch=true;Object.assign(input.env,{timezone:'Asia/Shanghai',timezoneOffsetMin:-480,language:'zh-CN',languages:['zh-CN'],hasChineseLanguage:true,detectedChineseFonts:['Microsoft YaHei']});
 const result=Risk.assess(input);
 assert.deepEqual(result.categories.map(c=>c.maxScore),[25,35,15,15,10]);
 assert.deepEqual(result.categories.map(c=>c.score),[25,20,1,0,6]);
 assert.equal(result.score,52);assert.equal(result.grade,'C');assert.equal(result.gradeLabel,'高风险 · 优先修复');assert.equal(result.open.length,6);
 assert.ok(result.open.every(f=>['warn','danger'].includes(f.severity)&&f.remediation));
});
test('真实标签按 Tor、滥用、代理、机房顺序扣分，缺失标签不伪装为住宅',()=>{
 const input=baseline();assert.equal(Risk.assess(input).score,100);
 input.intel.isDatacenter=true;assert.equal(Risk.assess(input).score,85);
 input.intel.isProxy=true;assert.equal(Risk.assess(input).score,82);
 input.intel.isAbuser=true;assert.equal(Risk.assess(input).score,74);
 input.intel.isTor=true;assert.equal(Risk.assess(input).score,65);
 const unknown=Risk.assess(baseline({intel:{}}));assert.equal(unknown.categories.find(c=>c.key==='ip').score,29);assert.equal(unknown.partial,true);assert.equal(unknown.ipTierLabel,'未分类网络');
});
test('受限地区封顶 F 级，未知 DNS/UDP 扣分，中文字体仅列为参考不进入修复指令',()=>{
 const blocked=Risk.assess(baseline({country:'CN',regionPolicy:'blocked'}));assert.equal(blocked.score,24);assert.equal(blocked.grade,'F');
 const input=baseline();input.webrtc.status='unknown';input.dns.status='unknown';input.env.detectedChineseFonts=['SimHei'];
 const a=Risk.assess(input);assert.equal(a.categories.find(c=>c.key==='leak').score,11);assert.equal(a.categories.find(c=>c.key==='env').score,13);assert.equal(a.open.some(f=>f.id==='env-fonts-zh'),false);
});
