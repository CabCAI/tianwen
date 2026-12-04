/* 确定性原文检索引擎
 * - 只在原文段落中查找关键词，不做同义扩写、不做生成式回答
 * - 精确命中优先；精确结果不足时，才启用有限度的字形近似匹配，并明确标注“近似”
 */

import { normalizeText, parseTimestamp } from './utils.js';
import { docMatchesRegion, resolveDocRegion } from './regions.js';

const SEPARATORS = /[\s,，、;；|/\\]+/;
const MAX_TERMS = 8;

export function parseQuery(query) {
  const raw = String(query || '').trim();
  if (!raw) return [];
  const terms = raw
    .split(SEPARATORS)
    .map((term) => term.trim())
    .filter((term) => term.length > 0)
    .slice(0, MAX_TERMS);
  return [...new Set(terms)];
}

function recencyBonus(publishedAt) {
  const ts = parseTimestamp(publishedAt);
  if (!ts) return 0;
  const days = Math.max(0, (Date.now() - ts) / 86400000);
  return 9 * Math.exp(-days / 420);
}

function countOccurrences(haystack, needle, limit = 4) {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while (count < limit) {
    index = haystack.indexOf(needle, index);
    if (index < 0) break;
    count += 1;
    index += needle.length;
  }
  return count;
}

function fuzzyWindow(haystack, needle) {
  if (needle.length < 3 || haystack.length < needle.length) return null;
  const need = new Map();
  for (const ch of needle) need.set(ch, (need.get(ch) || 0) + 1);
  const width = needle.length;
  let best = { index: -1, ratio: 0 };
  const step = Math.max(1, Math.floor(width / 3));
  for (let i = 0; i <= haystack.length - width; i += step) {
    const windowText = haystack.slice(i, i + width);
    let common = 0;
    const remain = new Map(need);
    for (const ch of windowText) {
      const n = remain.get(ch) || 0;
      if (n > 0) { common += 1; remain.set(ch, n - 1); }
    }
    const ratio = common / width;
    if (ratio > best.ratio) best = { index: i, ratio };
    if (ratio === 1) break;
  }
  return best.ratio >= 0.74 ? best : null;
}

function buildSnippet(text, terms, fuzzyTerm = '') {
  const normalized = normalizeText(text);
  let index = -1;
  let length = 0;
  for (const term of terms) {
    const found = normalized.indexOf(normalizeText(term));
    if (found >= 0 && (index < 0 || found < index)) {
      index = found;
      length = term.length;
    }
  }
  if (index < 0 && fuzzyTerm) {
    const fuzzy = fuzzyWindow(normalized, normalizeText(fuzzyTerm));
    if (fuzzy) { index = fuzzy.index; length = fuzzyTerm.length; }
  }
  if (index < 0) {
    return { text: text.length > 210 ? `${text.slice(0, 210)}…` : text, terms };
  }
  const radius = 92;
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return { text: `${prefix}${text.slice(start, end)}${suffix}`, terms };
}

function matchDocument(entry, terms, { fuzzy = false } = {}) {
  let score = 0;
  let matchedTerms = 0;
  let fuzzyUsed = false;
  let titleHit = false;
  const paragraphHits = new Map();
  const matchedLabels = [];

  const fullText = entry.fullText;
  const normalizedQuery = normalizeText(terms.join(' '));

  for (const term of terms) {
    const needle = normalizeText(term);
    let hit = false;

    if (entry.title.includes(needle)) {
      score += 52;
      hit = true;
      titleHit = true;
      matchedLabels.push(term);
    }
    if (entry.tags.includes(needle)) {
      score += 30;
      hit = true;
    }
    if (entry.agency.includes(needle)) {
      score += 12;
      hit = true;
    }

    for (let i = 0; i < entry.paragraphs.length; i += 1) {
      const para = entry.paragraphs[i];
      const found = para.normalized.indexOf(needle);
      if (found >= 0) {
        const occurrences = countOccurrences(para.normalized, needle);
        score += 18 + Math.min(3, occurrences - 1) * 3;
        hit = true;
        const current = paragraphHits.get(i) || { terms: new Set(), fuzzy: false };
        current.terms.add(term);
        paragraphHits.set(i, current);
        if (!matchedLabels.includes(term)) matchedLabels.push(term);
      }
    }

    if (hit) {
      matchedTerms += 1;
      continue;
    }

    if (fuzzy) {
      let fuzzyHit = null;
      if (entry.title.length < 120) {
        fuzzyHit = fuzzyWindow(entry.title, needle);
        if (fuzzyHit) {
          score += 18;
          hit = true;
          fuzzyUsed = true;
          titleHit = true;
        }
      }
      if (!hit) {
        for (let i = 0; i < entry.paragraphs.length; i += 1) {
          const para = entry.paragraphs[i];
          const fuzzyMatch = fuzzyWindow(para.normalized.slice(0, 1200), needle);
          if (fuzzyMatch) {
            score += 8;
            hit = true;
            fuzzyUsed = true;
            const current = paragraphHits.get(i) || { terms: new Set(), fuzzy: true };
            current.terms.add(term);
            current.fuzzy = true;
            paragraphHits.set(i, current);
            if (!matchedLabels.includes(term)) matchedLabels.push(term);
            break;
          }
        }
      }
      if (hit) matchedTerms += 1;
    }
  }

  if (!matchedTerms) return null;

  if (normalizedQuery && terms.length > 1 && fullText.includes(normalizedQuery)) score += 38;
  if (terms.length === 1 && entry.title.includes(normalizeText(terms[0]))) score += 10;

  score += (matchedTerms / terms.length) * 62;
  score += recencyBonus(entry.doc.publishedAt);
  if (entry.doc.sourceType === 'official') score += 4;
  if (entry.doc.verified) score += 3;

  const snippets = [];
  for (const [index, hit] of [...paragraphHits.entries()].slice(0, 3)) {
    const para = entry.paragraphs[index];
    snippets.push({
      ...buildSnippet(para.text, [...hit.terms], hit.fuzzy ? [...hit.terms][0] : ''),
      heading: para.heading || '',
      index,
      fuzzy: hit.fuzzy,
    });
  }
  if (!snippets.length) {
    const fallback = entry.paragraphs[0]?.text || entry.doc.summary || '';
    if (fallback) snippets.push({ text: buildSnippet(fallback, matchedLabels).text, terms: matchedLabels, heading: '', index: 0, fuzzy: false });
  }

  return {
    doc: entry.doc,
    region: entry.region,
    score,
    matchedTerms: matchedLabels,
    fuzzy: fuzzyUsed,
    titleHit,
    snippets,
    matchCount: paragraphHits.size,
  };
}

export function buildIndex(documents, regionIndex = null) {
  const entries = [];
  const vocabulary = new Map();
  for (const doc of documents) {
    if (doc.enabled === false) continue;
    const regionInfo = resolveDocRegion(regionIndex, doc);
    const paragraphs = (doc.paragraphs || []).map((p) => ({
      ...p,
      normalized: normalizeText(`${p.heading || ''} ${p.text || ''}`),
    }));
    const entry = {
      doc,
      region: regionInfo,
      title: normalizeText(doc.title),
      agency: normalizeText(`${doc.agency || ''} ${doc.sourceName || ''}`),
      tags: normalizeText((doc.tags || []).join(' ')),
      paragraphs,
      fullText: normalizeText(paragraphs.map((p) => p.text).join('\n')),
    };
    entries.push(entry);
    for (const tag of [...(doc.tags || []), ...(doc.crops || [])]) {
      const key = String(tag).trim();
      if (!key) continue;
      vocabulary.set(key, (vocabulary.get(key) || 0) + 1);
    }
  }
  return {
    entries,
    vocabulary: [...vocabulary.entries()].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count })),
  };
}

function passesFilters(entry, { type = 'all', crop = 'all', days = 0, region = null }) {
  if (type !== 'all' && entry.doc.sourceType !== type) return false;
  if (crop !== 'all' && !(entry.doc.crops || []).includes(crop)) return false;
  if (days > 0) {
    const ts = parseTimestamp(entry.doc.publishedAt);
    if (!ts || Date.now() - ts > days * 86400000) return false;
  }
  if (region && !docMatchesRegion(entry.region, region)) return false;
  return true;
}

function fuzzyScoreForSuggestions(label, query) {
  const a = normalizeText(label);
  const b = normalizeText(query);
  if (!a || !b) return 0;
  let common = 0;
  const used = new Set();
  for (const ch of b) {
    if (used.has(ch)) continue;
    if (a.includes(ch)) { common += 1; used.add(ch); }
  }
  return common / Math.max(a.length, b.length);
}

export function search(index, query, options = {}) {
  const started = performance.now();
  const terms = parseQuery(query);
  const { sort = 'relevance', type = 'all', crop = 'all', days = 0, region = null } = options;
  const filtered = index.entries.filter((entry) => passesFilters(entry, { type, crop, days, region }));
  const paragraphCount = filtered.reduce((sum, entry) => sum + entry.paragraphs.length, 0);

  if (!terms.length) {
    const items = filtered.map((entry) => ({
      doc: entry.doc,
      region: entry.region,
      score: 0,
      matchedTerms: [],
      fuzzy: false,
      snippets: [{ text: entry.doc.summary || entry.paragraphs[0]?.text?.slice(0, 210) || '', terms: [], heading: '', index: 0, fuzzy: false }],
      matchCount: 0,
    }));
    items.sort((a, b) => parseTimestamp(b.doc.publishedAt) - parseTimestamp(a.doc.publishedAt));
    return { items, terms, stats: { docs: filtered.length, paragraphs: paragraphCount, hits: items.length, ms: Math.round(performance.now() - started) }, suggestions: [] };
  }

  let results = filtered
    .map((entry) => matchDocument(entry, terms))
    .filter(Boolean);

  if (results.length < 6) {
    const seen = new Set(results.map((item) => item.doc.id));
    const fuzzyResults = filtered
      .filter((entry) => !seen.has(entry.doc.id))
      .map((entry) => matchDocument(entry, terms, { fuzzy: true }))
      .filter(Boolean);
    results = results.concat(fuzzyResults);
  }

  if (sort === 'time') {
    results.sort((a, b) => parseTimestamp(b.doc.publishedAt) - parseTimestamp(a.doc.publishedAt) || b.score - a.score);
  } else {
    results.sort((a, b) => b.score - a.score || parseTimestamp(b.doc.publishedAt) - parseTimestamp(a.doc.publishedAt));
  }

  const suggestions = index.vocabulary
    .filter((item) => !terms.some((term) => normalizeText(term) === normalizeText(item.label)))
    .map((item) => ({ ...item, similarity: fuzzyScoreForSuggestions(item.label, terms.join(' ')) }))
    .filter((item) => item.similarity > 0)
    .sort((a, b) => b.similarity - a.similarity || b.count - a.count)
    .slice(0, 6);

  return {
    items: results,
    terms,
    stats: { docs: filtered.length, paragraphs: paragraphCount, hits: results.length, ms: Math.round(performance.now() - started) },
    suggestions,
  };
}

/* 在原文上标出命中词；所有文本先转义，再插入 mark，避免 XSS */
export function highlightHtml(text, terms = []) {
  const source = String(text ?? '');
  const haystack = normalizeText(source);
  const ranges = [];
  for (const term of terms) {
    const needle = normalizeText(term).trim();
    if (!needle) continue;
    let index = 0;
    while (index < haystack.length) {
      const found = haystack.indexOf(needle, index);
      if (found < 0) break;
      ranges.push([found, found + needle.length]);
      index = found + needle.length;
    }
  }
  if (!ranges.length) return escapeText(source);
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  let output = '';
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) output += escapeText(source.slice(cursor, start));
    output += `<mark>${escapeText(source.slice(start, end))}</mark>`;
    cursor = end;
  }
  if (cursor < source.length) output += escapeText(source.slice(cursor));
  return output;
}

function escapeText(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
