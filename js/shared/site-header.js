class SiteHeader extends HTMLElement {
  connectedCallback() {
    const section = this.getAttribute('section');
    const home = section === 'home';
    const links = [
      ['work', home ? '#work' : './#work', '作品'],
      ['resources', 'resources', '资源'],
      ['explore', 'design-challenge', '探索'],
      ['notes', 'notes', '手记'],
      ['about', 'about', '关于我'],
      ['contact', 'about#contact', '联系我'],
    ];
    const current = key => section === key ? ' aria-current="page"' : '';
    this.innerHTML = `
      <header class="header">
        <div class="header-logo">
          <a href="${home ? '#top' : './'}" aria-label="仕方 FANG 首页"${current('home')}>仕方</a>
        </div>
        <nav class="nav" aria-label="主导航">
          ${links.map(([key, href, label]) =>
            `<a href="${href}"${current(key)}>${label}</a>`
          ).join('')}
        </nav>
      </header>`;
  }
}

customElements.define('site-header', SiteHeader);
