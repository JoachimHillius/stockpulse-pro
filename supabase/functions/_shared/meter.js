// Meter squares for Telegram messages come from the database (sp_meter_sq), so the colours live in one place.
// A failed lookup returns '' — the alert still goes out, just without squares.
export async function meterSquares(supa, level, strong) {
  const { data, error } = await supa.rpc('sp_meter_sq', { p_n: level, p_strong: strong, p_up: true });
  return error ? '' : data || '';
}
