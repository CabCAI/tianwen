/* 原文阅读器：检索结果、首页卡片共用的“看原文”弹层。
 * 只渲染数据库里的原始段落，不追加任何生成内容。 */

import { escapeHtml, formatDate, formatDateTime, sanitizeUrl, copyText } from './utils.js';
import { highlightHtml } from './search.js';

let cssPromise = null;
function ensureCss(ctx) {
  if (!cssPromise) cssPromise = ctx.loadCss(new URL('./reader.css', import.meta.url).href);
  return cssPromise;
}

function sourceLink(doc) {
  const url = sanitizeUrl(doc.url);
  if (!url) return '<span class="reader-no-link">未提供原文链接</span>';
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">打开来源原文 ↗</a>`;
}

function buildMeta(doc) {
  const items = [
    doc.sourceName || doc.agency,
    doc.agency && doc.agency !== doc.sourceName ? doc.agency : '',
    formatDate(doc.publishedAt),
    doc.fetchedAt ? `抓取于 ${formatDateTime(doc.fetchedAt)}` : '',
  ].filter(Boolean);
  return items.map((item) => `<span>${escapeHtml(item)}</span>`).join('<span class="dot" aria-hidden="true"></span>');
}

export async function openDocument(ctx, doc, terms = []) {
  await ensureCss(ctx);
  const body = document.createElement('div');
  body.className = 'reader';

  const meta = document.createElement('div');
  meta.className = 'reader-meta';
  meta.innerHTML = buildMeta(doc);
  body.appendChild(meta);

  const tagRow = document.createElement('div');
  tagRow.className = 'reader-tags';
  tagRow.innerHTML = [
    '<span class="badge badge-green">原文未改写</span>',
    doc.sourceType === 'miniProgram' ? '<span class="badge badge-gold">微信小程序来源</span>' : '',
    doc.sourceType === 'manual' ? '<span class="badge badge-plain">手动添加</span>' : '',
    ...(doc.crops || []).map((crop) => `<span class="badge badge-plain">${escapeHtml(crop)}</span>`),
    ...(doc.tags || []).map((tag) => `<span class="badge badge-gold">${escapeHtml(tag)}</span>`),
  ].filter(Boolean).join('');
  body.appendChild(tagRow);

  const article = document.createElement('article');
  article.className = 'reader-article';
  if (!doc.paragraphs?.length) {
    article.innerHTML = '<p class="reader-empty">该来源暂未抓取到正文，请打开来源链接查看原文。</p>';
  } else {
    for (const paragraph of doc.paragraphs) {
      if (paragraph.heading) {
        const heading = document.createElement('h3');
        heading.textContent = paragraph.heading;
        article.appendChild(heading);
      }
      const p = document.createElement('p');
      p.innerHTML = highlightHtml(paragraph.text, terms);
      article.appendChild(p);
    }
  }
  body.appendChild(article);

  const source = document.createElement('div');
  source.className = 'reader-source';
  source.innerHTML = `<div><strong>来源：</strong>${escapeHtml(doc.sourceName || doc.agency || '未标注')}</div><div>${sourceLink(doc)}</div>`;
  body.appendChild(source);

  const voiceText = [doc.title, ...(doc.paragraphs || []).map((p) => `${p.heading || ''}${p.text}`)].join('。');
  ctx.openModal({
    title: doc.title,
    subtitle: '以下为数据库中的原始文本，未做改写或补写',
    body,
    wide: true,
    actions: [
      { label: '朗读全文', className: 'btn-primary', close: false, onClick: () => ctx.speak(voiceText) },
      {
        label: '复制引用',
        className: 'btn-ghost',
        close: false,
        onClick: async () => {
          const citation = `${doc.title}｜${doc.agency || doc.sourceName || ''}｜${formatDate(doc.publishedAt)}｜${sanitizeUrl(doc.url) || '无链接'}`;
          const ok = await copyText(citation);
          ctx.toast(ok ? '引用信息已复制' : '复制失败，请手动选择文本');
        },
      },
      { label: '关闭', className: 'btn-ghost' },
    ],
  });
  ctx.announce(`已打开原文：${doc.title}`);
}

export async function openAlert(ctx, alert, terms = []) {
  await ensureCss(ctx);
  const body = document.createElement('div');
  body.className = 'reader';

  const meta = document.createElement('div');
  meta.className = 'reader-meta';
  meta.innerHTML = [
    alert.org || alert.sourceName || '气象部门',
    alert.region,
    formatDateTime(alert.issuedAt || alert.publishedAt),
  ].filter(Boolean).map((item) => `<span>${escapeHtml(item)}</span>`).join('<span class="dot" aria-hidden="true"></span>');
  body.appendChild(meta);

  const tags = document.createElement('div');
  tags.className = 'reader-tags';
  tags.innerHTML = `<span class="badge badge-red">${escapeHtml(alert.level || '气象')}预警</span><span class="badge badge-plain">${escapeHtml(alert.type || '气象灾害')}</span><span class="badge badge-green">原文照录</span>`;
  body.appendChild(tags);

  const text = document.createElement('div');
  text.className = 'reader-alert-text';
  text.innerHTML = `<h3>预警原文</h3><p>${highlightHtml(alert.text || alert.title, terms)}</p>`;
  body.appendChild(text);

  if (alert.defense) {
    const defense = document.createElement('div');
    defense.className = 'reader-defense';
    defense.innerHTML = `<h3>防御指南（原文）</h3><p>${highlightHtml(alert.defense, terms)}</p>`;
    body.appendChild(defense);
  } else {
    const note = document.createElement('p');
    note.className = 'reader-empty';
    note.textContent = '该条预警的防御指南未抓取到，请打开来源页面查看。';
    body.appendChild(note);
  }

  const source = document.createElement('div');
  source.className = 'reader-source';
  source.innerHTML = `<div><strong>发布：</strong>${escapeHtml(alert.org || '气象部门')}</div><div>${sourceLink({ url: alert.url })}</div>`;
  body.appendChild(source);

  ctx.openModal({
    title: alert.title,
    subtitle: '中央气象台预警原文，未做改写',
    body,
    wide: true,
    actions: [
      { label: '朗读预警', className: 'btn-primary', close: false, onClick: () => ctx.speak(`${alert.title}。${alert.text || ''}。${alert.defense || ''}`) },
      { label: '关闭', className: 'btn-ghost' },
    ],
  });
  ctx.announce(`已打开预警原文：${alert.title}`);
}
