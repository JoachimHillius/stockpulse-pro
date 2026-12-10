// STEP 169: the helper every edge-function Telegram sender uses (see tier.js for the rules).
// The tier lists are read from the database function tg_tier — there is no list in code.
import { addTierToText, candidateSymbols, LARGE_SQUARE, MAG_SQUARE } from './tier.js';

export { addTierToText, candidateSymbols, lineSymbol, LARGE_SQUARE, MAG_SQUARE } from './tier.js';

// Returns the text with the tier square(s) added. Never throws: a failed lookup sends the message as it was.
// deno-lint-ignore no-explicit-any
export async function addTier(supa: any, text: string): Promise<string> {
  try {
    const symbols = candidateSymbols(text);
    if (!symbols.length) return text;
    const squares: Record<string, string> = {};
    await Promise.all(symbols.map(async (symbol) => {
      const { data, error } = await supa.rpc('tg_tier', { p_symbol: symbol });
      squares[symbol] = !error && (data === MAG_SQUARE || data === LARGE_SQUARE) ? data : '';   // anything else = no square
    }));
    return addTierToText(text, (symbol: string) => squares[symbol] || '');
  } catch (e) {
    console.error('[tier]', String(e).slice(0, 120));
    return text;
  }
}
