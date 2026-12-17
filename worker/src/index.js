// Pośrednik listy zakupów: przechowuje dane w Durable Object i scala zmiany z wielu telefonów.
//
// Każde zapytanie musi mieć nagłówek X-Family-Code zgodny z sekretem FAMILY_CODE.
//   GET  /data?rev=N     → { rev, doc } albo { rev, unchanged: true }, gdy rev się zgadza
//   POST /changes        → body { changes: [...] } → { rev, doc }
//   PUT  /data           → body { doc } (import / przywracanie kopii) → { rev }
//   GET  /backups        → lista dat kopii
//   GET  /backups/DATA   → { doc } z danego dnia
//   POST /backups        → kopia teraz
//   POST /receipt        → body: zdjęcie paragonu jako data:image/jpeg;base64,… → strumień SSE z odpowiedzią modelu
//   POST /receipt/names  → body { names, products, categories } → { text } (dopasowanie nazw z paragonu do produktów)
// Parametr ?doc=test wybiera osobny dokument testowy.

import { DurableObject } from 'cloudflare:workers';
import { applyChanges, emptyDoc } from './changes.js';
import { readReceipt, matchNames } from './receipt.js';

const DOCS = ['main', 'test'];
const BACKUPS_KEEP = 30;
const MAX_DELETES = 25; // ochrona przed przypadkowym masowym kasowaniem

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Family-Code',
    'Access-Control-Max-Age': '86400',
};

const json = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });

async function codeMatches(given, expected) {
    if (!expected) return false;
    const enc = new TextEncoder();
    const [a, b] = await Promise.all([
        crypto.subtle.digest('SHA-256', enc.encode(given || '')),
        crypto.subtle.digest('SHA-256', enc.encode(expected)),
    ]);
    return crypto.subtle.timingSafeEqual(a, b);
}

export default {
    async fetch(request, env) {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

        const url = new URL(request.url);
        const docName = url.searchParams.get('doc') || 'main';
        if (!DOCS.includes(docName)) return json({ error: 'unknown doc' }, 400);

        if (!(await codeMatches(request.headers.get('X-Family-Code'), env.FAMILY_CODE))) {
            await new Promise(r => setTimeout(r, 400)); // spowalnia zgadywanie kodu
            return json({ error: 'unauthorized' }, 401);
        }

        const store = env.STORE.get(env.STORE.idFromName(docName));
        const path = url.pathname.replace(/\/+$/, '') || '/';

        try {
            if (path === '/data' && request.method === 'GET') {
                const since = url.searchParams.has('rev') ? Number(url.searchParams.get('rev')) : null;
                return json(await store.getDoc(since));
            }
            if (path === '/changes' && request.method === 'POST') {
                const body = await request.json();
                if (!Array.isArray(body.changes)) return json({ error: 'changes must be an array' }, 400);
                const result = await store.change(body.changes, MAX_DELETES);
                return json(result, result.error ? 409 : 200);
            }
            if (path === '/data' && request.method === 'PUT') {
                const body = await request.json();
                if (!body.doc || typeof body.doc !== 'object' || !body.doc.shopping) return json({ error: 'doc.shopping required' }, 400);
                return json(await store.replace(body.doc));
            }
            if (path === '/receipt' && request.method === 'POST') {
                const stream = await readReceipt(env.AI, await request.text());
                return stream
                    ? new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', ...CORS } })
                    : json({ error: 'photo required' }, 400);
            }
            if (path === '/receipt/names' && request.method === 'POST') {
                const text = await matchNames(env.AI, await request.json());
                return text === null ? json({ error: 'bad request' }, 400) : json({ text });
            }
            if (path === '/backups' && request.method === 'GET') return json(await store.listBackups());
            if (path === '/backups' && request.method === 'POST') return json(await store.backup());
            const m = path.match(/^\/backups\/(\d{4}-\d{2}-\d{2}(?:-[a-z-]+)?)$/);
            if (m && request.method === 'GET') {
                const doc = await store.getBackup(m[1]);
                return doc ? json({ doc }) : json({ error: 'not found' }, 404);
            }
            return json({ error: 'not found' }, 404);
        } catch (e) {
            const error = String(e && e.message || e);
            // Wyczerpany darmowy dzienny limit Workers AI (odnawia się o północy UTC)
            return json({ error }, /neurons|daily free|\b(3036|4006)\b/i.test(error) ? 429 : 500);
        }
    },

    async scheduled(event, env) {
        await env.STORE.get(env.STORE.idFromName('main')).backup();
    },
};

export class Store extends DurableObject {
    async load() {
        if (this.doc === undefined) {
            this.doc = (await this.ctx.storage.get('doc')) || null;
            this.rev = (await this.ctx.storage.get('rev')) || 0;
        }
    }

    async getDoc(sinceRev) {
        await this.load();
        if (sinceRev !== null && sinceRev === this.rev) return { rev: this.rev, unchanged: true };
        return { rev: this.rev, doc: this.doc };
    }

    async change(changes, maxDeletes) {
        await this.load();
        if (!this.doc) return { error: 'empty', rev: this.rev };
        const deletes = changes.filter(c => (c.t === 'item' || c.t === 'recipe' || c.t === 'cat' || c.t === 'history') && c.v === null).length;
        if (deletes > maxDeletes) return { error: `too many deletes (${deletes})`, rev: this.rev, doc: this.doc };
        if (changes.length) {
            applyChanges(this.doc, changes);
            this.rev++;
            await this.ctx.storage.put({ doc: this.doc, rev: this.rev });
        }
        return { rev: this.rev, doc: this.doc };
    }

    async replace(doc) {
        await this.load();
        if (this.doc) await this.backup('przed-zastapieniem'); // stan sprzed importu zostaje w kopiach
        this.doc = { ...emptyDoc(), ...doc };
        this.rev++;
        await this.ctx.storage.put({ doc: this.doc, rev: this.rev });
        return { rev: this.rev };
    }

    async backup(suffix = '') {
        await this.load();
        if (!this.doc) return { saved: null };
        const key = `backup:${new Date().toISOString().slice(0, 10)}${suffix ? '-' + suffix : ''}`;
        await this.ctx.storage.put(key, this.doc);
        const all = [...(await this.ctx.storage.list({ prefix: 'backup:' })).keys()].sort();
        const old = all.slice(0, Math.max(0, all.length - BACKUPS_KEEP));
        if (old.length) await this.ctx.storage.delete(old);
        return { saved: key, kept: all.length - old.length };
    }

    async listBackups() {
        const keys = [...(await this.ctx.storage.list({ prefix: 'backup:' })).keys()].sort().reverse();
        return { backups: keys.map(k => k.slice('backup:'.length)) };
    }

    async getBackup(date) {
        return (await this.ctx.storage.get(`backup:${date}`)) || null;
    }
}
