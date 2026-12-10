// Read-only helper: 5-minute bars (incl. pre/post market) for one symbol from Yahoo's public chart endpoint.
import { guard } from '../_shared/guard.ts';
Deno.serve(guard(async (req: Request) => {
  const body = await req.json().catch(() => ({}));
  const sym = String(body.symbol || '').toUpperCase().replace(/[^A-Z.\-]/g, '').slice(0, 10);
  if (!sym) return Response.json({ error: 'symbol required' }, { status: 400 });
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?interval=5m&range=1d&includePrePost=true`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) return Response.json({ error: `yahoo ${r.status}` }, { status: 502 });
  const j = await r.json();
  const res = j?.chart?.result?.[0];
  if (!res) return Response.json({ error: 'no data' }, { status: 404 });
  const q = res.indicators?.quote?.[0] || {};
  const prev = res.meta?.chartPreviousClose ?? res.meta?.previousClose ?? null;
  const bars = (res.timestamp || []).map((t: number, i: number) => ({
    t: new Date(t * 1000).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }),
    h: q.high?.[i], c: q.close?.[i], v: q.volume?.[i],
  })).filter((b: any) => b.c != null);
  return Response.json({ symbol: sym, prev, bars });
}));
