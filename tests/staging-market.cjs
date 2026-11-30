const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const {performance} = require('node:perf_hooks');
const {chromium, webkit, devices} = require('playwright');

async function audit(engine, device, name) {
 const browser = await engine.launch();
 try {
  const context = await browser.newContext({...devices[device], acceptDownloads: true});
  const page = await context.newPage();
  const url = 'http://localhost:8765';
  await page.goto(url);
  await page.locator('#psxAccessCode').fill(process.env.MARKET_PASSWORD);
  await page.locator('#unlockMarket').click();
  await page.locator('#secureUnlockPanel').waitFor({state:'hidden'});
  const start = performance.now();
  await page.locator('#scanBtn').click();
  await page.waitForFunction(() => !active && total > 0 && done === total);
  const scanMs = Math.round(performance.now() - start);
  const results = await page.evaluate(async () => {
   const counts = {breakout:0, nearBullish:0, strongMomentum:0, pullback:0, conditional:0, verified:0};
   const require = (ok, label) => { if(!ok) throw Error(label); };
   const closeTo = (a,b) => Math.abs(a-b) <= 1e-8 * Math.max(1, Math.abs(b));
   const tickUp = n => Math.ceil(n * 100 - 1e-9) / 100;
   require(bulkAuthenticated && bulkData.as_of === '2026-11-30', 'November 30 authenticated history');
   require(done === universe.length && fail === 0 && new Set(universe).size === Object.keys(bulkData.stocks).length &&
     universe.every(s => Object.hasOwn(bulkData.stocks,s)), 'full snapshot universe scanned');
   let fresh = 0, plansChecked = 0;
   for(const stock of items) {
    const bars = auditHistory(stock.symbol);
    const current = bars.at(-1);
    const prior = bars.slice(-21,-1);
    const avgVol = prior.reduce((sum,bar) => sum+bar.volume,0)/20;
    require(stock.support === Math.min(...bars.slice(-11,-1).map(b=>b.low)), 'support from prior 10 lows');
    require(stock.resistance === Math.max(...prior.map(b=>b.high)), 'resistance from prior 20 highs');
    require(stock.volume === current.volume && closeTo(stock.avgVolume,avgVol) &&
      closeTo(stock.ratio,current.volume/avgVol), 'relative volume from prior 20 sessions');
    if(stock.breakout) require(stock.close > stock.resistance && stock.ratio >= 1.5, 'breakout price and volume');
    if(auditFreshHistory(stock) && stock.date === bulkData.as_of) {
     fresh++;
     counts.breakout += Number(stock.breakout);
     counts.nearBullish += Number(stock.signal === 'NEAR BULLISH');
     counts.strongMomentum += Number(stock.signal === 'STRONG MOMENTUM');
    }
    counts.pullback += Number(Boolean(auditPullbackPlan(stock)));
    const plan = auditConditionalPlan(stock);
    counts.conditional += Number(Boolean(plan));
    counts.verified += Number(Boolean(auditVettedPlan(stock)));
    for(const p of stock.plans) {
     const risk = p.hi-p.stop;
     require(p.stop>=.01 && p.stop<p.lo && p.lo<=p.hi &&
       [p.stop,p.lo,p.hi,p.t1,p.t2,p.t3].every(v=>closeTo(v*100,Math.round(v*100))), 'entry and stop tick order');
     require([p.t1,p.t2,p.t3].every((v,i)=>closeTo(v,tickUp(p.hi+risk*[1.5,2.2,3][i]))), 'target multiples');
     require(closeTo(p.risk,100*risk/p.hi) && (p.t1-p.hi)/risk>=1.5-1e-9, 'risk and reward');
     plansChecked++;
    }
    if(plan) require(stock.avgVolume>=10000 && stock.ratio>=1.15 && stock.ratio<=8 &&
      plan.risk<=6 && plan.entryDistance<=3 && closeTo(plan.actualRR,(plan.t1-plan.hi)/(plan.hi-plan.stop)), 'conditional gates');
   }
   require(counts.verified === 0, 'no independently verified entry');
   const symbol = items[0].symbol;
   require((await get(symbol)) === (await get(symbol.toLowerCase())), 'cached single-symbol analysis');
   return {universe:total, analyzed:items.length, fresh, coverage:bulkData.coverage, counts, plansChecked};
  });
  const [download] = await Promise.all([page.waitForEvent('download'),page.evaluate(() => exportCSV())]);
  const csv = (await readFile(await download.path(),'utf8')).split('\r\n');
  assert.equal(csv.length, results.analyzed+1);
  assert.match(csv[0], /"Target3","Reward \/ Risk \(Target1\)","Latest Volume","Average Volume"/);
  const refresh = page.waitForResponse(r => r.url().includes('/market.enc.json') && r.ok());
  await page.locator('#refreshBulk').click();
  await refresh;
  const autoRefresh = page.waitForResponse(r => r.url().includes('/market.enc.json') && r.ok());
  await page.reload();
  await autoRefresh;
  await page.locator('#secureUnlockPanel').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(() => bulkAuthenticated), true);
  for(const value of ['BREAKOUT','NEAR BULLISH','STRONG MOMENTUM','PULLBACK','PENDING','ENTRY']) {
   await page.locator('#filter').selectOption(value);
   await page.evaluate(() => draw());
   const label = await page.locator('#summary').textContent();
   assert.ok(label.trim());
   if(value === 'PENDING') assert.match(label,new RegExp('UNVERIFIED • '+results.counts.conditional+' matching'));
   if(value === 'ENTRY') assert.match(label,/No stocks currently meet both/);
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1));
  console.log(JSON.stringify({browser:name, scanMs, ...results}));
 } finally {
  await browser.close();
 }
}

(async () => {
 await audit(chromium,'Pixel 7','Android Chromium');
 await audit(webkit,'iPhone 13','Mobile WebKit');
})().catch(err => {
 console.error(err.message);
 process.exitCode = 1;
});
