const pagesOrigin = 'https://eitizazulhassan.github.io';
const minute = 60_000;
const karachiDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' });

export function currentPrices(rows, now) {
  if (!Array.isArray(rows)) throw new Error('Invalid quote response');
  const prices = new Map();
  const conflicts = new Set();
  for (const row of rows) {
    const symbol = typeof row?.symbol === 'string' ? row.symbol.trim().toUpperCase() : '';
    if (!/^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(symbol)) continue;
    const raw = row.timestamp_ms;
    if (!/^\d+$/.test(String(raw))) continue;
    let stamp = Number(raw);
    if (stamp < 100_000_000_000) stamp *= 1000;
    const price = ['string', 'number'].includes(typeof row.price)
      ? Number(String(row.price).replaceAll(',', '')) : NaN;
    if (!Number.isSafeInteger(stamp) || stamp <= 0 || stamp > now || now - stamp > 15 * minute ||
        !Number.isFinite(price) || price <= 0 || karachiDate.format(stamp) !== karachiDate.format(now)) continue;
    const previous = prices.get(symbol);
    if (previous?.timestamp_ms > stamp) continue;
    if (previous?.timestamp_ms === stamp && previous.price !== price) conflicts.add(symbol);
    prices.set(symbol, { price, timestamp_ms: stamp, kind: 'PAPER_QUOTE', source: 'pyPSX Paper API' });
  }
  for (const symbol of conflicts) prices.delete(symbol);
  return Object.fromEntries(prices);
}

async function seal(payload, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const encoder = new TextEncoder();
  const master = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 240000 },
    master, { name: 'AES-GCM', length: 256 }, false, ['encrypt'],
  );
  const stream = new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream('gzip'));
  const compressed = await new Response(stream).arrayBuffer();
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, compressed));
  function base64(bytes) {
    let binary = '';
    for (let index = 0; index < bytes.length; index += 8192) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
    }
    return btoa(binary);
  }
  return {
    format: 'psx-quotes-aes-gcm-v1', iterations: 240000, compression: 'gzip',
    salt: base64(salt), nonce: base64(nonce), ciphertext: base64(encrypted),
  };
}

export class QuoteSnapshot {
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    const configured = Boolean(this.env.PYPSX_API_KEY && this.env.PYPSX_SECRET_KEY &&
      this.env.MARKET_PASSWORD?.length >= 20);
    if (path === '/refresh') {
      if (!configured) return Response.json({ status: 'Secrets required' }, { status: 503 });
      return this.inFlight ??= this.refresh().finally(() => { this.inFlight = null; });
    }
    const snapshot = await this.storage.get('snapshot');
    if (path === '/quotes' && snapshot) return Response.json(snapshot.envelope);
    return Response.json({
      status: !configured ? 'Secrets required' : snapshot ? 'Snapshot available' : 'Awaiting snapshot',
      stocks: snapshot?.stocks ?? 0,
      generated_at: snapshot?.generatedAt ?? null,
      newest_quote_at: snapshot?.newestQuoteAt ?? null,
    }, { status: path === '/quotes' || !configured ? 503 : 200 });
  }

  async refresh() {
    const previous = await this.storage.get('snapshot');
    const now = Date.now();
    if (previous && now - Date.parse(previous.generatedAt) < 4 * minute) {
      return Response.json({ status: 'Recently refreshed' });
    }
    const response = await fetch('https://paper-api.pypsx.com/market/prices', {
      headers: {
        'PYPSX-API-KEY-ID': this.env.PYPSX_API_KEY,
        'PYPSX-API-SECRET-KEY': this.env.PYPSX_SECRET_KEY,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error('Quote provider HTTP ' + response.status);
    const payload = await response.json();
    const observedAt = Date.now();
    const prices = currentPrices(payload.symbols, observedAt);
    const stocks = Object.keys(prices).length;
    if (stocks < 20) throw new Error('Insufficient recent quote coverage: ' + stocks);
    const generatedAt = new Date(observedAt).toISOString();
    const newestQuoteAt = new Date(Math.max(...Object.values(prices).map(q => q.timestamp_ms))).toISOString();
    const envelope = await seal({
      schema: 'psx-quotes-v1', source: 'pyPSX Paper API', generated_at: generatedAt,
      as_of_ms: observedAt, prices,
    }, this.env.MARKET_PASSWORD);
    await this.storage.put('snapshot', { stocks, generatedAt, newestQuoteAt, envelope });
    return Response.json({ status: 'Updated', stocks, generated_at: generatedAt });
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method !== 'GET') return new Response(null, { status: 405 });
    if (!['/', '/quotes'].includes(pathname)) return new Response(null, { status: 404 });
    const result = await env.QUOTE_SNAPSHOT.getByName('regular-market').fetch('https://snapshot.internal' + pathname);
    const response = new Response(result.body, result);
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Access-Control-Allow-Origin', pagesOrigin);
    return response;
  },

  async scheduled(controller, env) {
    // Cron is UTC. PSX's regular market has two separate Friday sessions.
    const scheduled = new Date(controller.scheduledTime);
    const utcMinute = scheduled.getUTCHours() * 60 + scheduled.getUTCMinutes();
    const friday = scheduled.getUTCDay() === 5;
    const trading = friday
      ? (utcMinute >= 257 && utcMinute < 420) || (utcMinute >= 572 && utcMinute < 690)
      : utcMinute >= 272 && utcMinute < 630;
    if (!trading) return;
    const result = await env.QUOTE_SNAPSHOT.getByName('regular-market').fetch('https://snapshot.internal/refresh');
    if (!result.ok) throw new Error('Scheduled quote refresh HTTP ' + result.status);
  },
};
