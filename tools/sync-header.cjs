const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const template = fs.readFileSync(path.join(__dirname, 'site-header.html'), 'utf8').trim();
// 只同步正式页。作品详情归入作品，设计画廊归入探索。
const sections = {
  'index.html': '#top',
  'about.html': 'about.html',
  'notes.html': 'notes.html',
  'resources.html': 'resources.html',
  'ai-design-evolution.html': 'index.html#work',
  'trust-conversion.html': 'index.html#work',
  'culture-stickers.html': 'index.html#work',
  'design-challenge.html': 'design-challenge.html',
};

function renderHeader(page) {
  const home = page === 'index.html';
  const current = `href="${sections[page]}"`;
  const html = template
    .replace('{{home}}', home ? '#top' : 'index.html')
    .replace('{{work}}', home ? '#work' : 'index.html#work');
  if (!html.includes(current)) throw new Error(`${page} 的导航缺少 ${current}`);
  return html.replace(current, current + ' aria-current="page"');
}

function syncHeader(page, html) {
  const block = /^([ \t]*)<header class="header">.*?<\/header>/gms;
  if (html.match(block)?.length !== 1) throw new Error(`${page} 应有一个站点页头`);
  return html.replace(block, (_, indent) => renderHeader(page).replace(/^/gm, indent));
}

if (require.main === module) {
  for (const page of Object.keys(sections)) {
    const file = path.join(root, page);
    const html = fs.readFileSync(file, 'utf8');
    const updated = syncHeader(page, html);
    if (updated === html) continue;
    fs.writeFileSync(file, updated);
    console.log('已同步', page);
  }
}

module.exports = { pages: Object.keys(sections), syncHeader };
