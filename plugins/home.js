/* 首页插件：当前农时权威指导 + 气象预警
 * 只展示来源库中的原文卡片；所有摘要均来自原文首段或官方摘要。
 */

import { loadData, refreshLive, getData } from '../core/data.js';
import { escapeHtml, formatDate, formatDateTime, relativeTime, parseTimestamp, truncate, sanitizeUrl } from '../core/utils.js';
import { loadRegions, citiesFor, districtsFor, regionLabel, isRegionActive, alertMatchesRegion, docMatchesRegion, resolveDocRegion, parseRegionLabel } from '../core/regions.js';
import { openDocument, openAlert } from '../core/reader.js';

let cleanup = null;
let rootEl = null;
let mounted = false;
let data = null;
let regionIndex = null;
let region = { province: '', city: '', district: '' };
let refreshing = false;
let lastError = '';
let activeCrop = '全部';
let activeAlert = '全部';
let showAllGuides = false;
let showAllAlerts = false;
let timer = 0;

const ALERT_GROUPS = [
  { id: '全部', test: () => true },
  { id: '寒潮霜冻', test: (type) => /寒潮|霜冻|低温|冰冻|道路结冰/.test(type) },
  { id: '大风降雪', test: (type) => /大风|暴雪|降雪|雪灾|台风/.test(type) },
  { id: '干旱高温', test: (type) => /干旱|高温|干热风/.test(type) },
  { id: '其他', test: (type) => true },
];

function alertLevelClass(level) {
  return { 红色: 'red', 橙色: 'orange', 黄色: 'yellow', 蓝色: 'blue' }[level] || 'blue';
}

function formatUpdate(value) {
  if (!value) return '尚未更新';
  return `${formatDateTime(value)}（${relativeTime(value)}）`;
}

function officialDocs() {
  return (data?.documents || [])
    .filter((doc) => doc.origin !== 'custom' && doc.sourceType === 'official' && doc.homepage !== false)
    .sort((a, b) => parseTimestamp(b.publishedAt) - parseTimestamp(a.publishedAt));
}

function crops() {
  const values = new Set();
  for (const doc of officialDocs()) for (const crop of doc.crops || []) values.add(crop);
  return ['全部', ...values];
}

function enrichRegions() {
  if (!regionIndex || !data) return;
  for (const doc of data.documents || []) {
    doc._regionInfo = resolveDocRegion(regionIndex, doc);
  }
  for (const alert of data.alerts || []) {
    alert._regionInfo = parseRegionLabel(regionIndex, alert.region || '');
  }
}

function regionalDocs() {
  const docs = officialDocs();
  if (!isRegionActive(region)) return docs;
  return docs.filter((doc) => docMatchesRegion(doc._regionInfo, region));
}

function regionFilterHtml() {
  if (!regionIndex) return '';
  const provinces = regionIndex.provinces || [];
  const cities = region.province ? citiesFor(regionIndex, region.province) : [];
  const districts = region.city ? districtsFor(regionIndex, region.province, region.city) : [];
  return `
    <div class="home-region-bar" role="group" aria-label="按地区筛选">
      <span class="home-region-title">按地区</span>
      <label class="sr-only" for="home-province">省</label>
      <select id="home-province">
        <option value="">全国</option>
        ${provinces.map((province) => `<option value="${province.code}" ${region.province === province.code ? 'selected' : ''}>${escapeHtml(province.name)}</option>`).join('')}
      </select>
      <label class="sr-only" for="home-city">市</label>
      <select id="home-city" ${region.province ? '' : 'disabled'}>
        <option value="">${region.province ? '全部城市' : '先选省份'}</option>
        ${cities.map((city) => `<option value="${city.code}" ${region.city === city.code ? 'selected' : ''}>${escapeHtml(city.name)}</option>`).join('')}
      </select>
      <label class="sr-only" for="home-district">区县</label>
      <select id="home-district" ${region.city ? '' : 'disabled'}>
        <option value="">${region.city ? '全部区县' : '先选城市'}</option>
        ${districts.map((district) => `<option value="${district.code}" ${region.district === district.code ? 'selected' : ''}>${escapeHtml(district.name)}</option>`).join('')}
      </select>
      <button type="button" class="home-region-clear" data-action="clear-home-region" ${isRegionActive(region) ? '' : 'disabled'}>全国</button>
    </div>
  `;
}

function updateHomeRegionSelects() {
  if (!rootEl) return;
  const citySelect = rootEl.querySelector('#home-city');
  const districtSelect = rootEl.querySelector('#home-district');
  if (!citySelect || !districtSelect) return;
  const cities = region.province ? citiesFor(regionIndex, region.province) : [];
  citySelect.disabled = !region.province;
  citySelect.innerHTML = `<option value="">${region.province ? '全部城市' : '先选省份'}</option>` +
    cities.map((city) => `<option value="${city.code}" ${region.city === city.code ? 'selected' : ''}>${escapeHtml(city.name)}</option>`).join('');
  const districts = region.city ? districtsFor(regionIndex, region.province, region.city) : [];
  districtSelect.disabled = !region.city;
  districtSelect.innerHTML = `<option value="">${region.city ? '全部区县' : '先选城市'}</option>` +
    districts.map((district) => `<option value="${district.code}" ${region.district === district.code ? 'selected' : ''}>${escapeHtml(district.name)}</option>`).join('');
  const clear = rootEl.querySelector('[data-action="clear-home-region"]');
  if (clear) clear.disabled = !isRegionActive(region);
}

function alertMatches(alert) {
  const group = ALERT_GROUPS.find((item) => item.id === activeAlert) || ALERT_GROUPS[0];
  if (activeAlert === '其他') {
    return !ALERT_GROUPS.slice(1, -1).some((item) => item.test(alert.type || ''));
  }
  return group.test(alert.type || '');
}

function renderStatus() {
  const stats = data?.stats || {};
  const statuses = data?.liveStatus || [];
  const failed = statuses.filter((item) => !item.ok);
  const staticMode = data?.apiAvailable === false;
  return `
    <div class="home-status" role="status">
      <div class="status-main">
        <span class="live-dot ${refreshing ? 'is-loading' : ''}" aria-hidden="true"></span>
        <div>
          <strong>${refreshing ? '正在连接官方源…' : (staticMode ? '公开只读快照' : '权威原文库已就绪')}</strong>
          <span>最近更新：${escapeHtml(formatUpdate(data?.liveUpdatedAt))}</span>
        </div>
      </div>
      <div class="status-stats">
        <span><b>${stats.documents || 0}</b> 篇原文</span>
        <span><b>${stats.paragraphs || 0}</b> 个段落</span>
        <span><b>${stats.sources || 0}</b> 个来源</span>
        <span><b>${stats.alerts || 0}</b> 条预警</span>
      </div>
      ${staticMode
        ? '<span class="badge badge-blue">GitHub Pages · 自动更新</span>'
        : `<button type="button" class="btn btn-sm btn-primary" data-action="refresh" ${refreshing ? 'disabled' : ''}>${refreshing ? '抓取中…' : '立即更新'}</button>`}
    </div>
    ${statuses.length ? `<div class="status-source-line">${statuses.map((item) => `<span class="${item.ok ? 'status-ok' : 'status-fail'}">${item.ok ? '✓' : '×'} ${escapeHtml(item.name)}${item.ok ? ` ${item.count} 条` : ' 本次未更新'}</span>`).join('')}</div>` : ''}
    ${failed.length && !refreshing ? `<div class="notice notice-red home-error"><p><strong>部分官方源本次未更新：</strong>${failed.map((item) => escapeHtml(item.error || item.name)).join('；')}</p><p>页面保留上次成功抓取的内容，不会用推测内容补位。</p></div>` : ''}
    ${lastError ? `<div class="notice notice-red home-error"><p><strong>本次更新未完成：</strong>${escapeHtml(lastError)}</p><p>页面继续展示上一次成功抓取的缓存，不会用推测内容补位。</p></div>` : ''}
    ${staticMode ? '<div class="notice home-error"><p>这是 GitHub Pages 公开只读版：数据由 GitHub Actions 每 20 分钟尝试更新；网页抓取与“立即更新”需要本地启动服务。</p></div>' : ''}
  `;
}

function renderHero() {
  return `
    <section class="home-hero">
      <div class="hero-copy">
        <p class="hero-kicker">权威农技原文 · 确定性检索</p>
        <h1>每一句，<br><em>都有出处。</em></h1>
        <p class="hero-lead">把农业农村部、全国农技推广网、中央气象台等权威意见拆成可检索的原文库。只命中原文，不生成答案；没有匹配，就如实说没有。</p>
        <form class="search-bar home-search" data-form="home-search" role="search">
          <label class="sr-only" for="home-search-input">输入关键词查原文</label>
          <input id="home-search-input" name="q" type="search" autocomplete="off" placeholder="试试：小麦 冻害、油菜 越冬、蔬菜 寒潮">
          <button class="btn btn-primary" type="submit">查原文 <span aria-hidden="true">→</span></button>
        </form>
        <div class="hero-quick">
          <span>直接查：</span>
          ${['小麦 冻害', '油菜 越冬', '蔬菜 寒潮', '果树 修剪', '畜禽 保温'].map((q) => `<button type="button" class="quick-link" data-quick="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}
        </div>
      </div>
      <div class="hero-principle" aria-label="本站原则">
        <div class="principle-seal">不<br>生<br>成</div>
        <div>
          <strong>确定性检索</strong>
          <p>关键词 → 原文段落 → 来源链接</p>
          <p>无匹配 → 明确告知，不补写</p>
          <p>每一条都可回到原发布页核对</p>
        </div>
      </div>
    </section>
  `;
}

function renderAlerts() {
  const alerts = (data?.alerts || [])
    .filter(alertMatches)
    .filter((alert) => !isRegionActive(region) || alertMatchesRegion(alert._regionInfo, region));
  const shown = showAllAlerts ? alerts : alerts.slice(0, 6);
  const activeRegion = isRegionActive(region);
  return `
    <section class="section home-alerts" id="alerts">
      <div class="section-head">
        <div>
          <h2 class="section-title">农时气候预警</h2>
          <p class="section-sub">中央气象台气象灾害预警，按发布时间倒序；原文照录，不转述。${activeRegion ? ` 当前地区：${escapeHtml(regionLabel(regionIndex, region))}。` : ''}</p>
        </div>
        <div class="section-head-right">
          <span class="badge badge-red">${alerts.length} 条相关预警</span>
          <a class="section-link" href="https://www.nmc.cn/publish/alarm.html" target="_blank" rel="noopener noreferrer">气象台预警页 ↗</a>
        </div>
      </div>
      <div class="chips alert-filter" role="group" aria-label="筛选预警类型">
        ${ALERT_GROUPS.map((group) => `<button type="button" class="chip" data-alert-filter="${group.id}" aria-pressed="${activeAlert === group.id}">${group.id}</button>`).join('')}
      </div>
      ${alerts.length ? `<div class="alert-grid">${shown.map(renderAlertCard).join('')}</div>` : `        <div class="card empty-inline">
          <strong>${activeRegion ? '该地区暂时没有已抓取的预警' : '暂无已抓取的实时预警'}</strong>
          <p>${refreshing ? '正在向中央气象台请求最新预警…' : (activeRegion ? '可以点“全国”清除地区筛选，或稍后点“立即更新”。系统不会伪造预警。' : '点击“立即更新”获取最新预警。若网络不可用，系统会明确显示失败，不会伪造预警。')}</p>
          <button type="button" class="btn btn-primary" data-action="refresh" ${refreshing ? 'disabled' : ''}>立即更新</button>
        </div>`}
      ${alerts.length > 6 ? `<div class="center-more"><button type="button" class="btn btn-ghost" data-action="toggle-alerts">${showAllAlerts ? '收起预警' : `查看全部 ${alerts.length} 条`}</button></div>` : ''}
    </section>
  `;
}

function renderAlertCard(alert) {
  const level = alert.level || '气象';
  const cls = alertLevelClass(level);
  return `
    <article class="alert-card alert-${cls}">
      <div class="alert-card-top">
        <span class="alert-level">${escapeHtml(level)}预警</span>
        <span class="badge badge-plain">${escapeHtml(alert.type || '气象灾害')}</span>
        <time>${escapeHtml(formatDateTime(alert.issuedAt))}</time>
      </div>
      <h3>${escapeHtml(alert.title)}</h3>
      <p class="alert-region">发布：${escapeHtml(alert.org || '气象部门')}</p>
      <p class="alert-excerpt">${escapeHtml(truncate(alert.text || '', 150))}</p>
      <div class="card-actions">
        <button type="button" class="btn btn-sm btn-primary" data-action="read-alert" data-id="${escapeHtml(alert.id)}">查看原文</button>
        <button type="button" class="btn btn-sm btn-ghost" data-action="speak-alert" data-id="${escapeHtml(alert.id)}">朗读</button>
      </div>
    </article>
  `;
}

function renderGuidance() {
  const all = regionalDocs().filter((doc) => activeCrop === '全部' || (doc.crops || []).includes(activeCrop));
  const shown = showAllGuides ? all : all.slice(0, 6);
  const cropList = crops();
  const activeRegion = isRegionActive(region);
  return `
    <section class="section home-guides" id="guides">
      <div class="section-head">
        <div>
          <h2 class="section-title">当前农时 · 权威指导</h2>
          <p class="section-sub">来自官方发布的原文。卡片摘录自原文，点开可核对全文与来源。${activeRegion ? ' 含全国适用与本地已入库原文。' : ''}</p>
        </div>
        <span class="badge badge-green">${all.length} 篇</span>
      </div>
      <div class="chips crop-filter" role="group" aria-label="按作物筛选">
        ${cropList.map((crop) => `<button type="button" class="chip" data-crop="${escapeHtml(crop)}" aria-pressed="${activeCrop === crop}">${escapeHtml(crop)}</button>`).join('')}
      </div>
      ${shown.length ? `<div class="guide-grid">${shown.map(renderGuideCard).join('')}</div>` : `
        <div class="card empty-inline">
          <strong>${activeRegion ? '这个地区暂时没有已入库的对应原文' : '这个分类下暂时没有已入库原文'}</strong>
          <p>可以切换到“全部”作物、清除地区筛选，或到来源库手动加入新的官方网页。</p>
          ${activeRegion ? '<button type="button" class="btn btn-ghost" data-action="clear-home-region">清除地区筛选</button>' : ''}
        </div>`}
      ${all.length > 6 ? `<div class="center-more"><button type="button" class="btn btn-ghost" data-action="toggle-guides">${showAllGuides ? '收起' : `查看全部 ${all.length} 篇`}</button></div>` : ''}
    </section>
  `;
}

function renderGuideCard(doc) {
  const preview = doc.summary || doc.paragraphs?.[0]?.text || '';
  const url = sanitizeUrl(doc.url);
  return `
    <article class="guide-card">
      <div class="guide-top">
        <div class="guide-badges">
          ${(doc.crops || []).slice(0, 2).map((crop) => `<span class="badge badge-green">${escapeHtml(crop)}</span>`).join('')}
          ${doc.region ? `<span class="badge badge-blue">${escapeHtml(doc.region)}</span>` : ''}
          ${(doc.tags || []).slice(0, 1).map((tag) => `<span class="badge badge-gold">${escapeHtml(tag)}</span>`).join('')}
        </div>
        <time>${escapeHtml(formatDate(doc.publishedAt))}</time>
      </div>
      <h3>${escapeHtml(doc.title)}</h3>
      <p class="guide-agency">${escapeHtml(doc.agency || doc.sourceName)}</p>
      <p class="guide-excerpt">${escapeHtml(truncate(preview, 148))}</p>
      <div class="card-actions">
        <button type="button" class="btn btn-sm btn-primary" data-action="read-doc" data-id="${escapeHtml(doc.id)}">查看原文</button>
        <button type="button" class="btn btn-sm btn-ghost" data-action="speak-doc" data-id="${escapeHtml(doc.id)}">朗读</button>
        ${url ? `<a class="text-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">来源 ↗</a>` : ''}
      </div>
    </article>
  `;
}

function renderSources() {
  const sources = (data?.builtinSources || []).filter((source) => source.enabled !== false).slice(0, 8);
  return `
    <section class="source-strip" aria-label="权威来源">
      <div>
        <strong>原文来自这些机构</strong>
        <p>来源库可继续添加网页或微信小程序；原文版权归原发布机构。</p>
      </div>
      <div class="source-list">
        ${sources.map((source) => `<span class="source-pill">${escapeHtml(source.name)}</span>`).join('')}
        <a class="source-pill source-pill-link" href="#/sources">管理来源库 →</a>
      </div>
    </section>
  `;
}

function render() {
  if (!data || !rootEl || !mounted) return;
  rootEl.innerHTML = `
    ${renderHero()}
    ${renderStatus()}
    <div class="home-region-wrap">
      <span class="home-region-hint">地区筛选同时作用于预警与权威指导；国家级原文会始终保留。</span>
      ${regionFilterHtml()}
    </div>
    ${renderAlerts()}
    ${renderGuidance()}
    ${renderSources()}
    <section class="section home-about">
      <div class="about-box">
        <h2>为什么不是“问一句、答一句”？</h2>
        <div class="about-grid">
          <div><strong>01 · 原文入库</strong><p>把权威技术意见按段落拆开，保留标题、机构、日期、链接与抓取时间。</p></div>
          <div><strong>02 · 确定性命中</strong><p>只做关键词与原文段落的匹配；相关度来自命中位置，不靠模型“理解”。</p></div>
          <div><strong>03 · 无匹配就说没有</strong><p>检索不到时明确返回零结果，并给出换词建议，不生成看似合理的答案。</p></div>
        </div>
        <p class="about-note">需要完整操作说明？请查看站点根目录的《网页使用说明》。</p>
      </div>
    </section>
  `;
}

function findDoc(id) { return (data?.documents || []).find((doc) => doc.id === id); }
function findAlert(id) { return (data?.alerts || []).find((alert) => alert.id === id); }

function docSpeech(doc) {
  const paras = (doc.paragraphs || []).slice(0, 3).map((p) => p.text).join('。');
  return `${doc.title}。${doc.agency || doc.sourceName || ''}。${paras}`;
}

async function doRefresh(manual = true) {
  if (refreshing) return;
  refreshing = true;
  lastError = '';
  const startScroll = window.scrollY;
  render();
  window.scrollTo(0, startScroll);
  try {
    await refreshLive();
    data = getData();
    enrichRegions();
    if (manual) ctxToast('官方源更新完成');
  } catch (error) {
    console.error(error);
    lastError = error.message || String(error);
    if (manual) ctxToast('更新失败，已保留上次缓存', 'error');
  } finally {
    refreshing = false;
    if (mounted) {
      const scrollY = window.scrollY;
      render();
      window.scrollTo(0, scrollY);
    }
  }
}

let ctxToast = () => {};

function onClick(event) {
  const quick = event.target.closest('[data-quick]');
  if (quick) {
    ctxNavigate('search', { q: quick.dataset.quick });
    return;
  }
  const refreshBtn = event.target.closest('[data-action="refresh"]');
  if (refreshBtn) { doRefresh(true); return; }

  const clearRegion = event.target.closest('[data-action="clear-home-region"]');
  if (clearRegion) {
    region = { province: '', city: '', district: '' };
    updateHomeRegionSelects();
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
    return;
  }

  const alertFilter = event.target.closest('[data-alert-filter]');
  if (alertFilter) { activeAlert = alertFilter.dataset.alertFilter; render(); return; }

  const crop = event.target.closest('[data-crop]');
  if (crop) { activeCrop = crop.dataset.crop; showAllGuides = false; render(); return; }

  const toggleAlerts = event.target.closest('[data-action="toggle-alerts"]');
  if (toggleAlerts) { showAllAlerts = !showAllAlerts; render(); return; }

  const toggleGuides = event.target.closest('[data-action="toggle-guides"]');
  if (toggleGuides) { showAllGuides = !showAllGuides; render(); return; }

  const readDoc = event.target.closest('[data-action="read-doc"]');
  if (readDoc) { const doc = findDoc(readDoc.dataset.id); if (doc) openDocument(ctxCurrent, doc); return; }

  const readAlert = event.target.closest('[data-action="read-alert"]');
  if (readAlert) { const alert = findAlert(readAlert.dataset.id); if (alert) openAlert(ctxCurrent, alert); return; }

  const speakDoc = event.target.closest('[data-action="speak-doc"]');
  if (speakDoc) { const doc = findDoc(speakDoc.dataset.id); if (doc) ctxCurrent.speak(docSpeech(doc)); return; }

  const speakAlert = event.target.closest('[data-action="speak-alert"]');
  if (speakAlert) { const alert = findAlert(speakAlert.dataset.id); if (alert) ctxCurrent.speak(`${alert.title}。${alert.text || ''}`); }
}

let ctxNavigate = () => {};
let ctxCurrent = null;

function onSubmit(event) {
  const form = event.target.closest('[data-form="home-search"]');
  if (!form) return;
  event.preventDefault();
  const query = new FormData(form).get('q')?.toString().trim() || '';
  ctxNavigate('search', query ? { q: query } : {});
}

function onChange(event) {
  const id = event.target.id;
  if (id !== 'home-province' && id !== 'home-city' && id !== 'home-district') return;
  if (id === 'home-province') {
    region.province = event.target.value;
    region.city = '';
    region.district = '';
  } else if (id === 'home-city') {
    region.city = event.target.value;
    region.district = '';
  } else {
    region.district = event.target.value;
  }
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
}

export async function mount(root, ctx) {
  ctxCurrent = ctx;
  ctxNavigate = ctx.navigate;
  ctxToast = ctx.toast;
  cleanup?.();
  rootEl = root;
  mounted = true;
  root.innerHTML = '<div class="home-skeleton"><div class="skeleton" style="height:280px"></div><div class="skeleton" style="height:120px;margin-top:16px"></div><div class="skeleton" style="height:220px;margin-top:16px"></div></div>';
  try {
    const [dataResult, regionResult] = await Promise.allSettled([loadData(), loadRegions()]);
    if (dataResult.status === 'rejected') throw dataResult.reason;
    data = dataResult.value;
    regionIndex = regionResult.status === 'fulfilled' ? regionResult.value : null;
    if (!regionIndex && isRegionActive(region)) region = { province: '', city: '', district: '' };
    enrichRegions();
    render();
    const controller = new AbortController();
    root.addEventListener('click', onClick, { signal: controller.signal });
    root.addEventListener('submit', onSubmit, { signal: controller.signal });
    root.addEventListener('change', onChange, { signal: controller.signal });

    const stale = !data.liveUpdatedAt || Date.now() - new Date(data.liveUpdatedAt).getTime() > 10 * 60 * 1000;
    if (stale && data.apiAvailable) {
      timer = window.setTimeout(() => doRefresh(false), 900);
    }
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible' && data?.liveUpdatedAt) {
        const age = Date.now() - new Date(data.liveUpdatedAt).getTime();
        if (age > 10 * 60 * 1000) doRefresh(false);
      }
    }, 5 * 60 * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && data?.liveUpdatedAt) {
        const age = Date.now() - new Date(data.liveUpdatedAt).getTime();
        if (age > 10 * 60 * 1000) doRefresh(false);
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    cleanup = () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  } catch (error) {
    console.error(error);
    root.innerHTML = `<div class="section"><div class="notice notice-red"><p><strong>原文库加载失败</strong></p><p>${escapeHtml(error.message || String(error))}</p></div></div>`;
  }
}

export function unmount() {
  cleanup?.();
  cleanup = null;
  mounted = false;
  rootEl = null;
  regionIndex = null;
  window.clearTimeout(timer);
  data = null;
}
