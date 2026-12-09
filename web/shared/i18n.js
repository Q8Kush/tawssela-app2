// English mode (🌎). The apps are written in Arabic; when the user picks English, this module loads the dictionary
// (/shared/i18n-en.json, built by scripts/i18n_extract.py) and translates the page as it renders: text nodes and the
// placeholder / title / aria-label / alt attributes. Exact phrases first; otherwise each Arabic run inside a text
// (e.g. around a number or a name) is matched piece by piece, longest first. Names typed by users stay as they are.
export const LANG = document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'ar';
export const isEn = LANG === 'en';

const AR = /[؀-ۿ]/;
const NEEDS = /[؀-ۿ←→]/;
const done = new WeakMap(), doneAttr = new WeakMap(); // node -> text we wrote, so our own edits are not translated twice
const FLIP = (s) => s.replace(/[←→]/g, (c) => (c === '←' ? '→' : '←'));
const RUN = /[\u0621-\u064A][\u0621-\u065F\u0670\s\u0640]*[\u0621-\u064A]|[\u0621-\u064A]/g; // Arabic letters only: punctuation (، ؛ ؟) splits runs
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-label'];
const PUNCT = [[/،/g, ','], [/؛/g, ';'], [/؟/g, '?'], [/«/g, '“'], [/»/g, '”'], [/٪/g, '%']];
let dict = null, maxWords = 1;
const norm = (s) => s.replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/\s+/g, ' ').trim();

function translateRun(run) {
  const n = norm(run);
  if (dict.has(n)) return dict.get(n);
  // Greedy: longest known sequence of words from the left. A run with unknown words is usually a name or user text
  // (a store, a dish, an address), so it stays in Arabic unless it is a long sentence that is almost all known words.
  const w = n.split(' ');
  const out = [];
  let unknown = 0;
  for (let i = 0; i < w.length;) {
    let hit = null, len = 0;
    for (let k = Math.min(maxWords, w.length - i); k > 0; k--) {
      const p = w.slice(i, i + k).join(' ');
      if (dict.has(p)) { hit = dict.get(p); len = k; break; }
    }
    if (hit !== null) { out.push(hit); i += len; } else { out.push(w[i]); i += 1; unknown += 1; }
  }
  if (unknown && !(w.length >= 5 && unknown / w.length <= 0.2)) return run;
  return out.join(' ');
}
export function tr(text) {
  if (!dict || !text) return text;
  if (!AR.test(text)) return FLIP(text);
  const lead = text.match(/^\s*/)[0], trail = text.match(/\s*$/)[0];
  text = text.replace(/ج\.س/g, 'SDG').replace(/ر\.س/g, 'SAR').replace(/د\.إ/g, 'AED').replace(/ر\.ق/g, 'QAR').replace(/د\.ك/g, 'KWD').replace(/ر\.ع/g, 'OMR').replace(/د\.ب/g, 'BHD').replace(/[\u064B-\u065F\u0670]/g, '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660));
  const whole = norm(text);
  let s = dict.has(whole) ? dict.get(whole) : text.trim().replace(RUN, (r) => translateRun(r));
  for (const [re, to] of PUNCT) s = s.replace(re, to);
  s = FLIP(s);
  return lead + s + trail;
}
function setAttr(el, a, v) {
  if (!v || !AR.test(v)) return;
  const mine = doneAttr.get(el) || {};
  if (mine[a] === v) return;
  const t = tr(v); mine[a] = t; doneAttr.set(el, mine);
  if (t !== v) el.setAttribute(a, t); // never re-set an unchanged value: that would loop through the observer
}
function doText(node) {
  const p = node.parentNode;
  if (p && (p.nodeName === 'TEXTAREA' || p.nodeName === 'SCRIPT' || p.nodeName === 'STYLE' || p.closest?.('[data-no-tr]'))) return;
  const t = node.nodeValue;
  if (!NEEDS.test(t) || done.get(node) === t) return;
  const v = tr(t); done.set(node, v);
  if (v !== t) node.nodeValue = v;
}
function walk(root) {
  if (root.nodeType === 3) { doText(root); return; }
  if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
  if (root.nodeType === 1) {
    const tag = root.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || root.isContentEditable || root.closest?.('[data-no-tr]')) return;
    for (const a of ATTRS) { const v = root.getAttribute(a); setAttr(root, a, v); }
    if (tag === 'INPUT' && /^(button|submit)$/i.test(root.type) && AR.test(root.value)) root.value = tr(root.value);
    if (tag === 'TEXTAREA') return;
  }
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n.nodeType === 1 && (n.tagName === 'SCRIPT' || n.tagName === 'STYLE' || n.hasAttribute('data-no-tr'))) || (n.nodeType === 3 && n.parentNode?.nodeName === 'TEXTAREA') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  let n = tw.nextNode();
  while (n) {
    if (n.nodeType === 3) doText(n);
    else { for (const a of ATTRS) { const v = n.getAttribute(a); setAttr(n, a, v); } if (n.tagName === 'INPUT' && /^(button|submit)$/i.test(n.type) && AR.test(n.value)) n.value = tr(n.value); }
    n = tw.nextNode();
  }
}

async function start() {
  try {
    const res = await fetch('/shared/i18n-en.json', { cache: 'force-cache' });
    const obj = await res.json();
    dict = new Map();
    for (const [k, v] of Object.entries(obj)) { const nk = norm(k); dict.set(nk, v); maxWords = Math.max(maxWords, nk.split(' ').length); }
  } catch { dict = null; }
  document.documentElement.classList.remove('i18n-loading');
  if (!dict) return;
  walk(document.body || document.documentElement);
  if (AR.test(document.title)) document.title = tr(document.title);
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'characterData') doText(m.target);
      else if (m.type === 'attributes') { setAttr(m.target, m.attributeName, m.target.getAttribute(m.attributeName)); }
      else for (const node of m.addedNodes) walk(node);
    }
    if (AR.test(document.title)) document.title = tr(document.title);
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
if (isEn) start();
