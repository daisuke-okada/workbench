/**
 * モックアップに差し込むスクリプト。wb の画面から { wb: "pick" } を受け取ると、
 * 次にクリックした要素の説明を親へ送り返す(そのクリックはモックアップには届かない)。
 */
export const PICK_SCRIPT = `
(() => {
  let picking = false;
  let from = null;
  let hovered = null;
  const mark = (el) => {
    if (hovered) hovered.style.outline = hovered.dataset.wbOutline || '';
    hovered = el;
    if (el) { el.dataset.wbOutline = el.style.outline; el.style.outline = '2px solid #e0533d'; }
  };
  const describe = (el) => {
    const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('alt') || '')
      .replace(/\\s+/g, ' ').trim();
    const short = text.length > 50 ? text.slice(0, 50) + '…' : text;
    return short ? '「' + short + '」' : '<' + el.tagName.toLowerCase() + '>';
  };
  const stop = () => { picking = false; mark(null); document.documentElement.style.cursor = ''; };
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || typeof e.data.wb !== 'string') return;
    if (e.data.wb === 'pick') { picking = true; from = e.origin; document.documentElement.style.cursor = 'crosshair'; }
    if (e.data.wb === 'cancel') stop();
  });
  addEventListener('mouseover', (e) => { if (picking) mark(e.target); }, true);
  addEventListener('click', (e) => {
    if (!picking) return;
    e.preventDefault();
    e.stopPropagation();
    const file = decodeURIComponent(location.pathname.split('/').slice(3).join('/'));
    parent.postMessage({ wb: 'picked', target: describe(e.target), file }, from);
    stop();
  }, true);
})();
`;
