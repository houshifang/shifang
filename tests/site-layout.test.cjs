const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const sections = {
  'index.html': 'home',
  'resources.html': 'resources',
  'notes.html': 'notes',
  'about.html': 'about',
  'design-challenge.html': 'explore',
  'culture-stickers.html': 'work',
  'trust-conversion.html': 'work',
  'ai-design-evolution.html': 'work',
};
const pages = Object.keys(sections);

const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

test('首页动效所需的标题与作品入口存在', () => {
  const html = read('index.html');
  assert.match(html, /class="hero-section"/);
  assert.match(html, /class="title-letter"/);
  assert.match(html, /class="dot"/);
  assert.match(html, /class="scroll-link" href="#work"/);
  assert.match(html, /id="work"/);
});

test('正式页面通过公共组件渲染导航并标明当前栏目', () => {
  let Header;
  vm.runInNewContext(read('js/shared/site-header.js'), {
    HTMLElement: class {},
    customElements: { define(tag, ctor) { assert.equal(tag, 'site-header'); Header = ctor; } },
  });
  for (const page of pages) {
    const html = read(page);
    assert.equal(html.match(/<site-header /g)?.length, 1, page);
    assert.doesNotMatch(html, /<header class="header">/);
    assert.ok(html.includes(`<site-header section="${sections[page]}">`), page);
    assert.ok(html.includes('js/shared/site-header.js'));
    assert.ok(html.indexOf('js/shared/site-header.js') < html.indexOf('js/shared/site-nav.js'));
    const component = new Header();
    component.getAttribute = () => sections[page];
    component.connectedCallback();
    const header = component.innerHTML;
    assert.equal(header.match(/aria-current="page"/g)?.length, 1, page);
    assert.ok(header.includes('class="retro-link" href="https://fangg.netlify.app/"'));
    assert.ok(header.includes('玩玩我的电脑 ↗'));
    const links = [...header.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    assert.deepEqual(links.map(link => link[2]), ['仕方', '项目', '资源', '探索', '手记', '关于我', '联系我']);
    assert.equal(links[0][1], page === 'index.html' ? '#top' : './');
    assert.equal(links[1][1], page === 'index.html' ? '#work' : './#work');
    assert.equal(links[3][1], 'design-challenge');
    assert.equal(links[6][1], 'about#contact');
    for (const [, href] of links) assert.doesNotMatch(href, /\.html/);
    assert.doesNotMatch(html, /href="(?:\.\/)?[\w-]+\.html/);
    const active = ['home', 'work', 'resources', 'explore', 'notes', 'about'].indexOf(sections[page]);
    assert.match(links[active][0], /aria-current="page"/);
  }
});

test('导航的联系入口落在包含邮箱和电话的联系区', () => {
  const section = read('about.html').match(/<section[^>]+id="contact"[^>]*>(.*?)<\/section>/s);
  assert.ok(section);
  assert.match(section[1], /href="mailto:/);
  assert.match(section[1], /href="tel:/);
});

test('公共资源按依赖顺序加载，作品页面不依赖手记脚本', () => {
  for (const page of pages) {
    const html = read(page);
    const assets = [...html.matchAll(/(?:src|href)="\.\/((?:js|css|assets\/vendor)\/[^"?]+)/g)].map(m => m[1]);
    for (const asset of assets) assert.ok(fs.existsSync(path.join(__dirname, '..', asset)), page + ' ' + asset);
    assert.deepEqual(assets.filter(a => a.endsWith('.css')).slice(0, 2), ['css/tokens.css', 'css/base.css'], page);
    assert.equal(assets.includes('js/pages/notes.js'), page === 'notes.html', page);
    if (html.includes('class="quality-main"') || html.includes('class="sticker-case"')) {
      assert.ok(assets.includes('js/shared/article-reveal.js'), page);
    }
    const lenis = assets.indexOf('assets/vendor/lenis.min.js');
    const nav = assets.indexOf('js/shared/site-nav.js');
    if (page === 'design-challenge.html') {
      assert.equal(lenis, -1);
    } else {
      assert.ok(lenis >= 0 && nav > lenis, page);
      assert.equal(assets.lastIndexOf('js/shared/site-nav.js'), nav, page);
    }
  }
});

test('切换减少动态效果后释放平滑滚动，恢复时只有一个动画回调', () => {
  const ticks = new Set();
  const media = { matches: false, addEventListener(_, fn) { this.update = fn; } };
  let created = 0;
  let destroyed = 0;
  let resized = 0;
  const window = {
    matchMedia(query) {
      assert.match(query, /prefers-reduced-motion: no-preference/);
      assert.match(query, /pointer: fine/);
      return media;
    },
    gsap: { ticker: { add: fn => ticks.add(fn), remove: fn => ticks.delete(fn), lagSmoothing() {} } },
    Lenis: class {
      constructor(options) { created++; assert.equal(options.autoRaf, false); }
      destroy() { destroyed++; }
      resize() { resized++; }
    },
  };
  vm.runInNewContext(read('js/shared/site-nav.js'), { window, document: { querySelector: () => null } });
  assert.equal(created, 0);
  for (let i = 1; i <= 2; i++) {
    media.matches = true;
    media.update();
    media.update();
    assert.equal(created, i);
    assert.equal(ticks.size, 1);
    window.siteScroll.resize();
    media.matches = false;
    media.update();
    window.siteScroll.resize();
    assert.equal(resized, i);
    assert.equal(destroyed, i);
    assert.equal(ticks.size, 0);
  }
});
