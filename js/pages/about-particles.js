(() => {
  const scene = document.querySelector('.about-hands');
  const photo = scene?.querySelector('img');
  if (!photo) return;

  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const sampler = document.createElement('canvas');
  const sample = sampler.getContext('2d');
  if (!ctx || !sample) return;

  let dots = [];
  let ratio, cell, radius;
  let frame = 0;
  let lastTime = 0;
  let pointer, previous, pulse;
  let visible = true;

  function build() {
    const assemble = !canvas.isConnected && !motion.matches && !document.hidden && visible;
    const { width, height } = scene.getBoundingClientRect();
    if (!width || !height) return;
    ratio = Math.min(Math.max(devicePixelRatio, 2), 3, photo.naturalWidth / width);
    // One particle carries a small patch of the original halftone texture.
    // Set spacing in CSS pixels so Retina screens get more detail, not more particles.
    const spacing = Math.min(2.75, Math.max(1.5, width / 410));
    cell = Math.round(spacing * ratio);
    const w = canvas.width = sampler.width = Math.round(width * ratio);
    const h = canvas.height = sampler.height = Math.round(height * ratio);
    radius = Math.min(86, width * .13);

    // Match object-fit: cover and the 39% vertical anchor without flattening the hands.
    const crop = photo.naturalWidth * height / width;
    sample.imageSmoothingQuality = 'high';
    sample.drawImage(photo, 0, (photo.naturalHeight - crop) * .39, photo.naturalWidth, crop, 0, 0, w, h);
    let texture;
    try {
      texture = sample.getImageData(0, 0, w, h);
    } catch {
      // A browser opening the HTML directly from disk may block pixel reads.
      return;
    }
    dots = [];
    const pixels = texture.data;
    for (let y = 0; y < h; y += cell) {
      for (let x = 0; x < w; x += cell) {
        let peak = 0;
        for (let row = 0; row < cell && y + row < h; row++) {
          for (let col = 0; col < cell && x + col < w; col++) {
            const i = ((y + row) * w + x + col) * 4;
            const edge = !row || !col;
            const light = Math.max(0, (pixels[i] - 24) * (edge ? .64 : 1.1));
            peak = Math.max(peak, light);
            pixels[i + 3] = light ? 255 : 0;
            pixels[i] = pixels[i + 1] = pixels[i + 2] = light;
          }
        }
        if (peak > 18) addDot(x, y);
      }
    }
    sample.putImageData(texture, 0, 0);

    function addDot(x, y) {
      const seed = Math.random();
      const angle = Math.random() * Math.PI * 2;
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      const offset = assemble ? seed ** 8 * radius : 0;
      dots.push({
        x, y,
        dx: ux * offset, dy: uy * offset, vx: 0, vy: 0,
        drift: seed ** 3, ux, uy,
      });
    }
    draw();
    // The original is only a source and fallback. Every visible mark is a particle.
    if (!canvas.isConnected) {
      scene.append(canvas);
      photo.hidden = true;
    }
    if (assemble) start();
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Blit resting particles together, then lift only the moving ones out of the image.
    ctx.drawImage(sampler, 0, 0);
    for (const { x, y, dx, dy } of dots) {
      if (dx || dy) ctx.clearRect(x, y, cell, cell);
    }
    for (const dot of dots) {
      const { x, y, dx, dy, drift } = dot;
      if (!dx && !dy) continue;
      const travel = Math.min(1, (Math.abs(dx) + Math.abs(dy)) / 14);
      const inset = travel * cell * (.15 + drift * .13);
      const size = cell - inset * 2;
      ctx.drawImage(sampler, x, y, cell, cell, x + dx * ratio + inset, y + dy * ratio + inset, size, size);
    }
  }

  // Sweep the whole distance traveled since the last frame, even with a fast mouse.
  function scatter(from, to, reach, force) {
    const sx = to.x - from.x;
    const sy = to.y - from.y;
    const length2 = sx * sx + sy * sy;
    for (const dot of dots) {
      const x = dot.x / ratio - from.x;
      const y = dot.y / ratio - from.y;
      const t = length2 ? Math.min(1, Math.max(0, (x * sx + y * sy) / length2)) : 0;
      const rx = x - t * sx;
      const ry = y - t * sy;
      const distance2 = rx * rx + ry * ry;
      if (distance2 >= reach * reach) continue;
      const distance = Math.sqrt(distance2);
      const strength = force * (1 - distance / reach) ** 2 * (.16 + dot.drift);
      const spread = Math.max(1, distance);
      dot.vx += strength * (rx / spread + dot.ux * .85);
      dot.vy += strength * (ry / spread + dot.uy * .85);
    }
  }

  function animate(now) {
    frame = 0;
    const dt = Math.max(0, Math.min(2, (now - lastTime) / (1000 / 60)));
    lastTime = now;
    if (pointer) {
      const from = previous || pointer;
      const distance = Math.hypot(pointer.x - from.x, pointer.y - from.y);
      // Slow strokes graze the surface. A quick sweep lifts more grains.
      const force = 1.25 * dt + Math.min(3.75 * dt, distance * .35);
      scatter(from, pointer, radius * 1.35, force);
      previous = pointer;
      pointer = null;
    }
    if (pulse) {
      scatter(pulse, pulse, radius * 2.1, radius * .36);
      pulse = null;
    }

    // Let the grains coast farther before the spring pulls them back.
    const damping = Math.pow(.895, dt);
    const spring = .014 * dt;
    let moving = false;
    for (const dot of dots) {
      if (!dot.dx && !dot.dy && !dot.vx && !dot.vy) continue;
      dot.vx = (dot.vx - dot.dx * spring) * damping;
      dot.vy = (dot.vy - dot.dy * spring) * damping;
      dot.dx += dot.vx * dt;
      dot.dy += dot.vy * dt;
      if (Math.abs(dot.dx) + Math.abs(dot.dy) + Math.abs(dot.vx) + Math.abs(dot.vy) < .06) {
        dot.dx = dot.dy = dot.vx = dot.vy = 0;
      } else {
        moving = true;
      }
    }
    draw();
    if (moving) frame = requestAnimationFrame(animate);
  }

  function start() {
    if (frame) return;
    previous = null;
    lastTime = performance.now() - 1000 / 60;
    frame = requestAnimationFrame(animate);
  }

  function interact(event) {
    if (!visible || motion.matches || !dots.length) return;
    const rect = scene.getBoundingClientRect();
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    if (event.type === 'click') pulse = point;
    else pointer = point;
    start();
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    pointer = previous = pulse = null;
    for (const dot of dots) dot.dx = dot.dy = dot.vx = dot.vy = 0;
    draw();
  }

  function init() {
    if (!photo.naturalWidth) return;
    const resize = new ResizeObserver(build);
    resize.observe(scene);
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (!visible) stop();
    }).observe(scene);
    motion.addEventListener('change', stop);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
    });
    scene.addEventListener('pointermove', interact, { passive: true });
    scene.addEventListener('pointerleave', () => { previous = null; });
    scene.addEventListener('click', event => {
      event.stopPropagation();
      interact(event);
    });
  }

  if (photo.complete) init();
  else photo.addEventListener('load', init, { once: true });
})();
