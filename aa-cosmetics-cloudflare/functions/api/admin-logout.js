import { json, originIsSame, cookie } from './_auth.js';

export async function onRequestPost({ request }) {
  if (!originIsSame(request)) return json({ error: 'Request origin rejected' }, 403);
  return json({ loggedOut: true }, 200, { 'Set-Cookie': cookie('', 0) });
}
