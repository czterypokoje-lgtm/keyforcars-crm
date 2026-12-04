/*
 * Builds src/lib/kfcChat/catalog-snapshot.json: KeyForCars's catalogue for the
 * webshop chat, from both Woo shops' public Store API (no keys). The chat reads
 * this file instantly and refreshes from the shops in the background; run this
 * before a deploy so a fresh server instance starts from recent prices.
 *
 *   npm run kfc:chat-catalog
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadRecordsLive } from '../src/lib/kfcChat/catalog.ts';

const t = Date.now();
const records = await loadRecordsLive();
const out = fileURLToPath(new URL('../src/lib/kfcChat/catalog-snapshot.json', import.meta.url));
writeFileSync(out, `${JSON.stringify({ builtAt: new Date().toISOString(), records })}\n`);
const withFit = records.filter((r) => r.fitment.length).length;
console.log(`kfc chat catalogue: ${records.length} articles, ${withFit} with fitment, ${records.filter((r) => r.price != null).length} priced, ${((Date.now() - t) / 1000).toFixed(0)} s → ${out}`);
