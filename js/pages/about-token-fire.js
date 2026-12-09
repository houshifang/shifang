const zone = document.querySelector('#token-activity .about-token-fire-zone');
const cover = zone.querySelector('.about-token-fire-cover');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const hover = matchMedia('(any-hover: hover)');

let burn;
let loading = false;
let finished = false;
let entry;

function canBurn() {
  return hover.matches && !reducedMotion.matches && !finished;
}

function finish() {
  finished = true;
  entry = undefined;
  burn?.dispose();
  burn = undefined;
  cover.hidden = true;
}

function updateCover() {
  if (!canBurn() && (burn || loading)) finish();
  cover.hidden = !canBurn();
}

updateCover();
reducedMotion.addEventListener('change', updateCover);
hover.addEventListener('change', updateCover);

zone.addEventListener('pointerleave', () => {
  entry = undefined;
});

zone.addEventListener('pointerdown', (event) => {
  if (event.pointerType === 'touch' && !burn) finish();
}, { passive: true });

zone.addEventListener('pointerenter', async (event) => {
  if (event.pointerType === 'touch' || !canBurn()) return;
  entry = { x: event.clientX, y: event.clientY };
  if (burn) {
    burn.ignite(entry);
    return;
  }
  if (loading) return;

  loading = true;
  try {
    const { createTokenFire } = await import('./about-token-fire-effect.js');
    if (!canBurn()) return;
    const effect = await createTokenFire(zone, cover, finish);
    if (!canBurn()) {
      effect.dispose();
      return;
    }
    burn = effect;
    if (entry) burn.ignite(entry);
  } catch (error) {
    console.warn('Token activity fire could not start.', error);
    finish();
  } finally {
    loading = false;
  }
});
