// ==================== 站台設定：聯絡方式與贊助版位 ====================
// 只要改這個檔案：主頁、觀戰頁、隱私權政策頁都會讀這裡。
window.PICKLE_SITE = {
  // 聯絡信箱：隱私權政策的「聯絡我們」與「成為贊助商」都會用到。
  // 留空時，贊助邀請不會顯示，隱私權政策會提示尚未設定。
  contactEmail: '',

  // 贊助商清單。空陣列時顯示「成為贊助商」邀請卡（需要 contactEmail）。
  // 範例：
  // { name: 'XX 匹克球館', tagline: '台北大安・平日早鳥 8 折', url: 'https://example.com', logo: 'images/sponsor-xx.png' }
  sponsors: []
};

(function () {
  const site = window.PICKLE_SITE;

  const css = `
    .pf-sponsor { max-width: 720px; margin: 0 auto; padding: 0 16px 8px; font-family: inherit; }
    .pf-sponsor-label { font-size: 10px; font-weight: 800; letter-spacing: .12em; color: var(--muted, #94a3b8); text-align: center; margin-bottom: 6px; }
    .pf-sponsor-list { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
    .pf-sponsor-card { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border: 1px solid var(--line, #e2e8f0); border-radius: 14px; background: var(--card, #ffffff); color: var(--text, #0f172a); text-decoration: none; min-width: 0; max-width: 100%; }
    .pf-sponsor-card:active { opacity: .7; }
    .pf-sponsor-card img { width: 36px; height: 36px; border-radius: 8px; object-fit: contain; flex-shrink: 0; }
    .pf-sponsor-name { font-size: 13px; font-weight: 800; }
    .pf-sponsor-tag { font-size: 11px; font-weight: 600; color: var(--muted, #64748b); margin-top: 1px; }
    .pf-sponsor-invite { border-style: dashed; justify-content: center; text-align: center; }
  `;

  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') e.className = v; else e.setAttribute(k, v);
    });
    kids.forEach(k => { if (k != null) e.append(k.nodeType ? k : document.createTextNode(String(k))); });
    return e;
  }

  // 只接受 http(s) 連結，避免設定檔誤填 javascript: 之類的網址
  const safeUrl = u => (/^https?:\/\//i.test(u || '') ? u : null);

  function sponsorCard(s) {
    const url = safeUrl(s.url);
    const card = el(url ? 'a' : 'div', url ? { class: 'pf-sponsor-card', href: url, target: '_blank', rel: 'noopener sponsored' } : { class: 'pf-sponsor-card' });
    if (s.logo) card.append(el('img', { src: s.logo, alt: '' }));
    card.append(el('div', {}, el('div', { class: 'pf-sponsor-name' }, s.name || ''), s.tagline ? el('div', { class: 'pf-sponsor-tag' }, s.tagline) : null));
    return card;
  }

  function renderSponsors(slot) {
    const sponsors = (site.sponsors || []).filter(s => s && s.name);
    let list;
    if (sponsors.length) {
      list = el('div', { class: 'pf-sponsor-list' }, ...sponsors.map(sponsorCard));
    } else if (site.contactEmail) {
      const href = 'mailto:' + site.contactEmail + '?subject=' + encodeURIComponent('匹克球輪轉競賽：贊助洽詢');
      list = el('div', { class: 'pf-sponsor-list' },
        el('a', { class: 'pf-sponsor-card pf-sponsor-invite', href },
          el('div', {}, el('div', { class: 'pf-sponsor-name' }, '在這裡曝光你的球館或品牌'), el('div', { class: 'pf-sponsor-tag' }, '成為贊助商，聯絡我們 →'))));
    } else {
      slot.hidden = true;
      return;
    }
    slot.replaceChildren(el('div', { class: 'pf-sponsor-label' }, sponsors.length ? '贊助夥伴' : 'SPONSOR'), list);
    slot.classList.add('pf-sponsor');
    slot.hidden = false;
  }

  function renderContacts() {
    document.querySelectorAll('[data-pf-contact]').forEach(node => {
      if (site.contactEmail) {
        node.replaceChildren(el('a', { href: 'mailto:' + site.contactEmail }, site.contactEmail));
      } else {
        node.textContent = '（站長尚未設定聯絡信箱）';
      }
    });
  }

  function init() {
    const slots = document.querySelectorAll('[data-pf-sponsor]');
    if (slots.length) {
      document.head.append(el('style', {}, css));
      slots.forEach(renderSponsors);
    }
    renderContacts();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
