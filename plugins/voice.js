/* 语音播报插件（按需下载）
 * 使用浏览器内置 Web Speech API，不联网、不调用云端语音服务。
 */

let queue = [];
let current = null;
let bar = null;
let stopped = false;
let rate = 0.92;

function supported() {
  return 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

function splitText(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.match(/[^。！？；!?;]+[。！？；!?;]?/g) || [clean];
  const chunks = [];
  let buffer = '';
  for (const sentence of sentences) {
    if ((buffer + sentence).length > 150 && buffer) {
      chunks.push(buffer);
      buffer = sentence;
    } else {
      buffer += sentence;
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks.slice(0, 40);
}

function ensureBar() {
  if (bar) return bar;
  bar = document.createElement('div');
  bar.className = 'voice-bar';
  bar.setAttribute('role', 'status');
  bar.innerHTML = '<span class="voice-dot" aria-hidden="true"></span><span class="voice-text">正在朗读原文…</span><button type="button" class="voice-bar-stop">停止朗读</button>';
  bar.querySelector('.voice-bar-stop').addEventListener('click', stop);
  document.body.appendChild(bar);
  return bar;
}

function removeBar() {
  if (bar) {
    bar.remove();
    bar = null;
  }
}

function finish() {
  queue = [];
  current = null;
  removeBar();
  window.dispatchEvent(new CustomEvent('tw:voice-stop'));
}

function playNext() {
  if (stopped) return;
  const next = queue.shift();
  if (!next) { finish(); return; }
  const utterance = new SpeechSynthesisUtterance(next);
  utterance.lang = 'zh-CN';
  utterance.rate = rate;
  utterance.pitch = 1;
  const voices = window.speechSynthesis.getVoices();
  const zhVoice = voices.find((voice) => /^zh(-|_)/i.test(voice.lang));
  if (zhVoice) utterance.voice = zhVoice;
  utterance.onend = () => { current = null; playNext(); };
  utterance.onerror = (event) => {
    current = null;
    if (event.error === 'interrupted' || event.error === 'canceled') return;
    console.warn('语音播报失败', event.error);
    if (bar) {
      const text = bar.querySelector('.voice-text');
      if (text) text.textContent = '语音播报中断，可重试';
    }
    window.setTimeout(finish, 1200);
  };
  current = utterance;
  window.speechSynthesis.speak(utterance);
}

export function speak(text) {
  if (!supported()) {
    throw new Error('当前浏览器不支持语音播报');
  }
  const chunks = splitText(text);
  if (!chunks.length) return;
  stop();
  stopped = false;
  queue = chunks;
  ensureBar();
  window.dispatchEvent(new CustomEvent('tw:voice-start'));
  window.speechSynthesis.cancel();
  window.setTimeout(playNext, 80);
}

export function stop() {
  stopped = true;
  queue = [];
  current = null;
  if (supported()) {
    try { window.speechSynthesis.cancel(); } catch { /* 忽略 */ }
  }
  finish();
}

export function isSpeaking() {
  return Boolean(current) || queue.length > 0;
}

export function setRate(value) {
  const next = Number(value);
  if (Number.isFinite(next)) rate = Math.min(1.4, Math.max(0.6, next));
}

if (!document.getElementById('voice-plugin-style')) {
  const style = document.createElement('style');
  style.id = 'voice-plugin-style';
  style.textContent = `
    .voice-bar {
      position: fixed; z-index: 280; left: 50%; bottom: 1.2rem;
      transform: translateX(-50%);
      display: flex; align-items: center; gap: .6rem;
      background: #143526; color: #fffdf4;
      border: 1px solid #4f7b5f;
      border-radius: 999px;
      padding: .45rem .55rem .45rem 1rem;
      box-shadow: 0 12px 30px rgba(0,0,0,.28);
      font-size: .86rem;
      max-width: calc(100% - 1.2rem);
    }
    .voice-dot { width: .55rem; height: .55rem; border-radius: 50%; background: #f1d38c; animation: voice-pulse 1.1s infinite; flex: none; }
    @keyframes voice-pulse { 50% { opacity: .3; transform: scale(.8); } }
    .voice-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .voice-bar-stop { border: 0; background: #f1d38c; color: #1c3b2a; border-radius: 999px; min-height: 38px; padding: 0 .85rem; font-weight: 700; }
  `;
  document.head.appendChild(style);
}
