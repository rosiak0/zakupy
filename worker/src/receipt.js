// Odczyt paragonu ze zdjęcia. Zdjęcie trafia tylko do modelu, nigdzie go nie zapisujemy.

const MODEL = '@cf/qwen/qwen3.8-27b';
const MAX_PHOTO = 6_000_000; // znaków base64
const NO_THINKING = { chat_template_kwargs: { enable_thinking: false }, temperature: 0 }; // z „rozmyślaniem” przekracza limit czasu

const READ_PROMPT = `To zdjęcie polskiego paragonu. Przepisz WSZYSTKIE pozycje po kolei, niczego nie pomijaj ani nie łącz powtarzających się pozycji.
Zwróć wyłącznie JSON: {"items":[{"name":"nazwa dokładnie jak na paragonie","qty":ilość lub waga,"price":cena jednostkowa,"total":wartość przed opustem,"discount":kwota z linii OPUST pod tą pozycją jako liczba dodatnia lub 0}],"sum":SUMA PLN,"date":"RRRR-MM-DD albo null, gdy daty nie widać na zdjęciu","store":"nazwa sieci sklepów, np. Biedronka, Lidl, Rossmann, albo null, gdy na zdjęciu nie widać nazwy sklepu ani firmy"}
Liczby z kropką. Bez komentarzy i bez markdown.`;

// Zwraca strumień SSE modelu bez zmian: telefon sam składa tekst i pokazuje postęp, a serwer nie zużywa czasu procesora
export async function readReceipt(ai, photo) {
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(photo.slice(0, 40)) || photo.length > MAX_PHOTO) return null;
    return ai.run(MODEL, {
        messages: [{ role: 'user', content: [{ type: 'text', text: READ_PROMPT }, { type: 'image_url', image_url: { url: photo } }] }],
        max_tokens: 6000, stream: true, ...NO_THINKING,
    });
}

const isList = (a, max) => Array.isArray(a) && a.length > 0 && a.length <= max && a.every(x => typeof x === 'string' && x.length <= 120);

export async function matchNames(ai, { names, products, categories }) {
    if (!isList(names, 150) || !isList(products, 1000) || !isList(categories, 60)) return null;
    const list = a => a.map((x, i) => `${i}: ${x}`).join('\n');
    const res = await ai.run(MODEL, {
        messages: [{ role: 'user', content: `Dopasuj skrócone nazwy z polskiego paragonu do produktów z listy zakupów rodziny.
Kategorie (numer: nazwa):
${list(categories)}
Produkty z listy (numer: nazwa):
${list(products)}
Pozycje z paragonu (numer: nazwa):
${list(names)}
Dla każdej pozycji, po kolei, podaj obiekt. Gdy na liście jest produkt oznaczający ten sam rodzaj towaru: {"i":numer pozycji,"p":numer produktu}. Gdy go nie ma: {"i":numer pozycji,"n":"pełna czytelna nazwa po polsku, bez gramatury","k":numer kategorii}.
Inna marka, odmiana lub wielkość opakowania to nadal ten sam rodzaj towaru (np. masło extra to masło). Nie dopasowuj na siłę innego rodzaju towaru. Zwróć wyłącznie tablicę JSON.` }],
        max_tokens: 6000, ...NO_THINKING,
    });
    const text = res.choices ? res.choices[0].message.content : res.response;
    return typeof text === 'string' ? text : JSON.stringify(text);
}
