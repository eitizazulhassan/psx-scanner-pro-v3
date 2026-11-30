const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function scanner() {
 const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
 const context = vm.createContext({
  window: {addEventListener() {}},
  document: {addEventListener() {}, getElementById() { return {replaceChildren() {}, children: [], addEventListener() {}}; }},
  console,
 });
 for(const [,script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  vm.runInContext(script, context);
 }
 return source => vm.runInContext(source, context);
}

test('freshness advances within the same Karachi date', () => {
 const run = scanner();
 run(`let clock=Date.parse('2026-11-30T13:59:00Z');
       Date=class extends Date { constructor(...args){super(...(args.length?args:[clock]));}
        static now(){return clock;} };`);
 assert.equal(run('auditExpectedDate()'), '2026-11-27');
 assert.equal(run("clock+=60000; auditExpectedDate()"), '2026-11-30');
});

test('invalid and conflicting candles cannot drive a scan', () => {
 const run = scanner();
 assert.equal(run(`history([
  {date:'2026-11-30',open:10,high:11,low:9,close:10,volume:200},
  {date:'2026-11-30',open:10,high:11,low:9,close:11,volume:200},
  {date:'2026-11-27',close:10,volume:200},
  {date:'2026-11-26',open:10,high:11,low:9,close:10,volume:0},
  {date:'2026-02-30',open:10,high:11,low:9,close:10,volume:200},
 ]).length`), 0);
});

test('extended breakouts remain discoverable without qualifying for entry', () => {
 const run = scanner();
 run(`let bars=Array.from({length:60},(_,i)=>{
  const close=20+i*.1+(i%4===0?.5:0);
  return {date:auditToday(),open:close,high:close+.2,low:close-.2,close,volume:20000};
 });
 Object.assign(bars.at(-1),{open:29,high:30.5,low:28,close:30,volume:60000});
 const candidate=analyze(bars,'TEST');`);
 assert.equal(run('candidate.breakout'), true);
 assert.equal(run('candidate.bestPlan'), null);
});

test('paired authenticated same-session closes are required before displaying levels', () => {
 const run = scanner();
 run(`const today=auditToday();
 const result={symbol:'TEST',date:today,close:20,bestPlan:{stop:19}};
 bulkData={as_of:today,revision:'current',source:'pyPSX Paper API'};
 auditQuotePayload={revision:'old',session_date:today,prices:{TEST:{
  source:'Official PSX Historical Daily Table',kind:'EOD_CLOSE',session_date:today,price:20
 }}};`);
 assert.equal(run('bulkAuthenticated=true; auditStatus(result).code'), 'UNVERIFIED');
 assert.equal(run("auditQuotePayload.revision='current'; auditStatus(result).code"), 'MATCH');
 assert.equal(run('auditVettedPlan(result).stop'), 19);
 assert.equal(run('auditVettedPlan({...result,bestPlan:null,plans:[result.bestPlan]})'), null);
 assert.equal(run('auditQuotePayload.prices.TEST.price=20.01; auditStatus(result).code'), 'MISMATCH');
 assert.equal(run('auditVettedPlan(result)'), null);
 assert.equal(run("auditQuotePayload.prices.TEST.kind='TRADE'; auditStatus(result).code"), 'UNVERIFIED');
});

test('model produces positive stops and executable cent-rounded levels at minimum reward/risk', () => {
 const run = scanner();
 assert.equal(run(`plans({close:27.13,resistance:27.02,support:24.17,atr:.454,sma20:26.81})
  .every(p=>p.stop>0&&p.stop<p.lo&&p.lo<=p.hi&&p.hi<p.t1&&p.t1<p.t2&&p.t2<p.t3&&
     (p.t1-p.hi)/(p.hi-p.stop)>=1.5-1e-9&&
     [p.stop,p.lo,p.hi,p.t1,p.t2,p.t3].every(n=>Math.abs(n*100-Math.round(n*100))<1e-8))`), true);
});

test('conditional levels require fresh authenticated pyPSX history and existing entry gates', () => {
 const run = scanner();
 run(`const day=auditExpectedDate();
 const result={symbol:'TEST',date:day,close:20,bestPlan:{stop:19}};
 bulkData={as_of:day,revision:'primary',source:'pyPSX Paper API',stocks:{TEST:{status:'available'}}};`);
 assert.equal(run('auditConditionalPlan(result)'), null);
 assert.equal(run('bulkAuthenticated=true; auditConditionalPlan(result).stop'), 19);
 assert.equal(run('auditVettedPlan(result)'), null);
 assert.equal(run('auditConditionalPlan({...result,bestPlan:null})'), null);
 assert.equal(run("bulkData.stocks.TEST.status='stale'; auditConditionalPlan(result)"), null);
 assert.equal(run("bulkData.stocks.TEST.status='available'; auditQuotePayload={revision:'primary',session_date:day,prices:{TEST:{kind:'EOD_CLOSE',source:'Official PSX Historical Daily Table',session_date:day,price:21}}}; auditConditionalPlan(result)"), null);
});

test('delayed prices require a recent same-session timestamp and explicit pyPSX provenance', () => {
 const run = scanner();
 run(`const now=Date.parse('2026-11-30T19:05:00Z');
 const quote={price:20,timestamp_ms:now-60_000,source:'pyPSX Paper API',kind:'PAPER_QUOTE'};`);
 assert.equal(run('validCurrentQuote(quote,now)'), true);
 for(const stamp of ['undefined','now+1','now-600_000','now-900_001','now/1000','now-0.5']){
  assert.equal(run(`validCurrentQuote({...quote,timestamp_ms:${stamp}},now)`), false, stamp);
 }
 assert.equal(run("validCurrentQuote({...quote,source:'unknown'},now)"), false);
});

test('pullback filter includes conditional retests and blocks a mismatched close', () => {
 const run = scanner();
 run(`const day=auditExpectedDate();
 const result={symbol:'TEST',date:day,close:20,bestPlan:{type:'BREAKOUT RETEST'}};
 bulkData={as_of:day,revision:'primary',source:'pyPSX Paper API',stocks:{TEST:{status:'available'}}};
 bulkAuthenticated=true;`);
 assert.equal(run('auditPullbackPlan(result).type'), 'BREAKOUT RETEST');
 assert.equal(run('auditVettedPlan(result)'), null);
 assert.equal(run("auditPullbackPlan({...result,bestPlan:{type:'BREAKOUT CONFIRMATION'}})"), null);
 run(`auditQuotePayload={revision:'primary',session_date:day,prices:{TEST:{
   kind:'EOD_CLOSE',source:'Official PSX Historical Daily Table',session_date:day,price:21
 }}};`);
 assert.equal(run('auditPullbackPlan(result)'), null);
});
