(() => {
  const header = document.querySelector('.header');
  if (!header) return;

  const workLink = header.querySelector('.nav a[href="#work"]');
  const homeLink = header.querySelector('.header-logo a[href="#top"]');
  const work = workLink && document.getElementById('work');
  const contact = document.getElementById('contact');
  const contactLink = header.querySelector('.nav a[href="about#contact"]');
  const aboutLink = header.querySelector('.nav a[href="about"]');
  let scheduled = false;
  const updateHeader = () => {
    header.classList.toggle('is-scrolled', window.scrollY > 80);
    if (work) {
      const inWork = work.getBoundingClientRect().top <= header.offsetHeight + 1;
      if (homeLink) {
        if (inWork) homeLink.removeAttribute('aria-current');
        else homeLink.setAttribute('aria-current', 'page');
      }
      if (inWork) workLink.setAttribute('aria-current', 'location');
      else workLink.removeAttribute('aria-current');
    }
    if (contact && contactLink && aboutLink) {
      const { top, bottom } = contact.getBoundingClientRect();
      const inContact = top <= window.innerHeight / 2 || bottom <= window.innerHeight;
      if (inContact !== contactLink.hasAttribute('aria-current')) {
        const active = inContact ? contactLink : aboutLink;
        const previous = inContact ? aboutLink : contactLink;
        previous.removeAttribute('aria-current');
        active.setAttribute('aria-current', inContact ? 'location' : 'page');
      }
    }
    scheduled = false;
  };
  window.addEventListener('scroll', () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(updateHeader);
  }, { passive: true });
  window.addEventListener('pageshow', updateHeader);
  if (work || contact) window.addEventListener('resize', updateHeader);
  updateHeader();
})();

// 仅加载 Lenis 的页面启用平滑滚动。资源筛选后可主动更新滚动范围。
(() => {
  if (!window.Lenis) return;
  const smooth = window.matchMedia('(pointer: fine) and (prefers-reduced-motion: no-preference)');
  const ticker = window.gsap?.ticker;
  let lenis;
  const tick = seconds => lenis.raf(seconds * 1000);

  function updateScroll() {
    if (smooth.matches === Boolean(lenis)) return;
    if (!smooth.matches) {
      ticker?.remove(tick);
      lenis.destroy();
      lenis = null;
      return;
    }

    lenis = new window.Lenis({
      lerp: document.querySelector('.quality-article, .notes-list') ? 0.15 : 0.1,
      wheelMultiplier: 0.85,
      touchMultiplier: 1,
      smoothWheel: true,
      autoRaf: !ticker,
    });
    if (ticker) {
      ticker.add(tick);
      ticker.lagSmoothing(0);
    }
  }

  window.siteScroll = { resize: () => lenis?.resize() };
  smooth.addEventListener('change', updateScroll);
  updateScroll();
})();
