import { json, config, validSession } from './_auth.js';

export async function onRequestGet({ request, env }) {
  const cfg = config(env);
  if (!cfg) return json({ error: 'Admin security is not configured' }, 503);
  const authenticated = await validSession(request, cfg.secret);
  return json({ authenticated }, authenticated ? 200 : 401);
}
