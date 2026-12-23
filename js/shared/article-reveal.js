document.addEventListener('DOMContentLoaded', () => {
  const article = document.querySelector('.quality-main');
  if (article) {
    window.initArticleReveal?.(article, [
      '.quality-showcase',
      '.quality-section > *',
      '.quality-article > .quality-final-image',
    ].join(', '));
  }

  const intro = document.querySelector('.quality-hero, [data-article-intro]');
  if (!intro || !window.gsap || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  gsap.from(intro.children, {
    y: 28,
    autoAlpha: 0,
    duration: 0.85,
    ease: 'power3.out',
    stagger: 0.08,
  });
});
