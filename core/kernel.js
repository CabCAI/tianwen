/* 田问微内核
 * 只做四件事：路由、按需装载页面插件、设置持久化、通用弹层。
 * 首页/检索/来源库/语音均为独立插件，未进入页面不加载。
 */

const MANIFEST_URL = new URL('../plugins/manifest.json', import.meta.url);
const SETTINGS_KEY = 'tianwen.settings.v1';
const FONT_STEPS = ['normal', 'large', 'xlarge'];
const FONT_LABELS = { normal: '标准', large: '大', xlarge: '特大' };

const state = {
  manifest: null,
  current: null,
  currentRoute: null,
  loadedPages: new Set(),
  modal: null,
  lastFocus: null,
  toastTimer: null,
  settings: loadSettings(),
};

const view = document.getElementById('view');
const nav = document.getElementById('main-nav');
const modalRoot = document.getElementById('modal-root');
const toastEl = document.getElementById('toast');
const srStatus = document.getElementById('sr-status');
const fontLabel = document.getElementById('font-label');
const contrastBtn = document.getElementById('contrast-toggle');
const voiceStopBtn = document.getElementById('voice-stop');

/* ---------------- 设置 ---------------- */
function loadSettings() {
  const fallback = { font: 'normal', contrast: false };
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return {
      font: FONT_STEPS.includes(raw.font) ? raw.font : fallback.font,
      contrast: Boolean(raw.contrast),
    };
  } catch {
    return fallback;
  }
}

function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); } catch { /* 忽略隐私模式限制 */ }
}

function applySettings(announceChange = false) {
  document.documentElement.dataset.font = state.settings.font;
  document.documentElement.dataset.contrast = state.settings.contrast ? 'high' : 'normal';
  fontLabel.textContent = FONT_LABELS[state.settings.font];
  contrastBtn.setAttribute('aria-pressed', String(state.settings.contrast));
  contrastBtn.title = state.settings.contrast ? '恢复标准配色' : '切换高对比配色';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', state.settings.contrast ? '#ffffff' : '#1f4d36');
  if (announceChange) {
    announce(`字号已调整为${FONT_LABELS[state.settings.font]}${state.settings.contrast ? '，高对比已开启' : ''}`);
  }
}

function setFont(delta) {
  const idx = FONT_STEPS.indexOf(state.settings.font);
  const next = Math.min(FONT_STEPS.length - 1, Math.max(0, idx + delta));
  if (next === idx) {
    toast(delta > 0 ? '已经是最大字号' : '已经是最小字号');
    return;
  }
  state.settings.font = FONT_STEPS[next];
  saveSettings();
  applySettings(true);
  toast(`字号：${FONT_LABELS[state.settings.font]}`);
}

/* ---------------- 通用 UI ---------------- */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function announce(message) {
  srStatus.textContent = '';
  window.setTimeout(() => { srStatus.textContent = message; }, 30);
}

export function toast(message, kind = 'info', duration = 3200) {
  window.clearTimeout(state.toastTimer);
  toastEl.textContent = message;
  toastEl.dataset.kind = kind;
  toastEl.hidden = false;
  state.toastTimer = window.setTimeout(() => { toastEl.hidden = true; }, duration);
}

export function loadCss(href) {
  const url = new URL(href, document.baseURI).href;
  const key = window.CSS?.escape ? CSS.escape(url) : url.replace(/["\\]/g, '\\$&');
  if (document.querySelector(`link[data-tw-css="${key}"]`)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = url;
    link.dataset.twCss = url;
    link.onload = () => resolve();
    link.onerror = () => reject(new Error(`样式加载失败：${url}`));
    document.head.appendChild(link);
  });
}

/* ---------------- 弹层 ---------------- */
export function closeModal() {
  if (!state.modal) return;
  document.removeEventListener('keydown', state.modal.onKeydown);
  modalRoot.hidden = true;
  modalRoot.replaceChildren();
  document.body.classList.remove('modal-open');
  const previous = state.lastFocus;
  state.modal = null;
  state.lastFocus = null;
  if (previous && document.contains(previous)) previous.focus();
}

export function openModal({ title, subtitle = '', body, wide = false, actions = [], onClose = null }) {
  closeModal();
  state.lastFocus = document.activeElement;
  modalRoot.hidden = false;
  modalRoot.replaceChildren();
  document.body.classList.add('modal-open');

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');

  const panel = document.createElement('section');
  panel.className = `modal-panel${wide ? ' modal-wide' : ''}`;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'modal-title');

  const head = document.createElement('div');
  head.className = 'modal-head';
  const heading = document.createElement('div');
  const h2 = document.createElement('h2');
  h2.id = 'modal-title';
  h2.textContent = title;
  heading.appendChild(h2);
  if (subtitle) {
    const p = document.createElement('p');
    p.textContent = subtitle;
    heading.appendChild(p);
  }
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'modal-close';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => { closeModal(); if (onClose) onClose(); });
  head.append(heading, closeBtn);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'modal-body';
  if (body instanceof Node) bodyEl.appendChild(body);
  else bodyEl.innerHTML = body || '';

  const foot = document.createElement('div');
  foot.className = 'modal-foot';
  for (const action of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn ${action.className || 'btn-ghost'}`;
    btn.textContent = action.label;
    btn.addEventListener('click', async () => {
      const keep = await action.onClick?.({ close: closeModal, panel });
      if (action.close !== false && keep !== false) closeModal();
    });
    foot.appendChild(btn);
  }

  panel.append(head, bodyEl);
  if (actions.length) panel.append(foot);
  modalRoot.append(backdrop, panel);

  const focusables = () => [...panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.disabled && el.offsetParent !== null);
  const onKeydown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
      if (onClose) onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const list = focusables();
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKeydown);
  backdrop.addEventListener('click', () => { closeModal(); if (onClose) onClose(); });

  state.modal = { panel, onKeydown, onClose };
  window.setTimeout(() => closeBtn.focus(), 30);
  return { panel, body: bodyEl, close: closeModal };
}

/* ---------------- 语音（按需装载） ---------------- */
let voiceModulePromise = null;
function getVoice() {
  if (!voiceModulePromise) {
    voiceModulePromise = import(new URL('../plugins/voice.js', import.meta.url).href).catch((error) => {
      voiceModulePromise = null;
      throw error;
    });
    state.loadedPages.add('voice');
    updateKernelMeta();
  }
  return voiceModulePromise;
}

async function speak(text) {
  try {
    const voice = await getVoice();
    await voice.speak(text);
  } catch (error) {
    console.error(error);
    toast('语音播报未能启动，请检查浏览器是否支持朗读', 'error');
  }
}

async function stopSpeak() {
  if (!voiceModulePromise) return;
  const voice = await voiceModulePromise;
  voice.stop();
}

voiceStopBtn?.addEventListener('click', stopSpeak);
window.addEventListener('tw:voice-start', () => { voiceStopBtn.hidden = false; });
window.addEventListener('tw:voice-stop', () => { voiceStopBtn.hidden = true; });

/* ---------------- 路由 ---------------- */
function parseRoute() {
  const raw = (location.hash || '#/home').replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const path = (pathPart || 'home').replace(/\/+$/, '') || 'home';
  const query = {};
  for (const [key, value] of new URLSearchParams(queryPart)) query[key] = value;
  return { path, query, raw };
}

function navigate(path, query = {}, { replace = false } = {}) {
  const qs = new URLSearchParams(
    Object.entries(query).filter(([, value]) => value !== undefined && value !== null && value !== '')
  ).toString();
  const hash = `#/${path}${qs ? `?${qs}` : ''}`;
  if (replace) {
    history.replaceState(null, '', hash);
    renderRoute();
  } else if (location.hash === hash) {
    renderRoute();
  } else {
    location.hash = hash;
  }
}

function updateNav(activePath) {
  for (const link of nav.querySelectorAll('a[data-path]')) {
    if (link.dataset.path === activePath) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function updateKernelMeta(pageTitle = '') {
  const meta = document.getElementById('kernel-meta');
  if (!meta) return;
  const pages = [...state.loadedPages].filter((id) => id !== 'voice');
  const voice = state.loadedPages.has('voice') ? ' + 语音插件' : '';
  meta.textContent = `微内核 · 按需加载：${pages.length} 个页面插件${voice}${pageTitle ? ` · 当前：${pageTitle}` : ''} · 无前端框架 / 无外部 CDN`;
}

async function renderRoute() {
  if (!state.manifest) return;
  const route = parseRoute();
  if (state.currentRoute && state.currentRoute.path !== route.path) {
    stopSpeak();
  }
  const page = state.manifest.pages.find((item) => item.path === route.path);
  if (!page) {
    navigate('home', {}, { replace: true });
    return;
  }

  if (state.current?.unmount) {
    try { await state.current.unmount(); } catch (error) { console.error(error); }
  }
  state.current = null;
  state.currentRoute = route;
  updateNav(page.path);
  document.title = `${page.title} · 田问`;
  view.setAttribute('aria-busy', 'true');
  view.innerHTML = '<div class="boot-screen" role="status"><div class="boot-mark" aria-hidden="true">田</div><p>正在按需装载页面插件…</p></div>';

  try {
    if (page.css) await loadCss(new URL(page.css, MANIFEST_URL).href);
    const module = await import(new URL(page.entry, MANIFEST_URL).href);
    if (typeof module.mount !== 'function') throw new Error('页面插件缺少 mount()');
    state.loadedPages.add(page.id);
    state.current = { page, ...module };
    const ctx = makeContext(route, page);
    await module.mount(view, ctx);
    view.setAttribute('aria-busy', 'false');
    updateKernelMeta(page.title);
  } catch (error) {
    console.error(error);
    view.innerHTML = `
      <div class="section">
        <div class="notice notice-red">
          <p><strong>页面插件加载失败</strong></p>
          <p>${escapeHtml(error.message || String(error))}</p>
          <p>请确认通过“启动田问.bat”打开本站，而不是直接双击 HTML 文件。</p>
        </div>
      </div>`;
    view.setAttribute('aria-busy', 'false');
  }
}

function makeContext(route, page) {
  return {
    route,
    page,
    navigate,
    toast,
    announce,
    openModal,
    closeModal,
    loadCss,
    speak,
    stopSpeak,
    get settings() { return { ...state.settings }; },
    setFont,
    setContrast(value) {
      state.settings.contrast = Boolean(value);
      saveSettings();
      applySettings(true);
    },
  };
}

/* ---------------- 启动 ---------------- */
async function boot() {
  applySettings();
  document.getElementById('font-down')?.addEventListener('click', () => setFont(-1));
  document.getElementById('font-up')?.addEventListener('click', () => setFont(1));
  contrastBtn?.addEventListener('click', () => {
    state.settings.contrast = !state.settings.contrast;
    saveSettings();
    applySettings(true);
    toast(state.settings.contrast ? '已开启高对比' : '已恢复标准配色');
  });

  document.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    const editing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || event.target?.isContentEditable;
    if ((event.key === '/' && !editing) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) {
      event.preventDefault();
      if (location.hash.startsWith('#/search')) {
        view.querySelector('#search-input')?.focus();
      } else {
        navigate('search');
        window.setTimeout(() => view.querySelector('#search-input')?.focus(), 350);
      }
    }
  });

  try {
    const response = await fetch(MANIFEST_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error(`插件清单 HTTP ${response.status}`);
    state.manifest = await response.json();
    nav.replaceChildren();
    for (const page of [...state.manifest.pages].sort((a, b) => a.order - b.order)) {
      const link = document.createElement('a');
      link.href = `#/${page.path}`;
      link.textContent = page.navLabel || page.title;
      link.dataset.path = page.path;
      nav.appendChild(link);
    }
    window.addEventListener('hashchange', renderRoute);
    await renderRoute();
  } catch (error) {
    console.error(error);
    view.innerHTML = `
      <div class="section">
        <div class="notice notice-red">
          <p><strong>微内核未能启动</strong></p>
          <p>${escapeHtml(error.message || String(error))}</p>
          <p>请双击 D:\\practice 下的“启动田问.bat”，由本地服务打开页面。</p>
        </div>
      </div>`;
  }
}

window.addEventListener('unhandledrejection', (event) => {
  console.error('未处理的异步错误', event.reason);
});

boot();
