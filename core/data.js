/* 数据装配层：把内置原文、实时抓取、用户来源库合并成一份只读语料。
 * 所有检索都只读取这里的原文，不调用任何生成式模型。 */

import { parseTimestamp, safeJsonParse, splitParagraphs } from './utils.js';

const DATA_BASE = new URL('../data/', import.meta.url);
const LIBRARY_KEY = 'tianwen.library.v1';
const CACHE_MS = 15 * 1000;
const STATIC_MODE = !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(location.hostname);

const state = {
  corpus: null,
  live: null,
  builtin: null,
  miniprograms: null,
  library: null,
  loadedAt: 0,
  apiAvailable: STATIC_MODE ? false : null,
  storageMode: STATIC_MODE ? 'local' : 'unknown',
  loading: null,
  refreshing: null,
};

async function fetchJson(url, { timeout = 30000, noCache = false, ...options } = {}) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeout);
  try {
    const target = noCache ? `${url}${url.includes('?') ? '&' : '?'}_=${Date.now()}` : url;
    const response = await fetch(target, {
      ...options,
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json', ...(options.headers || {}) },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    window.clearTimeout(timer);
  }
}

async function apiJson(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    cache: 'no-store',
    headers: { Accept: 'application/json', ...(options.headers || {}) },
  });
  const text = await response.text();
  const data = safeJsonParse(text);
  if (!data) throw new Error('本地服务返回了非 JSON 内容');
  if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function normalizeDoc(doc, origin) {
  if (!doc || !doc.title) return null;
  const paragraphs = Array.isArray(doc.paragraphs)
    ? doc.paragraphs
      .map((p, index) => {
        if (typeof p === 'string') return { id: `${doc.id || origin}-p${index}`, heading: '', text: p.trim() };
        return { id: p.id || `${doc.id || origin}-p${index}`, heading: p.heading || '', text: String(p.text || '').trim() };
      })
      .filter((p) => p.text.length > 1)
    : splitParagraphs(doc.fullText || doc.text || '').map((text, index) => ({ id: `${doc.id || origin}-p${index}`, heading: '', text }));

  return {
    ...doc,
    id: doc.id || `${origin}-${doc.url || doc.title}`,
    sourceType: doc.sourceType || 'official',
    sourceName: doc.sourceName || doc.agency || '来源未标注',
    agency: doc.agency || doc.sourceName || '',
    paragraphs,
    tags: Array.isArray(doc.tags) ? doc.tags.filter(Boolean) : [],
    crops: Array.isArray(doc.crops) ? doc.crops.filter(Boolean) : [],
    publishedAt: doc.publishedAt || '',
    fetchedAt: doc.fetchedAt || '',
    origin,
  };
}

function canonicalUrl(value) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`.replace(/\/$/, '').toLowerCase();
  } catch {
    return '';
  }
}

function docWeight(doc) {
  return (doc.paragraphs || []).reduce((sum, p) => sum + (p.text?.length || 0), 0);
}

function mergeDocuments(groups) {
  const byKey = new Map();
  for (const { docs, origin } of groups) {
    for (const raw of docs || []) {
      const doc = normalizeDoc(raw, origin);
      if (!doc) continue;
      const key = canonicalUrl(doc.url) || doc.id;
      const existing = byKey.get(key);
      if (!existing || docWeight(doc) > docWeight(existing)) {
        byKey.set(key, existing ? { ...existing, ...doc, paragraphs: doc.paragraphs.length ? doc.paragraphs : existing.paragraphs } : doc);
      }
    }
  }
  return [...byKey.values()].sort((a, b) => parseTimestamp(b.publishedAt) - parseTimestamp(a.publishedAt));
}

function emptyLibrary() {
  return { sources: [], documents: [], updatedAt: null };
}

function readLocalLibrary() {
  try {
    const parsed = safeJsonParse(localStorage.getItem(LIBRARY_KEY), null);
    if (!parsed || !Array.isArray(parsed.sources) || !Array.isArray(parsed.documents)) return emptyLibrary();
    return parsed;
  } catch {
    return emptyLibrary();
  }
}

function writeLocalLibrary(library) {
  try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(library)); } catch { /* 忽略容量限制 */ }
}

async function loadLibrary() {
  if (STATIC_MODE) {
    state.apiAvailable = false;
    state.storageMode = 'local';
    return readLocalLibrary();
  }
  try {
    const data = await apiJson('/api/library', { method: 'GET' });
    state.apiAvailable = true;
    state.storageMode = 'server';
    const lib = data.data || {};
    return {
      sources: Array.isArray(lib.sources) ? lib.sources : [],
      documents: Array.isArray(lib.documents) ? lib.documents : [],
      updatedAt: lib.updatedAt || null,
    };
  } catch (error) {
    console.warn('来源库 API 不可用，改用浏览器本地存储', error);
    state.storageMode = 'local';
    return readLocalLibrary();
  }
}

export async function loadData({ force = false } = {}) {
  const fresh = Date.now() - state.loadedAt < CACHE_MS;
  if (state.corpus && fresh && !force) return getData();
  if (state.loading) return state.loading;

  state.loading = (async () => {
    const [corpusResult, liveResult, builtinResult, miniResult] = await Promise.allSettled([
      fetchJson(new URL('corpus.json', DATA_BASE).href),
      fetchJson(new URL('live.json', DATA_BASE).href, { noCache: true }),
      fetchJson(new URL('sources.json', DATA_BASE).href),
      fetchJson(new URL('miniprograms.json', DATA_BASE).href),
    ]);

    if (corpusResult.status === 'rejected') {
      throw new Error(`权威原文库加载失败：${corpusResult.reason?.message || corpusResult.reason}`);
    }
    state.corpus = corpusResult.value;
    state.live = liveResult.status === 'fulfilled' ? liveResult.value : { updatedAt: null, alerts: [], documents: [], status: [] };
    state.builtin = builtinResult.status === 'fulfilled' ? builtinResult.value : { sources: [] };
    state.miniprograms = miniResult.status === 'fulfilled' ? miniResult.value : { miniprograms: [] };
    state.library = await loadLibrary();
    state.loadedAt = Date.now();
    return getData();
  })().finally(() => { state.loading = null; });

  return state.loading;
}

export function getData() {
  if (!state.corpus) return null;
  const documents = mergeDocuments([
    { docs: state.corpus.documents, origin: 'seed' },
    { docs: state.live?.documents, origin: 'live' },
    { docs: state.library?.documents, origin: 'custom' },
  ]);
  const builtinSources = Array.isArray(state.builtin?.sources) ? state.builtin.sources : [];
  const customSources = Array.isArray(state.library?.sources) ? state.library.sources : [];
  const sourceMap = new Map();
  for (const source of [...builtinSources, ...customSources]) {
    sourceMap.set(source.id, { ...source, builtin: builtinSources.some((s) => s.id === source.id) });
  }
  const alerts = Array.isArray(state.live?.alerts) ? [...state.live.alerts] : [];
  alerts.sort((a, b) => parseTimestamp(b.issuedAt) - parseTimestamp(a.issuedAt));

  return {
    documents,
    alerts,
    sources: [...sourceMap.values()],
    builtinSources,
    customSources,
    miniprograms: Array.isArray(state.miniprograms?.miniprograms) ? state.miniprograms.miniprograms : [],
    liveUpdatedAt: state.live?.updatedAt || null,
    liveStatus: Array.isArray(state.live?.status) ? state.live.status : [],
    corpusUpdatedAt: state.corpus?.updatedAt || null,
    corpusVersion: state.corpus?.version || '',
    apiAvailable: state.apiAvailable === true,
    storageMode: state.storageMode,
    stats: {
      documents: documents.length,
      paragraphs: documents.reduce((sum, doc) => sum + doc.paragraphs.length, 0),
      sources: sourceMap.size,
      alerts: alerts.length,
      officialDocs: documents.filter((doc) => doc.sourceType === 'official').length,
    },
  };
}

export async function refreshLive() {
  if (STATIC_MODE) {
    throw new Error('GitHub Pages 静态版没有本地更新服务');
  }
  if (state.refreshing) return state.refreshing;
  state.refreshing = (async () => {
    const data = await apiJson('/api/refresh', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    state.apiAvailable = true;
    if (data.live) {
      state.live = data.live;
      state.loadedAt = Date.now();
    }
    return { live: state.live, status: data.status || [], updatedAt: data.updatedAt };
  })().finally(() => { state.refreshing = null; });
  return state.refreshing;
}

export async function reloadLive() {
  try {
    state.live = await fetchJson(new URL('live.json', DATA_BASE).href, { noCache: true });
    state.loadedAt = Date.now();
    return state.live;
  } catch (error) {
    console.warn('实时数据重新读取失败', error);
    return state.live;
  }
}

export async function saveLibrary(library) {
  const payload = {
    sources: Array.isArray(library.sources) ? library.sources : [],
    documents: Array.isArray(library.documents) ? library.documents : [],
    updatedAt: new Date().toISOString(),
  };
  if (state.apiAvailable === false) {
    writeLocalLibrary(payload);
    state.library = payload;
    state.storageMode = 'local';
    state.loadedAt = Date.now();
    return { mode: 'local', library: state.library };
  }
  try {
    const data = await apiJson('/api/library', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    state.apiAvailable = true;
    state.storageMode = 'server';
    state.library = data.data || payload;
    state.loadedAt = Date.now();
    return { mode: 'server', library: state.library };
  } catch (error) {
    console.warn('来源库写入服务失败，保存到浏览器本地', error);
    writeLocalLibrary(payload);
    state.library = payload;
    state.storageMode = 'local';
    state.loadedAt = Date.now();
    return { mode: 'local', library: payload };
  }
}

export function getLibrary() {
  return {
    sources: [...(state.library?.sources || [])],
    documents: [...(state.library?.documents || [])],
    updatedAt: state.library?.updatedAt || null,
  };
}

export async function fetchWebPage(url) {
  return apiJson('/api/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
}

export function invalidate() {
  state.loadedAt = 0;
}
