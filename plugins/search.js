/* 检索页插件：关键词模糊检索 → 原文段落 → 来源
 * 结果不经过任何生成式模型；没有命中时返回明确的零结果。
 */

import { loadData } from '../core/data.js';
import { buildIndex, search, highlightHtml } from '../core/search.js';
import { escapeHtml, formatDate, truncate, sanitizeUrl } from '../core/utils.js';
import { loadRegions, citiesFor, districtsFor, regionLabel, isRegionActive, selectionFromQuery } from '../core/regions.js';
import { openDocument } from '../core/reader.js';

let cleanup = null;
let rootEl = null;
let ctxRef = null;
let data = null;
let index = null;
let regionIndex = null;
let state = {
  q: '',
  sort: 'relevance',
  type: 'all',
  crop: 'all',
  days: 0,
  region: { province: '', city: '', district: '' },
  visible: 10,
  lastResult: null,
  loading: false,
};
let inputTimer = 0;

const TYPE_LABELS = { all: '全部来源', official: '官方网页', miniProgram: '微信小程序', manual: '手动添加' };
const TIME_OPTIONS = [
  { value: 0, label: '时间不限' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 365, label: '近一年' },
];

function readStateFromRoute() {
  const query = ctxRef?.route?.query || {};
  state.q = query.q || '';
  state.sort = query.sort === 'time' ? 'time' : 'relevance';
  state.type = ['official', 'miniProgram', 'manual'].includes(query.type) ? query.type : 'all';
  state.crop = query.crop || 'all';
  state.days = [7, 30, 365].includes(Number(query.days)) ? Number(query.days) : 0;
  state.region = selectionFromQuery(query);
  state.visible = 10;
}

function syncUrl() {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.sort !== 'relevance') params.set('sort', state.sort);
  if (state.type !== 'all') params.set('type', state.type);
  if (state.crop !== 'all') params.set('crop', state.crop);
  if (state.days) params.set('days', String(state.days));
  if (state.region.province) params.set('province', state.region.province);
  if (state.region.city) params.set('city', state.region.city);
  if (state.region.district) params.set('district', state.region.district);
  const hash = `#/search${params.toString() ? `?${params}` : ''}`;
  history.replaceState(null, '', hash);
}

function crops() {
  const set = new Set();
  for (const doc of data?.documents || []) for (const crop of doc.crops || []) set.add(crop);
  return [...set];
}

function typeBadge(doc) {
  if (doc.sourceType === 'miniProgram') return '<span class="badge badge-gold">微信小程序</span>';
  if (doc.sourceType === 'manual') return '<span class="badge badge-plain">手动添加</span>';
  if (doc.origin === 'live') return '<span class="badge badge-blue">官方实时</span>';
  return '<span class="badge badge-green">官方原文</span>';
}

function regionFilterHtml() {
  const provinces = regionIndex?.provinces || [];
  const cities = state.region.province ? citiesFor(regionIndex, state.region.province) : [];
  const districts = state.region.city ? districtsFor(regionIndex, state.region.province, state.region.city) : [];
  return `
    <div class="region-filter" role="group" aria-label="按地区筛选">
      <span class="region-filter-title">地区</span>
      <label class="select-wrap">
        <span class="sr-only">省</span>
        <select id="filter-province">
          <option value="">全部省份</option>
          ${provinces.map((province) => `<option value="${province.code}" ${state.region.province === province.code ? 'selected' : ''}>${escapeHtml(province.name)}</option>`).join('')}
        </select>
      </label>
      <label class="select-wrap">
        <span class="sr-only">市</span>
        <select id="filter-city" ${state.region.province ? '' : 'disabled'}>
          <option value="">${state.region.province ? '全部城市' : '先选省份'}</option>
          ${cities.map((city) => `<option value="${city.code}" ${state.region.city === city.code ? 'selected' : ''}>${escapeHtml(city.name)}</option>`).join('')}
        </select>
      </label>
      <label class="select-wrap">
        <span class="sr-only">区县</span>
        <select id="filter-district" ${state.region.city ? '' : 'disabled'}>
          <option value="">${state.region.city ? '全部区县' : '先选城市'}</option>
          ${districts.map((district) => `<option value="${district.code}" ${state.region.district === district.code ? 'selected' : ''}>${escapeHtml(district.name)}</option>`).join('')}
        </select>
      </label>
      <button type="button" class="region-clear" data-action="clear-region" ${isRegionActive(state.region) ? '' : 'disabled'}>全国</button>
    </div>
  `;
}

function updateRegionSelects() {
  if (!rootEl) return;
  const citySelect = rootEl.querySelector('#filter-city');
  const districtSelect = rootEl.querySelector('#filter-district');
  if (!citySelect || !districtSelect) return;
  const cities = state.region.province ? citiesFor(regionIndex, state.region.province) : [];
  citySelect.disabled = !state.region.province;
  citySelect.innerHTML = `<option value="">${state.region.province ? '全部城市' : '先选省份'}</option>` +
    cities.map((city) => `<option value="${city.code}" ${state.region.city === city.code ? 'selected' : ''}>${escapeHtml(city.name)}</option>`).join('');
  const districts = state.region.city ? districtsFor(regionIndex, state.region.province, state.region.city) : [];
  districtSelect.disabled = !state.region.city;
  districtSelect.innerHTML = `<option value="">${state.region.city ? '全部区县' : '先选城市'}</option>` +
    districts.map((district) => `<option value="${district.code}" ${state.region.district === district.code ? 'selected' : ''}>${escapeHtml(district.name)}</option>`).join('');
  const clear = rootEl.querySelector('[data-action="clear-region"]');
  if (clear) clear.disabled = !isRegionActive(state.region);
}

function renderShell() {
  const cropList = crops();
  return `
    <section class="search-head">
      <div class="search-title-row">
        <div>
          <p class="page-kicker">DETERMINISTIC SEARCH</p>
          <h1>原文检索</h1>
          <p class="page-lead">输入关键词，系统只在权威原文库中查找。结果按条列出，点开即可看到原文段落与来源；没有匹配就明确返回零结果。</p>
        </div>
        <div class="search-rule" aria-label="检索原则">
          <span>不改写</span><span>不扩写</span><span>不编造</span>
        </div>
      </div>

      <form class="search-bar main-search" data-form="search" role="search">
        <label class="sr-only" for="search-input">输入关键词</label>
        <input id="search-input" name="q" type="search" value="${escapeHtml(state.q)}" autocomplete="off" enterkeyhint="search" placeholder="例如：小麦 冻害 冬灌；多个关键词用空格分开">
        <button type="button" class="btn btn-ghost clear-btn" data-action="clear" aria-label="清空关键词">清空</button>
        <button class="btn btn-primary" type="submit">检索原文</button>
      </form>

      <div class="search-quick">
        <span>常用：</span>
        ${['小麦 冻害', '油菜 越冬', '蔬菜 寒潮', '果树 修剪', '畜禽 保温', '冬灌'].map((q) => `<button type="button" class="quick-link" data-quick="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}
      </div>

      <div class="filter-bar" aria-label="检索筛选">
        <label class="select-wrap">
          <span>来源</span>
          <select id="filter-type">
            ${Object.entries(TYPE_LABELS).map(([value, label]) => `<option value="${value}" ${state.type === value ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>
        <label class="select-wrap">
          <span>作物</span>
          <select id="filter-crop">
            <option value="all" ${state.crop === 'all' ? 'selected' : ''}>全部作物</option>
            ${cropList.map((crop) => `<option value="${escapeHtml(crop)}" ${state.crop === crop ? 'selected' : ''}>${escapeHtml(crop)}</option>`).join('')}
          </select>
        </label>
        <label class="select-wrap">
          <span>时间</span>
          <select id="filter-days">
            ${TIME_OPTIONS.map((item) => `<option value="${item.value}" ${state.days === item.value ? 'selected' : ''}>${item.label}</option>`).join('')}
          </select>
        </label>
        <div class="sort-group" role="group" aria-label="排序方式">
          <button type="button" class="chip" data-sort="relevance" aria-pressed="${state.sort === 'relevance'}">按相关度</button>
          <button type="button" class="chip" data-sort="time" aria-pressed="${state.sort === 'time'}">按时间</button>
        </div>
      </div>
      ${regionFilterHtml()}
    </section>
    <section id="results" class="search-results" aria-live="polite" aria-busy="false"></section>
  `;
}

function runSearch({ updateUrl = true, focusResults = false } = {}) {
  if (!index) return;
  state.loading = true;
  const result = search(index, state.q, {
    sort: state.sort,
    type: state.type,
    crop: state.crop,
    days: state.days,
    region: state.region,
  });
  state.lastResult = result;
  state.visible = 10;
  state.loading = false;
  if (updateUrl) syncUrl();
  renderResults();
  document.title = state.q ? `${state.q} · 原文检索 · 田问` : '原文检索 · 田问';
  if (focusResults) {
    const results = rootEl?.querySelector('#results');
    if (results) {
      results.setAttribute('tabindex', '-1');
      results.focus({ preventScroll: false });
    }
  }
}

function renderResults() {
  const box = rootEl?.querySelector('#results');
  if (!box) return;
  const result = state.lastResult;
  if (!result) return;
  const { items, stats, terms } = result;

  if (!state.q) {
    renderBrowse(box, items, stats);
    return;
  }

  if (!items.length) {
    renderEmpty(box, result);
    return;
  }

  const visible = items.slice(0, state.visible);
  const activeRegion = isRegionActive(state.region);
  const regionText = activeRegion ? regionLabel(regionIndex, state.region) : '全国';
  box.innerHTML = `
    <div class="result-summary">
      <div>
        <strong>找到 ${items.length} 条原文</strong>
        <span>检索范围：${stats.docs} 篇可检索原文 / ${stats.paragraphs} 个段落 · 地区：${escapeHtml(regionText)} · 用时 ${stats.ms} ms</span>
      </div>
      <span class="badge badge-green">只返回原文，未做改写</span>
    </div>
    ${activeRegion ? `<div class="region-note"><strong>地区筛选：${escapeHtml(regionText)}</strong><span>同时保留“全国适用”的原文；省级/市级原文在更细一级筛选时仍会保留，区县级原文按精确区县匹配。</span></div>` : ''}
    <div class="result-list">
      ${visible.map((item) => renderResultCard(item, terms)).join('')}
    </div>
    ${items.length > state.visible ? `<div class="center-more"><button type="button" class="btn btn-primary" data-action="more">再看 ${Math.min(10, items.length - state.visible)} 条</button></div>` : ''}
    <div class="search-footnote">
      <p>相关度由“标题命中、段落命中、标签命中、发布时间”等确定性规则计算；排序只改变顺序，不改变原文。</p>
      <p>找不到所需内容？可以到 <a href="#/sources">来源库</a> 手动加入官方网页，或粘贴微信小程序公开原文。</p>
    </div>
  `;
}

function renderBrowse(box, items, stats) {
  const recent = items.slice(0, Math.min(10, items.length));
  box.innerHTML = `
    <div class="browse-panel">
      <div class="browse-head">
        <div>
          <h2>最近入库原文</h2>
          <p>还没有输入关键词。可以先浏览最近发布/入库的原文，或直接在上方检索。${isRegionActive(state.region) ? ` 当前地区：${escapeHtml(regionLabel(regionIndex, state.region))}。` : ''}</p>
        </div>
        <span class="badge badge-plain">${stats.docs} 篇可检索</span>
      </div>
      <div class="recent-list">
        ${recent.map((item) => `
          <article class="recent-item">
            <div class="recent-meta">${typeBadge(item.doc)}<span>${escapeHtml(formatDate(item.doc.publishedAt))}</span></div>
            <h3><button type="button" class="recent-title-btn" data-action="read" data-id="${escapeHtml(item.doc.id)}">${escapeHtml(item.doc.title)}</button></h3>
            <p>${escapeHtml(truncate(item.doc.summary || item.doc.paragraphs?.[0]?.text || '', 130))}</p>
            <p class="recent-agency">${escapeHtml(item.doc.agency || item.doc.sourceName)}</p>
          </article>
        `).join('')}
      </div>
      <div class="browse-topics">
        <h3>从这些主题开始</h3>
        <div class="chips">
          ${['小麦', '油菜', '蔬菜', '果树', '畜禽', '冻害', '寒潮', '冬灌', '病虫害'].map((topic) => `<button type="button" class="chip" data-quick="${topic}">${topic}</button>`).join('')}
        </div>
      </div>
    </div>
  `;
}

function renderEmpty(box, result) {
  const { stats, suggestions, terms } = result;
  const fallback = (index?.vocabulary || []).slice(0, 8).map((item) => item.label);
  const chips = (suggestions.length ? suggestions.map((item) => item.label) : fallback).slice(0, 8);
  box.innerHTML = `
    <div class="no-result card">
      <div class="no-result-mark" aria-hidden="true">0</div>
      <h2>未找到匹配的权威原文</h2>
      <p class="no-result-lead">系统检索了 <strong>${stats.docs}</strong> 篇可检索原文、<strong>${stats.paragraphs}</strong> 个段落，没有发现包含“<strong>${escapeHtml(terms.join('、'))}</strong>”的原文段落。</p>
      <div class="notice notice-red">
        <p><strong>本站不会生成推测性答案。</strong></p>
        <p>没有原文依据时，宁可返回零结果，也不补写“看起来合理”的农事建议。</p>
      </div>
      ${chips.length ? `
        <div class="no-result-suggest">
          <h3>可以试试这些关键词</h3>
          <div class="chips">${chips.map((label) => `<button type="button" class="chip" data-quick="${escapeHtml(label)}">${escapeHtml(label)}</button>`).join('')}</div>
        </div>` : ''}
      <div class="no-result-actions">
        <button type="button" class="btn btn-primary" data-action="clear">换个关键词</button>
        ${isRegionActive(state.region) ? '<button type="button" class="btn btn-ghost" data-action="clear-region">清除地区筛选</button>' : ''}
        <a class="btn btn-ghost" href="#/sources">去来源库添加来源</a>
      </div>
      <p class="no-result-tip">提示：多个关键词请用空格分开，例如“小麦 冻害”；关键词越具体，命中越准确。</p>
    </div>
  `;
}

function renderResultCard(item, terms) {
  const doc = item.doc;
  const url = sanitizeUrl(doc.url);
  return `
    <article class="result-card">
      <div class="result-top">
        <div class="result-badges">
          ${typeBadge(doc)}
          ${(doc.crops || []).slice(0, 2).map((crop) => `<span class="badge badge-plain">${escapeHtml(crop)}</span>`).join('')}
          ${item.region ? `<span class="badge badge-blue">${escapeHtml(item.region.national ? '全国' : (item.region.districtName || item.region.cityName || item.region.provinceName || '地区未标注'))}</span>` : ''}
          ${item.fuzzy ? '<span class="badge badge-orange">含近似匹配</span>' : ''}
        </div>
        <time>${escapeHtml(formatDate(doc.publishedAt))}</time>
      </div>
      <h2 class="result-title">${highlightHtml(doc.title, terms)}</h2>
      <p class="result-agency">${escapeHtml(doc.sourceName || '')}${doc.agency && doc.agency !== doc.sourceName ? ` · ${escapeHtml(doc.agency)}` : ''}</p>
      <div class="result-snippets">
        ${(item.snippets || []).map((snippet) => `
          <div class="snippet">
            ${snippet.heading ? `<span class="snippet-heading">${escapeHtml(snippet.heading)}</span>` : ''}
            <p>${highlightHtml(snippet.text, snippet.terms || terms)}</p>
          </div>
        `).join('')}
      </div>
      <div class="result-bottom">
        <span class="match-note">${item.matchCount ? `命中 ${item.matchCount} 个原文段落` : (item.titleHit ? '标题命中' : '来源信息命中')} · 命中词：${item.matchedTerms.map((term) => escapeHtml(term)).join('、') || '—'}</span>
        <div class="result-actions">
          <button type="button" class="btn btn-sm btn-primary" data-action="read" data-id="${escapeHtml(doc.id)}">查看原文与来源</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="speak" data-id="${escapeHtml(doc.id)}">朗读</button>
          ${url ? `<a class="text-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">来源 ↗</a>` : ''}
        </div>
      </div>
    </article>
  `;
}

function docSpeech(doc) {
  return `${doc.title}。${doc.agency || doc.sourceName || ''}。${(doc.paragraphs || []).slice(0, 3).map((p) => p.text).join('。')}`;
}

function findDoc(id) { return (data?.documents || []).find((doc) => doc.id === id); }

function onSubmit(event) {
  const form = event.target.closest('[data-form="search"]');
  if (!form) return;
  event.preventDefault();
  state.q = new FormData(form).get('q')?.toString().trim() || '';
  runSearch({ focusResults: true });
}

function onInput(event) {
  if (event.target.id !== 'search-input') return;
  window.clearTimeout(inputTimer);
  const value = event.target.value;
  if (!value.trim()) {
    state.q = '';
    runSearch();
    return;
  }
  if (value.trim().length < 2) return;
  inputTimer = window.setTimeout(() => {
    state.q = value.trim();
    runSearch();
  }, 320);
}

function onFilterChange(event) {
  if (event.target.id === 'filter-type') state.type = event.target.value;
  else if (event.target.id === 'filter-crop') state.crop = event.target.value;
  else if (event.target.id === 'filter-days') state.days = Number(event.target.value);
  else if (event.target.id === 'filter-province') {
    state.region.province = event.target.value;
    state.region.city = '';
    state.region.district = '';
    updateRegionSelects();
  } else if (event.target.id === 'filter-city') {
    state.region.city = event.target.value;
    state.region.district = '';
    updateRegionSelects();
  } else if (event.target.id === 'filter-district') {
    state.region.district = event.target.value;
  } else return;
  runSearch();
}

function onClick(event) {
  const quick = event.target.closest('[data-quick]');
  if (quick) {
    state.q = quick.dataset.quick;
    const input = rootEl?.querySelector('#search-input');
    if (input) input.value = state.q;
    runSearch({ focusResults: true });
    return;
  }
  const sort = event.target.closest('[data-sort]');
  if (sort) {
    state.sort = sort.dataset.sort;
    for (const btn of rootEl.querySelectorAll('[data-sort]')) btn.setAttribute('aria-pressed', String(btn.dataset.sort === state.sort));
    runSearch();
    return;
  }
  const clear = event.target.closest('[data-action="clear"]');
  if (clear) {
    state.q = '';
    const input = rootEl?.querySelector('#search-input');
    if (input) { input.value = ''; input.focus(); }
    runSearch();
    return;
  }
  const clearRegion = event.target.closest('[data-action="clear-region"]');
  if (clearRegion) {
    state.region = { province: '', city: '', district: '' };
    const province = rootEl?.querySelector('#filter-province');
    if (province) province.value = '';
    updateRegionSelects();
    runSearch();
    return;
  }
  const more = event.target.closest('[data-action="more"]');
  if (more) {
    state.visible += 10;
    renderResults();
    return;
  }
  const read = event.target.closest('[data-action="read"]');
  if (read) {
    const doc = findDoc(read.dataset.id);
    if (doc) openDocument(ctxRef, doc, state.lastResult?.terms || []);
    return;
  }
  const speak = event.target.closest('[data-action="speak"]');
  if (speak) {
    const doc = findDoc(speak.dataset.id);
    if (doc) ctxRef.speak(docSpeech(doc));
  }
}

export async function mount(root, ctx) {
  rootEl = root;
  ctxRef = ctx;
  cleanup?.();
  readStateFromRoute();
  root.innerHTML = `
    <div class="search-skeleton">
      <div class="skeleton" style="height:190px"></div>
      <div class="skeleton" style="height:80px;margin-top:16px"></div>
      <div class="skeleton" style="height:240px;margin-top:16px"></div>
    </div>`;
  try {
    data = await loadData();
    try {
      regionIndex = await loadRegions();
    } catch (error) {
      console.warn('行政区划数据加载失败，地区筛选暂不可用', error);
      regionIndex = null;
      state.region = { province: '', city: '', district: '' };
    }
    if (regionIndex) {
      const province = regionIndex.provinceByCode.get(state.region.province);
      if (!province) {
        state.region = { province: '', city: '', district: '' };
      } else if (state.region.city) {
        const city = regionIndex.cityByCode.get(state.region.city);
        if (!city || city.provinceCode !== province.code) state.region.city = '';
        if (state.region.district) {
          const district = regionIndex.districtByCode.get(state.region.district);
          if (!district || district.cityCode !== state.region.city) state.region.district = '';
        }
      } else {
        state.region.district = '';
      }
    }
    index = buildIndex(data.documents.filter((doc) => doc.paragraphs?.length), regionIndex);
    root.innerHTML = renderShell();
    const controller = new AbortController();
    root.addEventListener('click', onClick, { signal: controller.signal });
    root.addEventListener('submit', onSubmit, { signal: controller.signal });
    root.addEventListener('input', onInput, { signal: controller.signal });
    root.addEventListener('change', onFilterChange, { signal: controller.signal });
    cleanup = () => controller.abort();
    runSearch({ updateUrl: false });
    if (state.q) {
      const input = root.querySelector('#search-input');
      if (input) input.setSelectionRange(input.value.length, input.value.length);
    }
  } catch (error) {
    console.error(error);
    root.innerHTML = `<div class="section"><div class="notice notice-red"><p><strong>检索库加载失败</strong></p><p>${escapeHtml(error.message || String(error))}</p></div></div>`;
  }
}

export function unmount() {
  cleanup?.();
  cleanup = null;
  window.clearTimeout(inputTimer);
  rootEl = null;
  data = null;
  index = null;
  regionIndex = null;
  state.lastResult = null;
}
