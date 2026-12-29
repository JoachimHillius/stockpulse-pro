// Who may call a function. A request needs one of:
//   - the server secret (database and scheduled jobs send it),
//   - the service key (one function calling another),
//   - a signed-in admin — only for the functions the page calls ({ admin: true }).
// The public key alone is never enough, and nothing passes if the secret is not set.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

// for one function calling another (or itself): the gateway wants a key, the guard accepts either header
export function serverHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    'x-cron-secret': Deno.env.get('CRON_SECRET') || '',
  };
}

// compares every character so response timing says nothing about the secret
function same(given: string, expected: string): boolean {
  if (!expected || given.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}

// the database checks the token's signature and the admin flag in one call
export async function isAdmin(token: string): Promise<boolean> {
  try {
    const response = await fetch(Deno.env.get('SUPABASE_URL')! + '/rest/v1/rpc/sp_is_admin', {
      method: 'POST', body: '{}', signal: AbortSignal.timeout(8000),
      headers: { apikey: Deno.env.get('SUPABASE_ANON_KEY')!, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    });
    return response.ok && (await response.json()) === true;
  } catch (_e) {
    return false;
  }
}

async function allowed(req: Request, admin: boolean): Promise<boolean> {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (same(req.headers.get('x-cron-secret') || '', Deno.env.get('CRON_SECRET') || '')) return true;
  if (same(token, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '')) return true;
  return admin && !!token && await isAdmin(token);
}

export function guard(handler: (req: Request) => Response | Promise<Response>, { admin = false } = {}) {
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    const response = await allowed(req, admin) ? await handler(req) : Response.json({ error: 'not allowed' }, { status: 401 });
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    return new Response(response.body, { status: response.status, headers });
  };
}
