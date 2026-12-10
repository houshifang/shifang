const zone = document.querySelector('#token-activity .about-token-fire-zone');
const cover = zone.querySelector('.about-token-fire-cover');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

if ('IntersectionObserver' in window) {
  const visibleThreshold = 0.6;
  let visible = false;
  let loading = false;
  let finished = false;
  let burn;

  const observer = new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1];
    visible = entry.isIntersecting && entry.intersectionRatio >= visibleThreshold;
    start();
  }, { threshold: visibleThreshold });

  function finish() {
    finished = true;
    observer.disconnect();
    burn?.dispose();
    burn = undefined;
    cover.hidden = true;
  }

  function canStart() {
    return visible && !document.hidden && !reducedMotion.matches && !finished;
  }

  async function start() {
    if (loading || !canStart()) return;
    if (!burn) {
      loading = true;
      try {
        const { createTokenFire } = await import('./about-token-fire-effect.js?v=93dfd8c2');
        if (finished || reducedMotion.matches) return;
        const effect = await createTokenFire(zone, cover, finish);
        if (finished || reducedMotion.matches) {
          effect.dispose();
          return;
        }
        burn = effect;
      } catch (error) {
        console.warn('Token activity fire could not start.', error);
        finish();
        return;
      } finally {
        loading = false;
      }
    }
    if (!canStart()) return;
    observer.disconnect();
    visible = false;
    burn.ignite();
  }

  function updateMotionPreference() {
    if (finished) return;
    if (reducedMotion.matches) {
      if (burn || loading) {
        finish();
        return;
      }
      visible = false;
      observer.disconnect();
      cover.hidden = true;
      return;
    }
    cover.hidden = false;
    observer.observe(zone);
  }

  updateMotionPreference();
  reducedMotion.addEventListener('change', updateMotionPreference);
  document.addEventListener('visibilitychange', start);
}
