#!/usr/bin/env node
/**
 * End-to-end smoke test against a running server (used by CI, handy
 * after a deploy too):
 *
 *   node scripts/smoke-test.mjs http://localhost:3000 admin@example.com 'password'
 *
 * Signs in, creates a folder, uploads a file through the real presigned
 * S3/MinIO path, downloads it back, zips the folder, and checks the web
 * app is being served. Cleans up after itself (the folder goes to the
 * Bin). Exits non-zero on the first failure.
 */
const [base = 'http://localhost:3000', email, password] = process.argv.slice(2);
if (!email || !password) {
  console.error('usage: node scripts/smoke-test.mjs BASE_URL EMAIL PASSWORD');
  process.exit(2);
}

let token;
async function api(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}
function step(name, ok, detail) {
  if (!ok) {
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
    process.exit(1);
  }
  console.log(`ok   ${name}`);
}

const health = await fetch(`${base}/healthz`).then((r) => r.json());
step('health check', health.status === 'ok', JSON.stringify(health));

const login = await api('POST', '/auth/login', { email, password });
token = login.accessToken;
step('sign in', !!token && !!login.rootFolderId);

const folder = await api('POST', '/folders', { name: `smoke-${Date.now()}`, parentId: login.rootFolderId });
step('create folder', !!folder.id);

// A multi-part upload straight to S3 with presigned URLs, as the browser does.
const content = `smoke test ${new Date().toISOString()}\n`.repeat(50);
const bytes = new TextEncoder().encode(content);
const init = await api('POST', '/files/uploads', { folderId: folder.id, name: 'hello.txt', sizeBytes: bytes.length, mimeType: 'text/plain' });
const parts = [];
for (const p of init.parts) {
  const res = await fetch(p.url, { method: 'PUT', body: bytes });
  step(`upload part ${p.partNumber} to storage`, res.ok, `${res.status} ${await res.text().catch(() => '')}`.slice(0, 300));
  parts.push({ partNumber: p.partNumber, eTag: res.headers.get('etag') });
}
const file = await api('POST', `/files/uploads/${init.fileId}/complete`, { parts });
step('complete upload', file.status === 'complete' && file.sizeBytes === bytes.length, JSON.stringify(file));

const empty = await api('POST', '/files/uploads', { folderId: folder.id, name: '.keep', sizeBytes: 0 });
step('empty file', empty.completed === true);

const { url } = await api('GET', `/files/${file.id}/download`);
const back = await fetch(url).then((r) => r.text());
step('download matches upload', back === content, `${back.length} vs ${content.length} bytes`);

const listing = await api('GET', `/folders/${folder.id}`);
step('listing shows both files', listing.files.length === 2, listing.files.map((f) => f.name).join(', '));

const zip = await api('POST', '/downloads/zip', { folderIds: [folder.id] });
const zipRes = await fetch(base + zip.url);
const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
const zipText = new TextDecoder('latin1').decode(zipBytes);
step(
  'folder downloads as zip',
  zipRes.ok && zipBytes[0] === 0x50 && zipBytes[1] === 0x4b && zipText.includes('hello.txt') && zipText.includes(content.slice(0, 20)),
  `${zipRes.status}, ${zipBytes.length} bytes`,
);

const html = await fetch(`${base}/`).then((r) => r.text());
step('web app is served', html.includes('<div id="root">'), html.slice(0, 120));

await api('DELETE', `/folders/${folder.id}`);
step('clean up (folder to Bin)', true);
console.log('\nsmoke test passed');
