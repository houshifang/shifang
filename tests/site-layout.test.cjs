const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pages, syncHeader } = require('../tools/sync-header.cjs');

const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

test('北京时间按整秒更新，页面隐藏时暂停，恢复时校准', () => {
  const clock = {};
  const events = {};
  const timers = new Map();
  let now = Date.parse('2026-01-01T15:59:59.750Z');
  const context = {
    document: {
      readyState: 'loading',
      addEventListener(name, fn) { events[name] = fn; },
    },
    window: { addEventListener(name, fn) { events[name] = fn; } },
    Date: class extends Date { constructor() { super(now); } },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(read('js/pages/home.js'), context);
  context.initBeijingClock(clock);
  assert.equal(clock.textContent, '23:59:59');
  assert.deepEqual([...timers.values()], [250]);
  context.document.hidden = true;
  events.visibilitychange();
  assert.equal(timers.size, 0);
  now += 1250;
  context.document.hidden = false;
  events.visibilitychange();
  events.pageshow();
  assert.equal(clock.textContent, '00:00:01');
  assert.deepEqual([...timers.values()], [1000]);
});

test('正式页面的静态导航与模板一致，并标明当前栏目', () => {
  for (const page of pages) {
    const html = read(page);
    assert.ok(syncHeader(page, html) === html, `${page} 请运行 node tools/sync-header.cjs`);
    const header = html.match(/<header class="header">.*?<\/header>/s)[0];
    assert.equal(header.match(/aria-current="page"/g)?.length, 1, page);
    assert.doesNotMatch(header, /{{/);
    const nav = header.match(/<nav class="nav".*?<\/nav>/s)[0];
    const links = [...nav.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    assert.deepEqual(links.map(link => link[2]), ['作品', '资源', '探索', '手记', '关于我', '联系']);
    assert.equal(links[0][1], page === 'index.html' ? '#work' : 'index.html#work');
    assert.equal(links[2][1], 'design-challenge.html');
    assert.equal(links[5][1], 'about.html#contact');
    assert.match(header, /href="https:\/\/x\.com\/faaaannng"/);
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
