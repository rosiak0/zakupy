// Zmiany w dokumencie listy zakupów — wspólne dla pośrednika i strony (index.html ma kopię tych funkcji).
//
// Dokument: { shopping: {kat: [item]}, recipes: {nazwa: [skł]}, planned: [{name}], recipeMeta: {nazwa: {...}},
//             trip: null | {start, cart: [klucz]}, history: [wpis] }
//
// Zmiana to jeden z obiektów:
//   { t: 'cat', cat, v: true | null }            dodanie (pustej) / usunięcie kategorii
//   { t: 'item', cat, name, v: item | null }     ustawienie / usunięcie artykułu
//   { t: 'recipe', name, v: [skł] | null }
//   { t: 'meta', name, v: {...} | null }
//   { t: 'planned', name, v: true | false }
//   { t: 'trip', v: {start} | null }             nowe zakupy (pusty koszyk) / koniec zakupów
//   { t: 'cart', key, v: true | false }
//   { t: 'history', d, v: wpis | null }          wpis w całości (nowy albo poprawiony) / usunięcie

export function emptyDoc() {
    return { shopping: {}, recipes: {}, planned: [], recipeMeta: {}, trip: null, history: [] };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const itemsOf = (doc, cat) => (doc.shopping && doc.shopping[cat]) || [];

export function diffDocs(base, local) {
    const out = [];
    const bs = base.shopping || {}, ls = local.shopping || {};

    for (const cat of Object.keys(ls)) if (!(cat in bs)) out.push({ t: 'cat', cat, v: true });
    for (const cat of Object.keys(ls)) {
        const bItems = new Map(itemsOf(base, cat).map(i => [i.name, i]));
        const lItems = new Map(itemsOf(local, cat).map(i => [i.name, i]));
        for (const [name, it] of lItems) if (!same(bItems.get(name), it)) out.push({ t: 'item', cat, name, v: it });
        for (const name of bItems.keys()) if (!lItems.has(name)) out.push({ t: 'item', cat, name, v: null });
    }
    for (const cat of Object.keys(bs)) if (!(cat in ls)) out.push({ t: 'cat', cat, v: null });

    const br = base.recipes || {}, lr = local.recipes || {};
    for (const n of Object.keys(lr)) if (!same(br[n], lr[n])) out.push({ t: 'recipe', name: n, v: lr[n] });
    for (const n of Object.keys(br)) if (!(n in lr)) out.push({ t: 'recipe', name: n, v: null });

    const bm = base.recipeMeta || {}, lm = local.recipeMeta || {};
    for (const n of Object.keys(lm)) if (!same(bm[n], lm[n])) out.push({ t: 'meta', name: n, v: lm[n] });
    for (const n of Object.keys(bm)) if (!(n in lm)) out.push({ t: 'meta', name: n, v: null });

    const bp = new Set((base.planned || []).map(d => d.name)), lp = new Set((local.planned || []).map(d => d.name));
    for (const n of lp) if (!bp.has(n)) out.push({ t: 'planned', name: n, v: true });
    for (const n of bp) if (!lp.has(n)) out.push({ t: 'planned', name: n, v: false });

    const bt = base.trip || null, lt = local.trip || null;
    const tripChanged = (bt && bt.start) !== (lt && lt.start);
    if (tripChanged) out.push({ t: 'trip', v: lt ? { start: lt.start } : null });
    if (lt) {
        const bc = new Set(!tripChanged && bt ? bt.cart || [] : []), lc = new Set(lt.cart || []);
        for (const k of lc) if (!bc.has(k)) out.push({ t: 'cart', key: k, v: true });
        for (const k of bc) if (!lc.has(k)) out.push({ t: 'cart', key: k, v: false });
    }

    const bh = new Map((base.history || []).map(h => [h.d, h])), lh = new Set((local.history || []).map(h => h.d));
    for (const h of local.history || []) if (!same(bh.get(h.d), h)) out.push({ t: 'history', d: h.d, v: h });
    for (const d of bh.keys()) if (!lh.has(d)) out.push({ t: 'history', d, v: null });

    return out;
}

export function applyChanges(doc, changes) {
    doc.shopping = doc.shopping || {};
    doc.recipes = doc.recipes || {};
    doc.planned = doc.planned || [];
    doc.recipeMeta = doc.recipeMeta || {};
    doc.history = doc.history || [];
    if (doc.trip === undefined) doc.trip = null;

    for (const c of changes) {
        if (!c || typeof c !== 'object') continue;
        switch (c.t) {
            case 'cat':
                if (typeof c.cat !== 'string' || !c.cat) break;
                if (c.v === null) delete doc.shopping[c.cat];
                else if (!doc.shopping[c.cat]) doc.shopping[c.cat] = [];
                break;
            case 'item': {
                if (typeof c.cat !== 'string' || typeof c.name !== 'string') break;
                const arr = doc.shopping[c.cat] || (c.v ? (doc.shopping[c.cat] = []) : null);
                if (!arr) break;
                const idx = arr.findIndex(i => i && i.name === c.name);
                if (c.v === null) { if (idx !== -1) arr.splice(idx, 1); }
                else if (c.v && typeof c.v === 'object' && typeof c.v.name === 'string') {
                    if (idx === -1) arr.push(c.v); else arr[idx] = c.v;
                }
                break;
            }
            case 'recipe':
                if (typeof c.name !== 'string') break;
                if (c.v === null) delete doc.recipes[c.name];
                else if (Array.isArray(c.v)) doc.recipes[c.name] = c.v;
                break;
            case 'meta':
                if (typeof c.name !== 'string') break;
                if (c.v === null) delete doc.recipeMeta[c.name];
                else if (c.v && typeof c.v === 'object') doc.recipeMeta[c.name] = c.v;
                break;
            case 'planned':
                if (typeof c.name !== 'string') break;
                if (c.v) { if (!doc.planned.some(d => d.name === c.name)) doc.planned.push({ name: c.name }); }
                else doc.planned = doc.planned.filter(d => d.name !== c.name);
                break;
            case 'trip':
                if (c.v && typeof c.v.start === 'string') {
                    if (!doc.trip || doc.trip.start !== c.v.start) doc.trip = { start: c.v.start, cart: [] };
                } else if (c.v === null) doc.trip = null;
                break;
            case 'cart':
                if (!doc.trip || typeof c.key !== 'string') break;
                if (c.v) { if (!doc.trip.cart.includes(c.key)) doc.trip.cart.push(c.key); }
                else doc.trip.cart = doc.trip.cart.filter(k => k !== c.key);
                break;
            case 'history':
                if (c.v === null) doc.history = doc.history.filter(h => h.d !== c.d);
                else if (c.v && typeof c.v.d === 'string') {
                    const at = doc.history.findIndex(h => h.d === c.v.d);
                    if (at !== -1) doc.history[at] = c.v; else doc.history.push(c.v);
                    doc.history.sort((a, b) => a.d.localeCompare(b.d));
                    if (doc.history.length > 100) doc.history = doc.history.slice(-100);
                }
                break;
        }
    }
    return doc;
}
