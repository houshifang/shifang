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

  // Masks follow the silhouettes in the 2560 × 1086 source, not the cropped viewport.
  // The seam bends between the index fingers, then clears the left middle finger.
  const seam = 'M1240 378 L1240 406 Q1250 419 1238 437 L1300 500';
  const hands = [
    {
      outline: new Path2D(seam + ' V830 L720 1086 H0 V850 L440 680 975 375 Z'),
      wrist: [500, 762], reach: [-166, 32], angle: 2.6, delay: 0,
    },
    {
      outline: new Path2D(seam + ' V740 H1680 L2130 485 2560 400 V0 H2440 L2030 160 1400 235 Z'),
      wrist: [2070, 292], reach: [126, -18], angle: 2.1, delay: 230,
    },
  ];
  const background = {};
  const layers = [background, ...hands];
  const contactTime = 3600;
  const glowDuration = 820;
  const contact = { x: 1254, y: 420 };
  let entranceStart = null;
  let sparkPatch, glowStart = null;
  let sourceScale, cropTop;
  let dots = [];
  let ratio, cell, radius;
  let frame = 0;
  let lastTime = 0;
  let pointer, previous, pulse;
  let visible = true;

  function prepareLayers(w, h) {
    const outside = new Path2D();
    outside.rect(0, 0, w, h);
    const crop = new DOMMatrix().scale(sourceScale).translate(0, -cropTop);
    for (const hand of hands) {
      hand.mask = new Path2D();
      hand.mask.addPath(hand.outline, crop);
      outside.addPath(hand.mask);
    }
    background.mask = outside;
    for (const layer of layers) {
      layer.dots = [];
      layer.pose = new DOMMatrix();
    }
  }

  function ease(start, end, time) {
    const t = Math.max(0, Math.min(1, (time - start) / (end - start)));
    return t * t * (3 - 2 * t);
  }

  function poseHands(elapsed) {
    for (const hand of hands) {
      const { wrist, reach, angle, delay } = hand;
      // Lead with the arm. The wrist finishes its small turn just as the tips meet.
      const distance = 1 - ease(140 + delay, contactTime, elapsed);
      const turn = 1 - ease(590 + delay, contactTime, elapsed);
      const x = wrist[0] * sourceScale;
      const y = (wrist[1] - cropTop) * sourceScale;
      hand.pose = new DOMMatrix()
        .translateSelf(x + reach[0] * sourceScale * distance, y + reach[1] * sourceScale * distance)
        .rotateSelf(angle * turn)
        .translateSelf(-x, -y);
    }
  }

  // Offsets from the contact point in source pixels. Stagger the dots along the
  // lit edge, then thin them out as the fingertip curves into shadow.
  const fingertip = [
    [18, -29, 2.2], [15, -26, 1.8], [12, -23, 2.1], [9, -20, 1.8],
    [6, -17, 1.6], [3, -14, 1.9], [0, -11, 1.5], [-3, -8, 1.6],
    [-5.5, -4.5, 1.3], [-7.5, -.5, 1.5], [-7, 3.5, 1.2], [-3.5, 6, 1.4],
    [1, 7.5, 1.25], [6, 8, 1.5], [11, 8.5, 1.1], [16, 8, 1.5], [21, 8, 1.4],
    [18, -23, 1.25], [12, -17, 1.5], [6, -11, 1.15], [0, -5, 1.15],
    [12, -11, .85], [5, 2, .9], [16, 2, 1.1],
  ];

  // Remove the baked-in spark from the shared texture until the fingertips meet.
  function hideSpark() {
    const x = contact.x * sourceScale;
    const y = (contact.y - cropTop) * sourceScale;
    const r = Math.ceil(56 * sourceScale) + 1;
    const left = Math.floor(x) - r;
    const top = Math.floor(y) - r;
    const patch = document.createElement('canvas');
    patch.width = patch.height = 2 * r;
    patch.getContext('2d').drawImage(sampler, -left, -top);
    sparkPatch = { patch, left, top };

    sample.save();
    sample.translate(x, y);
    sample.scale(sourceScale, sourceScale);
    sample.save();
    // Follow the bright left fingertip, preserving its rounded edge at the seam.
    sample.clip(new Path2D('M-31 -55 H31 V55 H-31 V15 Q10 0 -31 -15 Z'));
    sample.scale(1, 1.7);
    const mask = sample.createRadialGradient(0, 0, 0, 0, 0, 30);
    // Fully clear the core to the black canvas. Feather only the outer edge.
    mask.addColorStop(0, '#000');
    mask.addColorStop(.78, '#000');
    mask.addColorStop(1, 'transparent');
    sample.globalCompositeOperation = 'destination-out';
    sample.fillStyle = mask;
    sample.fillRect(-30, -30, 60, 60);
    sample.restore();
    sample.fillStyle = 'rgba(255,255,255,.83)';
    for (const [dx, dy, size] of fingertip) {
      sample.beginPath();
      sample.arc(dx, dy, size, 0, 2 * Math.PI);
      sample.fill();
    }
    sample.restore();
  }

  function finishReach() {
    entranceStart = null;
    if (!sparkPatch) return;
    const { patch, left, top } = sparkPatch;
    sample.clearRect(left, top, patch.width, patch.height);
    sample.drawImage(patch, left, top);
    sparkPatch = null;
  }

  function drawGlow(age) {
    const strength = ease(0, 110, age) * (1 - ease(110, glowDuration, age));
    const x = contact.x * sourceScale;
    const y = (contact.y - cropTop) * sourceScale;
    const r = Math.max(12 * ratio, 62 * sourceScale);
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
    glow.addColorStop(0, '#fff');
    glow.addColorStop(.13, 'rgba(255,255,255,.94)');
    glow.addColorStop(.36, 'rgba(255,255,255,.28)');
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.save();
    ctx.globalAlpha = strength;
    ctx.fillStyle = glow;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.restore();
  }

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
    sourceScale = w / photo.naturalWidth;
    cropTop = (photo.naturalHeight - crop) * .39;
    prepareLayers(w, h);
    sample.imageSmoothingQuality = 'high';
    sample.drawImage(photo, 0, cropTop, photo.naturalWidth, crop, 0, 0, w, h);
    dots = [];
    let texture;
    try {
      texture = sample.getImageData(0, 0, w, h);
    } catch {
      // file:// may block sampling. Match the JPEG's dark background to the black canvas.
      canvas.style.filter = 'contrast(1.2) brightness(.85)';
      return present(assemble);
    }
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
      const dot = {
        x, y,
        dx: ux * offset, dy: uy * offset, vx: 0, vy: 0,
        drift: seed ** 3, ux, uy,
      };
      const layer = hands.find(hand => sample.isPointInPath(hand.mask, x + cell / 2, y + cell / 2)) || background;
      layer.dots.push(dot);
      dots.push(dot);
    }
    present(assemble);
  }

  function present(assemble) {
    if (assemble) entranceStart = performance.now();
    if (entranceStart !== null) {
      hideSpark();
      poseHands(performance.now() - entranceStart);
    }
    draw();
    // Keep the static image as a fallback until the first canvas frame is ready.
    if (!canvas.isConnected) {
      scene.append(canvas);
      photo.hidden = true;
    }
    if (assemble) start();
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (entranceStart !== null) {
      for (const layer of layers) {
        ctx.save();
        ctx.setTransform(layer.pose);
        ctx.save();
        ctx.clip(layer.mask, 'evenodd');
        ctx.drawImage(sampler, 0, 0);
        ctx.restore();
        drawParticles(layer.dots);
        ctx.restore();
      }
      return;
    }
    // Blit resting particles together, then lift only the moving ones out of the image.
    ctx.drawImage(sampler, 0, 0);
    drawParticles(dots);
  }

  function drawParticles(particles) {
    for (const { x, y, dx, dy } of particles) {
      if (dx || dy) ctx.clearRect(x, y, cell, cell);
    }
    for (const dot of particles) {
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
    if (entranceStart === null) return scatterDots(dots, from, to, reach, force);
    for (const layer of layers) {
      const inverse = layer.pose.inverse();
      const local = p => {
        const { x, y } = inverse.transformPoint({ x: p.x * ratio, y: p.y * ratio });
        return { x: x / ratio, y: y / ratio };
      };
      scatterDots(layer.dots, local(from), local(to), reach, force);
    }
  }

  function scatterDots(particles, from, to, reach, force) {
    const sx = to.x - from.x;
    const sy = to.y - from.y;
    const length2 = sx * sx + sy * sy;
    for (const dot of particles) {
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
    if (entranceStart !== null) {
      const elapsed = now - entranceStart;
      if (elapsed >= contactTime) {
        glowStart = entranceStart + contactTime;
        finishReach();
      } else poseHands(elapsed);
    }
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
    if (glowStart !== null) {
      const age = now - glowStart;
      if (age >= glowDuration) glowStart = null;
      else drawGlow(age);
    }
    if (moving || entranceStart !== null || glowStart !== null) frame = requestAnimationFrame(animate);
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
    finishReach();
    glowStart = null;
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
