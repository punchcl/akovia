// Translations. The Thai text in the templates and messages is itself the lookup key, with {0}, {1}...
// where values go, so templates stay plain Thai. Each template is translated once per language when it is
// first used. A missing entry falls back to English, then Thai. test/i18n.test.js lists anything missing.
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');

const LANGS = { th: 'ไทย', en: 'English', zh: '简体中文', ja: '日本語', es: 'Español' };
const LOCALES = { th: 'th-TH', en: 'en-GB', zh: 'zh-CN', ja: 'ja-JP', es: 'es-ES' };
const HTML_LANG = { zh: 'zh-Hans' };
const dict = Object.fromEntries(Object.keys(LANGS).filter((l) => l !== 'th').map((l) => [l, require(`./locales/${l}.json`)]));
const THAI = /[\u0E01-\u0E3E\u0E40-\u0E5B]/; // everything Thai except the baht sign

const lookup = (lang, key) => (lang === 'th' ? key : dict[lang][key] ?? dict.en[key] ?? key);
const fill = (text, args) => text.replace(/\{(\d)\}/g, (_, i) => args[i] ?? '');

// t('...{0}...', value) or t(userError). Values that are themselves known texts are translated too.
const translator = (lang) => function t(key, ...args) {
  if (key instanceof Error) return t(key.key, ...key.args);
  return fill(lookup(lang, String(key)), args.map((a) => (typeof a === 'string' ? lookup(lang, a) : a)));
};

function pickLanguage(cookie, header) {
  if (Object.hasOwn(LANGS, cookie || '')) return cookie;
  if (!header) return 'th';
  for (const part of header.split(',')) {
    const code = part.trim().slice(0, 2).toLowerCase();
    if (Object.hasOwn(LANGS, code)) return code;
  }
  return 'en';
}

// Rewrites a template's Thai through tr(key).
function translateTemplate(source, tr) {
  const tags = [];
  const hold = (s) => { tags.push(s); return `\uE000${tags.length - 1}\uE001`; };
  const isOutput = (i) => tags[i].startsWith('<%=');
  // 1. Thai string literals inside <% %>, including `...${x}...`
  let html = source.replace(/<%[\s\S]*?%>/g, (tag) => hold(tag.replace(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g, (whole, a, b, c) => {
    const text = a ?? b ?? c;
    if (!THAI.test(text)) return whole;
    const values = [];
    const key = c === undefined ? text : text.replace(/\$\{([^}]*)\}/g, (v) => { values.push(v); return `{${values.length - 1}}`; });
    return '`' + fill(tr(key).replace(/[`\\]/g, '\\$&'), values) + '`';
  })));
  // 2. Text and attributes. Values printed inside a sentence become {0}, {1}...
  const message = (raw) => {
    if (!THAI.test(raw)) return raw;
    const values = [];
    const [, before, body, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
    const key = body.replace(/\s+/g, ' ').replace(/\uE000\d+\uE001/g, (v) => { values.push(v); return `{${values.length - 1}}`; });
    return before + fill(tr(key), values) + after;
  };
  const text = (raw) => raw.split(/(\uE000\d+\uE001)/).reduce((parts, p) => { // control tags end a sentence
    const m = /^\uE000(\d+)\uE001$/.exec(p);
    if (m && !isOutput(m[1])) parts.push(p, '');
    else parts[parts.length - 1] += p;
    return parts;
  }, ['']).map(message).join('');
  html = html.split(/(<\/?[a-zA-Z!][^>]*>)/).map((p, i) => (i % 2 ? p.replace(/="([^"]*)"/g, (_, v) => `="${text(v)}"`) : text(p))).join('');
  return html.replace(/\uE000(\d+)\uE001/g, (_, i) => tags[i]);
}

const VIEWS = path.join(__dirname, '..', 'views');
const compiled = new Map();
function render(view, lang, locals) {
  const id = `${lang}:${view}`;
  let fn = compiled.get(id);
  if (!fn) {
    const file = path.join(VIEWS, view + '.ejs');
    fn = ejs.compile(translateTemplate(fs.readFileSync(file, 'utf8'), (k) => lookup(lang, k)).replaceAll('<%- include(', '<%- partial('), { filename: file });
    if (process.env.NODE_ENV === 'production') compiled.set(id, fn);
  }
  const all = { ...locals };
  all.partial = (name, extra) => render(path.join(path.dirname(view), name), lang, { ...all, ...extra });
  return fn(all);
}

module.exports = { LANGS, LOCALES, HTML_LANG, THAI, dict, translator, pickLanguage, translateTemplate, render };
