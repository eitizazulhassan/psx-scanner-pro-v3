const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {gunzipSync} = require('node:zlib');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const input = JSON.parse(gunzipSync(readFileSync(process.argv[2])));
const html = readFileSync(join(__dirname,'../index.html'),'utf8');
const context = vm.createContext({input, console, window:{addEventListener(){}},
 document:{addEventListener(){},getElementById(){return {replaceChildren(){},children:[],addEventListener(){}}}}});
for (const [,script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInContext(script,context);
const run = s => vm.runInContext(s,context);
(async () => {
 run(`let clock=Date.parse(input.as_of+'T15:00:00Z');
 Date=class extends Date {constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock}};
 bulkValidate(input); bulkData=input; bulkAuthenticated=true;`);
 const symbols=Object.keys(input.stocks), scan=run('async symbols=>Promise.all(symbols.map(get))');
 let start=performance.now();
 const all=await scan(symbols), cold=performance.now()-start;
 start=performance.now();
 const cached=await scan(symbols), warm=performance.now()-start;
 assert(all.every((x,i)=>x===cached[i]));
 const cases={breakout:0,nearBullish:0,strongMomentum:0,pullback:0,conditional:0,verified:0};
 const violations=[];
 let analyzed=0,fresh=0,plans=0;
 const tally={};
 const excluded={insufficient:0,stale:0};
 const close=(a,b)=>Math.abs(a-b)<1e-8;
 for(const [i,x] of all.entries()){
  if(!x){excluded.insufficient++;continue;}
  analyzed++;
  const bars=x.candles;
  assert.equal(x.support,Math.min(...bars.slice(-11,-1).map(b=>b.low)));
  assert.equal(x.resistance,Math.max(...bars.slice(-21,-1).map(b=>b.high)));
  assert(close(x.avgVolume,bars.slice(-21,-1).reduce((n,b)=>n+b.volume,0)/20));
  assert(close(x.ratio,x.avgVolume>0?bars.at(-1).volume/x.avgVolume:0));
  assert.equal(x.close,bars.at(-1).close);
  for(const p of x.plans){
   plans++;
   const valid=p.stop>0&&p.stop<p.lo&&p.lo<=p.hi&&p.hi<p.t1&&p.t1<p.t2&&p.t2<p.t3&&
    close(p.risk,100*(p.hi-p.stop)/p.hi)&&close(p.actualRR,(p.t1-p.hi)/(p.hi-p.stop))&&
    [p.t1,p.t2,p.t3].every((t,n)=>(t-p.hi)/(p.hi-p.stop)>=[1.5,2.2,3][n]-1e-8)&&
    [p.stop,p.lo,p.hi,p.t1,p.t2,p.t3].every(n=>close(n*100,Math.round(n*100)));
   if(!valid) violations.push({symbol:symbols[i],type:p.type});
  }
  context.x=x;
  if(run('auditFreshHistory(x)')){
   fresh++;
   tally[x.signal]=(tally[x.signal]||0)+1;
   cases.breakout+=Number(x.breakout);
   cases.nearBullish+=Number(x.signal==='NEAR BULLISH');
   cases.strongMomentum+=Number(x.signal==='STRONG MOMENTUM');
   cases.pullback+=Number(!!run('auditPullbackPlan(x)'));
   const conditional=run('auditConditionalPlan(x)');
   if(conditional) assert(x.volume>=10000&&x.avgVolume>=10000&&x.ratio>=1.15&&x.ratio<=8&&conditional.risk<=6&&conditional.actualRR>=1.5-1e-9&&conditional.entryDistance<=3);
   cases.conditional+=Number(!!conditional);
   cases.verified+=Number(!!run('auditVettedPlan(x)'));
  }else{excluded.stale++;}
 }
 assert.equal(cases.verified,0);
 console.log(JSON.stringify({date:input.as_of,universe:symbols.length,analyzed,fresh,excluded,plans,cases,signals:tally,coldMs:Math.round(cold),cachedMs:Math.round(warm*100)/100,violations},null,2));
 assert.equal(violations.length,0);
})().catch(e=>{console.error(e);process.exitCode=1});
