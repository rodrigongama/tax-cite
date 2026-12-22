import { StorageService } from './storage.service.js';

// Round trip against the real bucket: upload, download, presigned URL, delete.
const storage = new StorageService();
const key = `smoke/${Date.now()}.txt`;
const text = 'tax-cite neon storage smoke test';

await storage.upload(key, text, 'text/plain');
const back = new TextDecoder().decode(await storage.download(key));
if (back !== text) throw new Error(`content mismatch: ${back}`);
const url = await storage.url(key, 60);
const res = await fetch(url);
if ((await res.text()) !== text) throw new Error('presigned URL mismatch');
await storage.delete(key);
if (await storage.exists(key)) throw new Error('object still exists');
console.log('storage ok: upload, download, presigned url, delete');
