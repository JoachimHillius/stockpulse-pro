// STEP 179: the MAG 7+ stocks on the server come from one place, the "mag7" list in sp_compare (the same stocks as
// JR_MAG in the page). No function keeps its own typed copy.
export async function loadMag7(supa) {
  const { data, error } = await supa.from('sp_compare').select('symbol').eq('list', 'mag7');
  if (error) throw new Error('sp_compare mag7 read failed: ' + error.message);
  const symbols = [...new Set((data || []).map((r) => String(r.symbol ?? '').trim().toUpperCase()).filter(Boolean))].sort();
  if (!symbols.length) throw new Error('the MAG 7+ list (sp_compare "mag7") is empty');
  return symbols;
}
