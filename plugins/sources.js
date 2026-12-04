/* 来源库插件：网页抓取 / 微信小程序登记 / 原文粘贴入库
 * 微信小程序是封闭生态，无法服务端自动抓取；这里只接受用户粘贴的公开原文，
 * 并把“仅登记名称”和“已入库原文”明确区分，避免把未检索内容当成来源。
 */

import { loadData, getLibrary, saveLibrary, fetchWebPage } from '../core/data.js';
import { escapeHtml, formatDate, formatDateTime, makeId, sanitizeUrl, truncate } from '../core/utils.js';

let cleanup = null;
let rootEl = null;
let ctxRef = null;
let data = null;
let library = { sources: [], documents: [], updatedAt: null };
let activeTab = 'web';
let saving = false;
let pending = null;

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

function statusBadge(source) {
  if (source.type === 'miniprogram') {
    return source.status === 'indexed'
      ? '<span class="badge badge-green">已入库原文</span>'
      : '<span class="badge badge-gold">仅登记 · 未参与检索</span>';
  }
  if (source.status === 'indexed') return '<span class="badge badge-green">已索引</span>';
  if (source.status === 'error') return '<span class="badge badge-red">抓取失败</span>';
  return '<span class="badge badge-plain">已登记</span>';
}

function customSources() {
  return (library.sources || []).filter((source) => !source.builtin);
}

function docsForSource(source) {
  return (library.documents || []).filter((doc) => doc.sourceId === source.id);
}

function render() {
  if (!rootEl) return;
  const builtin = data?.builtinSources || [];
  const custom = customSources();
  rootEl.innerHTML = `
    <section class="sources-head">
      <div>
        <p class="page-kicker">SOURCE LIBRARY</p>
        <h1>来源库</h1>
        <p class="page-lead">把可核验的网页或微信小程序加入检索范围。系统只索引你明确提供并确认入库的原文；未取得原文的来源只登记名称，不参与检索。</p>
      </div>
      <div class="source-stat">
        <span><b>${builtin.length}</b> 个内置来源</span>
        <span><b>${custom.length}</b> 个自定义来源</span>
        <span><b>${library.documents.length}</b> 篇自定义原文</span>
      </div>
    </section>

    ${data && !data.apiAvailable ? '<div class="notice notice-red"><p><strong>当前是 GitHub Pages 公开只读版。</strong>网页抓取需要本地服务；小程序自动登记与来源库增删会保存在当前浏览器 localStorage，不上传云端。</p></div>' : ''}

    <div class="source-layout">
      <section class="add-panel card">
        <div class="panel-head">
          <h2>添加来源</h2>
          <p>网页会先抓取预览，确认后才入库；小程序输入名称即可自动登记官方入口，不要求粘贴文章。</p>
        </div>
        <div class="tab-row" role="tablist" aria-label="来源类型">
          <button type="button" role="tab" class="tab-btn" data-tab="web" aria-selected="${activeTab === 'web'}">网页来源</button>
          <button type="button" role="tab" class="tab-btn" data-tab="miniprogram" aria-selected="${activeTab === 'miniprogram'}">微信小程序</button>
        </div>
        ${activeTab === 'web' ? renderWebForm() : renderMiniForm()}
      </section>

      <aside class="source-guide">
        <h2>入库规则</h2>
        <ol>
          <li><strong>先预览，再入库。</strong>抓取到的标题、日期、正文会先给你看，确认后才进入检索库。</li>
          <li><strong>只收公开内容。</strong>不绕过登录、付费墙或平台限制；转载内容请注明原机构。</li>
          <li><strong>小程序只自动登记。</strong>微信生态封闭，系统只能登记名称、机构与官方入口，无法后台读取内文；本站不会要求你粘贴文章，也不会把未取得的原文当成可检索内容。</li>
          <li><strong>随时可删。</strong>删除来源会同时移除由它入库的原文，检索结果立即变化。</li>
        </ol>
      </aside>
    </div>

    <section class="section">
      <div class="section-head">
        <div>
          <h2 class="section-title">内置权威来源</h2>
          <p class="section-sub">官方站点与已核验的小程序入口；内置网页由“立即更新”统一抓取。</p>
        </div>
        <span class="badge badge-green">不可删除</span>
      </div>
      <div class="builtin-grid">
        ${builtin.map(renderBuiltinCard).join('') || '<p class="muted">来源配置尚未加载。</p>'}
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div>
          <h2 class="section-title">我的来源</h2>
          <p class="section-sub">你手动加入的网页与小程序。可重新抓取、删除；删除后相关原文一并移除。</p>
        </div>
        <a class="btn btn-sm btn-primary" href="#/search">去检索 →</a>
      </div>
      ${custom.length ? `<div class="custom-list">${custom.map(renderCustomCard).join('')}</div>` : `
        <div class="card empty-inline">
          <strong>还没有自定义来源</strong>
          <p>在上方粘贴一个权威农技网页，或登记一个微信小程序。网页抓取成功后，原文会立即进入检索。</p>
        </div>`}
    </section>

    <section class="section source-storage-note">
      <div class="notice">
        <p><strong>数据存放：</strong>${data?.storageMode === 'server' ? '来源库保存在本机 <code>web/data/custom-library.json</code>，不会上传到云端。' : '当前保存在本机浏览器 localStorage；通过启动脚本打开后可保存到本地文件。'}</p>
        <p>本站没有账号系统，也不做云端同步。换电脑时请复制整个 <code>D:\\practice</code> 文件夹。</p>
      </div>
    </section>
  `;
}

function renderWebForm() {
  return `
    <form class="source-form" data-form="web">
      <label class="field">
        <span>网页地址 <b aria-hidden="true">*</b></span>
        <input type="url" name="url" required placeholder="https://www.moa.gov.cn/…" autocomplete="url">
        <small>支持公开的 http/https 页面；需允许本地服务访问。</small>
      </label>
      <div class="field-row">
        <label class="field">
          <span>来源名称</span>
          <input type="text" name="name" maxlength="60" placeholder="例如：某省农业农村厅">
        </label>
        <label class="field">
          <span>发布机构</span>
          <input type="text" name="org" maxlength="80" placeholder="例如：某省农业农村厅">
        </label>
      </div>
      <div class="field-row">
        <label class="field">
          <span>发布日期（可留空）</span>
          <input type="date" name="publishedAt">
        </label>
        <label class="field">
          <span>备注</span>
          <input type="text" name="note" maxlength="120" placeholder="例如：小麦冬前管理专题">
        </label>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary" data-action="preview-web" ${(saving || data?.apiAvailable === false) ? 'disabled' : ''}>抓取并预览</button>
        <button type="button" class="btn btn-ghost" data-action="register-web" ${saving ? 'disabled' : ''}>仅登记，不抓取</button>
      </div>
      <p class="form-hint">抓取只读取该 URL 的公开 HTML；遇到登录、验证码或反爬限制时会明确失败，不会编造正文。自定义网页默认按“全国适用”入库；如仅限某地，建议在备注中注明。${data?.apiAvailable === false ? ' GitHub Pages 公开只读版不支持网页抓取。' : ''}</p>
    </form>
  `;
}

function renderMiniForm() {
  const known = data?.miniprograms || [];
  return `
    <form class="source-form" data-form="mini">
      <div class="mini-auto-note">
        <strong>输入名称，自动登记官方入口。</strong>
        <p>系统不会读取小程序内文，也不会要求你粘贴文章；微信未开放内容接口，未取得原文前该来源不参与检索。</p>
      </div>
      <label class="field">
        <span>小程序名称 <b aria-hidden="true">*</b></span>
        <input type="text" name="name" required maxlength="60" list="mini-suggestions" autocomplete="off" placeholder="例如：农灾警">
        <datalist id="mini-suggestions">
          ${known.map((item) => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.org || '')}</option>`).join('')}
        </datalist>
        <small>已收录“农灾警”“中国天气”等官方条目；输入名称会自动匹配机构与官方介绍。</small>
      </label>
      <div class="field-row">
        <label class="field">
          <span>主办机构（可留空，自动匹配）</span>
          <input type="text" name="org" maxlength="80" placeholder="例如：中国气象局">
        </label>
        <label class="field">
          <span>备注（可选）</span>
          <input type="text" name="note" maxlength="120" placeholder="例如：本地预警查看入口">
        </label>
      </div>
      <div class="mini-quick-row">
        <span>快速加入：</span>
        ${known.map((item) => `<button type="button" class="chip" data-mini-quick="${escapeHtml(item.name)}">${escapeHtml(item.name)}</button>`).join('')}
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary" ${saving ? 'disabled' : ''}>自动加入来源库</button>
      </div>
      <p class="form-hint">自动加入只登记名称、机构与官方入口，不会伪造或代填小程序内容。需要检索其内文时，只能由小程序运营方开放数据接口，或在微信内查看原文。</p>
    </form>
  `;
}

function renderBuiltinCard(source) {
  const url = sanitizeUrl(source.url);
  const officialUrl = sanitizeUrl(source.officialUrl);
  return `
    <article class="builtin-card" id="source-${escapeHtml(source.id)}">
      <div class="builtin-top">
        <span class="badge ${source.type === 'miniprogram' ? 'badge-gold' : 'badge-green'}">${source.type === 'miniprogram' ? '小程序' : '官方网站'}</span>
        ${source.type === 'miniprogram' ? '<span class="badge badge-plain">需在微信内使用</span>' : (source.autoUpdate ? '<span class="badge badge-plain">自动更新</span>' : '<span class="badge badge-plain">按需手动</span>')}
      </div>
      <h3>${escapeHtml(source.name)}</h3>
      <p class="builtin-org">${escapeHtml(source.org || '')}</p>
      ${source.description ? `<p class="builtin-desc">${escapeHtml(source.description)}</p>` : ''}
      <p class="builtin-note">${escapeHtml(source.note || '')}</p>
      ${officialUrl ? `<a class="text-link" href="${escapeHtml(officialUrl)}" target="_blank" rel="noopener noreferrer">官方介绍 ↗</a>` : (url ? `<a class="text-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">访问来源 ↗</a>` : '<span class="muted">微信内搜索小程序</span>')}
    </article>
  `;
}

function renderCustomCard(source) {
  const url = sanitizeUrl(source.url);
  const officialUrl = sanitizeUrl(source.officialUrl);
  const docs = docsForSource(source);
  return `
    <article class="custom-card">
      <div class="custom-main">
        <div class="custom-top">
          <span class="badge ${source.type === 'miniprogram' ? 'badge-gold' : 'badge-blue'}">${source.type === 'miniprogram' ? '微信小程序' : '网页'}</span>
          ${statusBadge(source)}
          <span class="badge badge-plain">${docs.length} 篇原文</span>
          ${source.contentAccess === 'wechat-only' ? '<span class="badge badge-orange">内容未接入</span>' : ''}
        </div>
        <h3>${escapeHtml(source.name)}</h3>
        <p class="custom-meta">${escapeHtml(source.org || '机构未填写')}${source.url ? ` · ${escapeHtml(hostOf(source.url))}` : ''}</p>
        ${source.description ? `<p class="custom-note">${escapeHtml(source.description)}</p>` : ''}
        <p class="custom-note">${escapeHtml(source.note || '无备注')}</p>
        <p class="custom-time">${source.lastFetchedAt ? `最近抓取：${escapeHtml(formatDateTime(source.lastFetchedAt))}` : '尚未抓取正文'}${officialUrl ? ' · <a href="' + escapeHtml(officialUrl) + '" target="_blank" rel="noopener noreferrer">官方介绍 ↗</a>' : ''}</p>
      </div>
      <div class="custom-actions">
        ${source.type === 'web' && url ? `<button type="button" class="btn btn-sm btn-ghost" data-action="refetch" data-id="${escapeHtml(source.id)}">重新抓取</button>` : ''}
        <button type="button" class="btn btn-sm btn-danger" data-action="delete" data-id="${escapeHtml(source.id)}">删除</button>
      </div>
    </article>
  `;
}

/* ---------------- 网页抽取 ---------------- */
function isBoilerplate(line, title) {
  if (!line) return true;
  if (title && line === title) return true;
  if (/^(来源|作者|发布时间|发布日期|日期|时间|字号|打印|分享|关闭|返回|上一篇|下一篇|相关阅读|责任编辑|扫一扫|用微信|网站地图|主办单位|承办单位)[：: ]?/.test(line) && line.length < 80) return true;
  if (/^(中文\s*English|农业农村部邮箱|中国农业农村信息网|当前位置|【字号)/.test(line)) return true;
  if (/^(上一篇|下一篇)[：:]/.test(line)) return true;
  if (/^[|｜\-—\s]+$/.test(line)) return true;
  return false;
}

function chunkLongLine(line, max = 560) {
  if (line.length <= max) return [line];
  const chunks = [];
  let rest = line;
  while (rest.length > max) {
    let cut = -1;
    for (const mark of ['。', '！', '？', '；']) {
      const index = rest.lastIndexOf(mark, max);
      if (index > cut) cut = index;
    }
    if (cut < max * 0.4) cut = max;
    chunks.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

export function extractReadable(html, finalUrl) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style, noscript, svg, iframe, nav, header, footer, aside, form, button, .nav, .navbar, .header, .footer, .sidebar, .breadcrumb, .share, .print, .ad, .advert, [aria-hidden="true"], [hidden]').forEach((el) => el.remove());

  const meta = (selector) => doc.querySelector(selector)?.getAttribute('content')?.trim() || '';
  let title = meta('meta[property="og:title"]') || meta('meta[name="twitter:title"]') || doc.querySelector('h1')?.textContent?.trim() || doc.querySelector('title')?.textContent?.trim() || '';
  title = title.replace(/[\s_-]+(农业农村部|中国农业农村信息网|广西壮族自治区农业农村厅|聊城市农业科学院|扬州市农业农村局).*$/, '').trim();
  title = title.replace(/\s+/g, ' ');

  const selectors = [
    '.arc_body', '.content_body_box', '.TRS_Editor', '.article-con', '.article-content', '.right-detail', '#zoom',
    '.rich_media_content', 'article', 'main', '.content', '.post-content', '.detail', '#content', '#article', '.zoom',
  ];
  let best = null;
  let bestScore = 0;

  // 先按“正文容器优先级”挑选，避免整页导航/页脚因字数更多而被误选。
  for (const selector of selectors) {
    let candidateBest = null;
    let candidateScore = 0;
    for (const el of doc.querySelectorAll(selector)) {
      const text = el.textContent || '';
      if (text.trim().length < 160) continue;
      const linkText = [...el.querySelectorAll('a')].reduce((sum, a) => sum + (a.textContent?.trim().length || 0), 0);
      const score = text.trim().length - linkText * 1.4;
      if (score > candidateScore) { candidateBest = el; candidateScore = score; }
    }
    if (candidateBest) { best = candidateBest; bestScore = candidateScore; break; }
  }

  if (!best) {
    const candidates = [doc.body];
    for (const el of doc.querySelectorAll('article, main, [role="main"], .content, .detail, .post, .text')) candidates.push(el);
    for (const el of candidates) {
      const text = el.textContent || '';
      if (text.trim().length < 80) continue;
      const linkText = [...el.querySelectorAll('a')].reduce((sum, a) => sum + (a.textContent?.trim().length || 0), 0);
      const score = text.trim().length - linkText * 1.4;
      if (score > bestScore) { best = el; bestScore = score; }
    }
  }
  if (!best) return { title, paragraphs: [], publishedAt: '', error: '未识别到正文' };

  const clone = best.cloneNode(true);
  clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  clone.querySelectorAll('p, div, h2, h3, h4, li, tr').forEach((el) => el.append('\n'));
  const rawText = (clone.textContent || '').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');

  let lines = rawText
    .split('\n')
    .map((line) => line.replace(/[ \t\u3000]+/g, ' ').trim())
    .filter((line) => line.length > 1 && !isBoilerplate(line, title));

  const seen = new Set();
  lines = lines.filter((line) => {
    if (seen.has(line)) return false;
    seen.add(line);
    return true;
  });

  let paragraphs = [];
  for (const line of lines) paragraphs.push(...chunkLongLine(line));
  paragraphs = paragraphs.filter((line) => line.length > 7).slice(0, 220);

  const publishedAt = meta('meta[property="article:published_time"]')
    || meta('meta[name="pubdate"]')
    || (rawText.match(/20\d{2}[-年/.]\d{1,2}[-月/.]\d{1,2}/)?.[0]
      || (doc.body.textContent || '').match(/20\d{2}[-年/.]\d{1,2}[-月/.]\d{1,2}/)?.[0]
      || '')
      .replace(/年|月/g, '-').replace(/日/g, '').replace(/\./g, '-');

  if (!paragraphs.length) {
    const fallback = lines.join('\n').trim();
    if (fallback.length > 20) paragraphs = chunkLongLine(fallback);
  }

  return {
    title: title || hostOf(finalUrl),
    paragraphs,
    publishedAt: publishedAt || '',
    url: finalUrl,
    charCount: paragraphs.reduce((sum, p) => sum + p.length, 0),
  };
}

/* ---------------- 数据保存 ---------------- */
function ensureLibraryShape(lib) {
  return {
    sources: Array.isArray(lib.sources) ? lib.sources : [],
    documents: Array.isArray(lib.documents) ? lib.documents : [],
    updatedAt: lib.updatedAt || null,
  };
}

async function persist(message) {
  const result = await saveLibrary(library);
  library = ensureLibraryShape(result.library);
  data = await loadData({ force: true });
  render();
  ctxRef.toast(message + (result.mode === 'local' ? '（已存浏览器本地）' : ''));
}

function makeDoc({ source, title, paragraphs, publishedAt, url, note, type }) {
  const id = makeId('doc-custom');
  const cleanParagraphs = paragraphs
    .map((text, index) => ({ id: `${id}-p${index}`, heading: '', text: String(text).trim() }))
    .filter((p) => p.text.length > 1);
  return {
    id,
    sourceId: source.id,
    title: title || `${source.name} · 公开原文`,
    sourceName: source.name,
    agency: source.org || source.name,
    sourceType: type === 'miniprogram' ? 'miniProgram' : 'manual',
    url: url || '',
    publishedAt: publishedAt || '',
    fetchedAt: new Date().toISOString(),
    region: '全国',
    summary: truncate(cleanParagraphs[0]?.text || '', 180),
    paragraphs: cleanParagraphs,
    tags: [type === 'miniprogram' ? '小程序原文' : '用户添加', ...(note ? [note] : [])],
    crops: [],
    origin: 'custom',
    verified: false,
  };
}

function webDraftFromForm(form) {
  const fd = new FormData(form);
  return {
    url: String(fd.get('url') || '').trim(),
    name: String(fd.get('name') || '').trim(),
    org: String(fd.get('org') || '').trim(),
    publishedAt: String(fd.get('publishedAt') || '').trim(),
    note: String(fd.get('note') || '').trim(),
  };
}

function normalizeMiniName(value) {
  return String(value || '').replace(/\s+/g, '').replace(/小程序$/, '').toLowerCase();
}

function miniNames(item) {
  return [item?.name, ...(item?.aliases || [])].filter(Boolean).map(normalizeMiniName);
}

function findMiniProgram(name) {
  const target = normalizeMiniName(name);
  if (!target) return null;
  return (data?.miniprograms || []).find((item) => miniNames(item).some((candidate) =>
    candidate === target || (candidate.length >= 2 && (candidate.includes(target) || target.includes(candidate)))
  )) || null;
}

function findBuiltinMini(name) {
  const target = normalizeMiniName(name);
  if (!target) return null;
  return (data?.builtinSources || []).find((source) =>
    source.type === 'miniprogram' && miniNames(source).some((candidate) =>
      candidate === target || (candidate.length >= 2 && (candidate.includes(target) || target.includes(candidate)))
    )
  ) || null;
}

function validHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch { return false; }
}

async function registerWebOnly(draft) {
  if (!validHttpUrl(draft.url)) { ctxRef.toast('请输入有效的 http/https 网页地址', 'error'); return; }
  const source = {
    id: makeId('src-custom'),
    type: 'web',
    name: draft.name || hostOf(draft.url),
    org: draft.org || '',
    url: draft.url,
    note: draft.note || '仅登记，未抓取正文',
    enabled: true,
    status: 'registered',
    docIds: [],
    createdAt: new Date().toISOString(),
    lastFetchedAt: null,
    builtin: false,
  };
  library.sources.push(source);
  await persist('来源已登记；未抓取正文，因此不会参与检索');
}

async function startWebPreview({ url, name = '', org = '', publishedAt = '', note = '', editingSourceId = '' }) {
  if (data?.apiAvailable === false) {
    ctxRef.toast('GitHub Pages 公开只读版不支持网页抓取；请使用本地版', 'error', 4200);
    return;
  }
  if (!validHttpUrl(url)) { ctxRef.toast('请输入有效的 http/https 网页地址', 'error'); return; }
  if (saving) return;
  saving = true;
  ctxRef.toast('正在抓取网页，请稍候…');
  try {
    const result = await fetchWebPage(url);
    if (!result.html) throw new Error('本地服务未返回网页内容');
    const extracted = extractReadable(result.html, result.finalUrl || url);
    if (!extracted.paragraphs.length) throw new Error('未识别到正文；可能是登录页、验证码页或页面结构不受支持');
    pending = { mode: 'web', draft: { url: result.finalUrl || url, name, org, publishedAt, note }, extracted, editingSourceId };
    showPreviewModal();
  } catch (error) {
    console.error(error);
    ctxRef.toast(`抓取失败：${error.message || error}`, 'error', 5000);
  } finally {
    saving = false;
    render();
  }
}

function showPreviewModal() {
  if (!pending) return;
  const { extracted, editingSourceId } = pending;
  const body = document.createElement('div');
  body.className = 'preview';
  body.innerHTML = `
    <div class="preview-meta">
      <span class="badge badge-green">已识别正文</span>
      <span>${extracted.charCount} 字</span>
      <span>${extracted.paragraphs.length} 段</span>
      ${extracted.publishedAt ? `<span>日期：${escapeHtml(formatDate(extracted.publishedAt))}</span>` : '<span>未识别到发布日期</span>'}
    </div>
    <h3 class="preview-title">${escapeHtml(extracted.title)}</h3>
    <p class="preview-url">${escapeHtml(extracted.url)}</p>
    <div class="preview-text">
      ${extracted.paragraphs.slice(0, 6).map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
      ${extracted.paragraphs.length > 6 ? `<p class="muted">……预览仅显示前 6 段，共 ${extracted.paragraphs.length} 段。</p>` : ''}
    </div>
    <div class="notice">
      <p><strong>请核对：</strong>标题、机构、日期与正文是否对应同一篇原文。确认后，以上文本会按段落进入检索库；系统不会改写。</p>
      ${editingSourceId ? '<p>这是重新抓取：确认后会替换该来源原来的正文。</p>' : ''}
    </div>
  `;
  ctxRef.openModal({
    title: '抓取预览',
    subtitle: '确认后才入库；取消不会保存任何正文',
    body,
    wide: true,
    actions: [
      {
        label: '确认入库',
        className: 'btn-primary',
        onClick: async () => {
          if (saving) return false;
          saving = true;
          try {
            await commitWebPreview();
            return true;
          } catch (error) {
            console.error(error);
            ctxRef.toast(`保存失败：${error.message || error}`, 'error');
            return false;
          } finally {
            saving = false;
            pending = null;
          }
        },
      },
      { label: '取消', className: 'btn-ghost' },
    ],
    onClose: () => { pending = null; },
  });
}

async function commitWebPreview() {
  const { draft, extracted, editingSourceId } = pending;
  const sourceId = editingSourceId || makeId('src-custom');
  const existing = library.sources.find((source) => source.id === sourceId);
  const source = {
    id: sourceId,
    type: 'web',
    name: draft.name || existing?.name || hostOf(extracted.url),
    org: draft.org || existing?.org || extracted.siteName || '',
    url: extracted.url,
    note: draft.note || existing?.note || '',
    enabled: true,
    status: 'indexed',
    docIds: [],
    createdAt: existing?.createdAt || new Date().toISOString(),
    lastFetchedAt: new Date().toISOString(),
    builtin: false,
  };
  const doc = makeDoc({
    source,
    title: extracted.title,
    paragraphs: extracted.paragraphs,
    publishedAt: draft.publishedAt || extracted.publishedAt,
    url: extracted.url,
    note: source.note,
    type: 'web',
  });
  source.docIds = [doc.id];
  library.documents = library.documents.filter((item) => item.sourceId !== sourceId);
  library.documents.push(doc);
  if (existing) {
    library.sources = library.sources.map((item) => item.id === sourceId ? source : item);
  } else {
    library.sources.push(source);
  }
  await persist(editingSourceId ? '已替换该来源的正文' : '网页原文已入库');
}

async function autoAddMiniProgram(name, org = '', note = '') {
  const cleanName = String(name || '').trim();
  if (!cleanName) { ctxRef.toast('请填写小程序名称', 'error'); return; }
  if (saving) return;

  const builtin = findBuiltinMini(cleanName);
  if (builtin) {
    ctxRef.toast(`“${builtin.name}”已在内置来源库，官方入口已登记；微信内文无法由网页自动抓取`);
    const card = document.getElementById(`source-${builtin.id}`);
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('source-flash');
      window.setTimeout(() => card.classList.remove('source-flash'), 1500);
    }
    return;
  }

  const duplicate = library.sources.find((source) =>
    source.type === 'miniprogram' && miniNames(source).some((candidate) => candidate === normalizeMiniName(cleanName))
  );
  if (duplicate) {
    ctxRef.toast(`“${duplicate.name}”已在“我的来源”中，无需重复添加`);
    return;
  }

  const known = findMiniProgram(cleanName);
  saving = true;
  try {
    const source = {
      id: makeId('src-custom'),
      type: 'miniprogram',
      name: known?.name || cleanName,
      org: org.trim() || known?.org || '',
      url: '',
      officialUrl: known?.officialUrl || '',
      contentAccess: 'wechat-only',
      category: known?.category || '',
      description: known?.description || '',
      accessLabel: known?.accessLabel || '微信内使用',
      note: note.trim() || known?.note || '已自动登记名称；微信未开放内容接口，未取得原文，不参与检索。',
      enabled: true,
      status: 'registered',
      docIds: [],
      createdAt: new Date().toISOString(),
      lastFetchedAt: null,
      builtin: false,
    };
    library.sources.push(source);
    await persist('已自动加入来源库；该小程序内容未接入，暂不参与检索');
  } catch (error) {
    console.error(error);
    ctxRef.toast(`添加失败：${error.message || error}`, 'error');
  } finally {
    saving = false;
    render();
  }
}

function deleteSource(id) {
  const source = library.sources.find((item) => item.id === id);
  if (!source) return;
  const count = docsForSource(source).length;
  ctxRef.openModal({
    title: '删除来源',
    subtitle: '此操作会同时移除该来源入库的原文',
    body: `<div class="reader"><p>确定删除“<strong>${escapeHtml(source.name)}</strong>”吗？</p><p>将移除 <strong>${count}</strong> 篇由它入库的原文；内置来源不受影响。</p><div class="notice notice-red"><p>删除后无法恢复。若只是暂时不用，建议保留来源。</p></div></div>`,
    actions: [
      {
        label: '确认删除',
        className: 'btn-danger',
        onClick: async () => {
          library.sources = library.sources.filter((item) => item.id !== id);
          library.documents = library.documents.filter((doc) => doc.sourceId !== id);
          await persist('来源及其原文已删除');
        },
      },
      { label: '取消', className: 'btn-ghost' },
    ],
  });
}

function onSubmit(event) {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  if (form.dataset.form === 'web') {
    const draft = webDraftFromForm(form);
    startWebPreview(draft);
  } else if (form.dataset.form === 'mini') {
    const fd = new FormData(form);
    autoAddMiniProgram(String(fd.get('name') || ''), String(fd.get('org') || ''), String(fd.get('note') || ''));
  }
}

function onClick(event) {
  const tab = event.target.closest('[data-tab]');
  if (tab) { activeTab = tab.dataset.tab; render(); return; }

  const miniQuick = event.target.closest('[data-mini-quick]');
  if (miniQuick) {
    const input = rootEl.querySelector('[data-form="mini"] input[name="name"]');
    if (input) input.value = miniQuick.dataset.miniQuick;
    autoAddMiniProgram(miniQuick.dataset.miniQuick);
    return;
  }

  const register = event.target.closest('[data-action="register-web"]');
  if (register) {
    const form = rootEl.querySelector('[data-form="web"]');
    if (form) registerWebOnly(webDraftFromForm(form));
    return;
  }

  const refetch = event.target.closest('[data-action="refetch"]');
  if (refetch) {
    const source = library.sources.find((item) => item.id === refetch.dataset.id);
    if (source) startWebPreview({ url: source.url, name: source.name, org: source.org, note: source.note, editingSourceId: source.id });
    return;
  }

  const del = event.target.closest('[data-action="delete"]');
  if (del) { deleteSource(del.dataset.id); }
}

export async function mount(root, ctx) {
  rootEl = root;
  ctxRef = ctx;
  cleanup?.();
  root.innerHTML = '<div class="sources-skeleton"><div class="skeleton" style="height:180px"></div><div class="skeleton" style="height:300px;margin-top:16px"></div></div>';
  try {
    data = await loadData();
    library = ensureLibraryShape(getLibrary());
    render();
    const controller = new AbortController();
    root.addEventListener('click', onClick, { signal: controller.signal });
    root.addEventListener('submit', onSubmit, { signal: controller.signal });
    cleanup = () => controller.abort();
  } catch (error) {
    console.error(error);
    root.innerHTML = `<div class="section"><div class="notice notice-red"><p><strong>来源库加载失败</strong></p><p>${escapeHtml(error.message || String(error))}</p></div></div>`;
  }
}

export function unmount() {
  cleanup?.();
  cleanup = null;
  rootEl = null;
  data = null;
  pending = null;
}
