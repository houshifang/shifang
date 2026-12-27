class SiteHeader extends HTMLElement {
  connectedCallback() {
    const section = this.getAttribute('section');
    const home = section === 'home';
    const links = [
      ['work', home ? '#work' : './#work', '项目'],
      ['resources', 'resources', '资源'],
      ['explore', 'design-challenge', '探索'],
      ['notes', 'notes', '手记'],
      ['about', 'about', '关于我'],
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
          <div class="nav-actions">
            <a href="about#contact"${current('contact')}>联系我</a>
            <a class="retro-link" href="https://fangg.netlify.app/" target="_blank" rel="noopener noreferrer" aria-label="玩玩我的电脑 ↗">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true">
                <path d="M4 2h16v1h1v13h-1v1H4v-1H3V3h1zM2 18h20v4H2z"/>
                <path fill="#161616" d="M5 4h14v10H5zM13 19h6v1h-6z"/>
                <path class="retro-sky" d="M6 5h12v8H6z"/>
                <path class="retro-hills" d="M6 11h2v-1h2V9h3v1h2v1h3v2H6z"/>
                <path fill="#161616" d="M9 7h1v2H9zM14 7h1v2h-1zM9 10h1v1H9zM14 10h1v1h-1zM10 11h4v1h-4z"/>
                <path class="retro-light" fill="#161616" d="M4 19h2v2H4z"/>
              </svg>
              <span aria-hidden="true">玩玩我的电脑 ↗</span>
            </a>
          </div>
        </nav>
      </header>`;
  }
}

customElements.define('site-header', SiteHeader);
