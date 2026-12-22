import { json, config, validSession, originIsSame } from './_auth.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif'
]);

export async function onRequestPost({ request, env }) {
  const cfg = config(env);
  if (!cfg) return json({ error: 'Admin security is not configured.' }, 503);
  if (!originIsSame(request)) return json({ error: 'Request origin rejected.' }, 403);
  if (!await validSession(request, cfg.secret)) {
    return json({ error: 'Please log in to the admin panel again.' }, 401);
  }

  const privateKey = env.IMAGEKIT_PRIVATE_KEY || '';
  if (!privateKey.startsWith('private_')) {
    return json({ error: 'Image uploads are not configured. Please check the ImageKit private key setting.' }, 503);
  }

  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_IMAGE_BYTES + 128 * 1024) {
    return json({ error: 'This image is too large. Please choose an image smaller than 10 MB.' }, 413);
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: 'The image upload request was not valid.' }, 400);
  }

  const file = form.get('file');
  if (!file || typeof file.arrayBuffer !== 'function' || typeof file.name !== 'string') {
    return json({ error: 'Please choose an image file to upload.' }, 400);
  }
  if (!ALLOWED_TYPES.has(file.type)) {
    return json({ error: 'Please use a JPG, PNG, WebP, AVIF, or GIF image.' }, 415);
  }
  if (file.size < 1 || file.size > MAX_IMAGE_BYTES) {
    return json({ error: 'Please choose an image smaller than 10 MB.' }, 413);
  }

  const safeName = file.name
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(-100) || 'product-image';
  const uploadForm = new FormData();
  uploadForm.append('file', file, safeName);
  uploadForm.append('fileName', safeName);
  uploadForm.append('folder', '/aa-cosmetics/products');
  uploadForm.append('useUniqueFileName', 'true');

  let response;
  try {
    response = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + btoa(privateKey + ':')
      },
      body: uploadForm
    });
  } catch {
    return json({ error: 'ImageKit could not be reached. Please try again.' }, 502);
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.url !== 'string' || !result.url.startsWith('https://')) {
    const message = typeof result.message === 'string'
      ? result.message.slice(0, 240)
      : 'ImageKit rejected this upload.';
    return json({ error: message }, response.status >= 500 ? 502 : 400);
  }

  return json({
    url: result.url,
    fileId: result.fileId || null,
    name: result.name || safeName
  });
}
