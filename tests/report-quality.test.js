const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/report-quality.js'), 'utf8'), ctx);
const quality = vm.runInContext('ReportQuality', ctx);
for (const item of JSON.parse(fs.readFileSync(path.join(__dirname, 'quality-cases.json'), 'utf8'))) {
  test(item.name, () => {
    const result=quality.fingerprint(item.section,item.model || '');
    assert.equal(result.status,item.expected);
    assert.ok(result.explanation);
    if (item.expected_reason) assert.equal(result.reason,item.expected_reason);
  });
}
test('糖果高低分与协议异常均不产生身份结论', () => {
  for (const report of [{kind:'site_candy', ability:{score:0}}, {kind:'site_candy', ability:{score:100}}, {kind:'site_relay', level:'bad'}]) {
    assert.equal(quality.identity(report).status, 'untested');
  }
  assert.equal(quality.protocolTested({kind:'site_candy', level:'ok'}), false);
  assert.equal(quality.protocolTested({kind:'site_relay', level:'bad', protocol_tested:false}), false);
  assert.equal(quality.title({kind:'site_relay', level:'bad', title:'明显掺水'}), '多项功能异常');
});

test('历史报告有完整指纹证据时重新计算旧版一刀切结论，不改写原报告', () => {
  const section = {kind:'trace',claimed:'gpt-6.1-sol',prediction:'gpt-6.1-sol',known:true,method:'api',used_outputs:3,probability:.943,runner_up:.0417,engine:'modeltrace-v6',decision:'accept',accepted_model:'gpt-6.1-sol'};
  const report = {model:'gpt-6.1-sol',sections:[section],identity:{status:'related',reason:'known_confusion',rule_version:2}};
  const before = JSON.stringify(report);
  const identity = quality.identity(report);
  assert.equal(identity.status,'consistent');
  assert.equal(identity.reason,'model_match');
  assert.equal(identity.rule_version,3);
  assert.equal(JSON.stringify(report),before);
});
