import { createRenderer } from '../vendor/firecards/renderer.js';
import { createCombustion } from '../vendor/firecards/combustion.js';
import { ONETIME } from '../vendor/firecards/onetime-settings.js';

const asset = (name) => new URL(`../../assets/firecards/${name}.webp`, import.meta.url);
const materialFiles = {
  char: 'char', charN: 'char-n', ash: 'ash', dust: 'dust', flakes: 'flakes', flakesN: 'flakes-n',
};
const palette = new Float32Array([
  0, 0, 0, 0.3, 0.028, 0.004, 1, 0.16, 0.012, 1, 0.45, 0.06, 1, 0.78, 0.32, 1, 0.95, 0.8,
]);
const pageSRGB = Array(3).fill(16 / 255);
const pageLinear = pageSRGB.map((channel) => ((channel + 0.055) / 1.055) ** 2.4);
const qualityTiers = [
  {},
  { simRate: 60, fireScale: 0.5, bloomLevels: 5, gasCell: 2, airCell: 3, pressure: 16, pressureScale: 0.5, room: 0.9 },
  { simRate: 30, fireScale: 0.5, bloomLevels: 4, gasCell: 3, airCell: 4, pressure: 12, pressureScale: 0.5, room: 0.8 },
];

async function loadImage(name) {
  const image = new Image();
  image.src = asset(name);
  await image.decode();
  return image;
}

function paintCover(photo, width, height, radius, scale) {
  const buffer = document.createElement('canvas');
  buffer.width = Math.round(width * scale);
  buffer.height = Math.round(height * scale);
  const ctx = buffer.getContext('2d');
  ctx.scale(buffer.width / width, buffer.height / height);
  ctx.beginPath();
  ctx.roundRect(0, 0, width, height, radius);
  ctx.clip();
  ctx.fillStyle = '#211915';
  ctx.fillRect(0, 0, width, height);
  const imageScale = Math.max(width / photo.width, height / photo.height);
  const imageWidth = photo.width * imageScale;
  const imageHeight = photo.height * imageScale;
  ctx.drawImage(photo, (width - imageWidth) * 0.5, (height - imageHeight) * 0.46, imageWidth, imageHeight);
  const shade = ctx.createLinearGradient(0, 0, width, 0);
  shade.addColorStop(0, '#211915');
  shade.addColorStop(1, 'rgba(28, 22, 19, 0.18)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);
  return buffer;
}

export async function createTokenFire(zone, cover, onEnd) {
  const [photo, ...images] = await Promise.all([
    loadImage('seal'), ...Object.values(materialFiles).map(loadImage),
  ]);
  const canvas = document.createElement('canvas');
  canvas.className = 'about-token-fire-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: true });
  if (!gl) throw new Error('WebGL2 is unavailable');

  let animation;
  let watchdog;
  let observer;
  const listeners = new AbortController();
  function dispose() {
    listeners.abort();
    observer?.disconnect();
    cancelAnimationFrame(animation);
    clearTimeout(watchdog);
    canvas.remove();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  let renderer;
  let fire;
  try {
    // Float targets hold signed heat and the original spark and flake simulation.
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('Float render targets are unavailable');
    renderer = createRenderer(gl);
    fire = createCombustion(gl, renderer.gfx, { charred: true });
    fire.setMaterials(Object.fromEntries(Object.keys(materialFiles).map((name, index) => [name, images[index]])));
  } catch (error) {
    dispose();
    throw error;
  }

  const { eat, flakes, ignition, life, flame, glow, sparks, card, pointer } = ONETIME;
  const performanceSettings = { ...ONETIME.performance };
  const seed = Math.random() * 40;
  const texture = gl.createTexture();
  const surfaces = {
    uRects: { v4: new Float32Array(32) },
    uRadii: { f1: new Float32Array(8) },
    uRectCount: { int: 1 },
    uPageRect: { v4: new Float32Array(4) },
    uPageFuel: 1,
  };
  const absent = -10000;
  const position = { x: absent, y: absent, heat: 0, resting: 0 };
  let fanX = absent;
  let fanY = absent;
  let lastX = absent;
  let lastY = absent;
  let view;
  let surface;
  let simulation;
  let density;
  let ignitionPoint;
  let lit = false;
  let time = 0;
  let clock = 0;
  let last = performance.now();
  let frameCount = 0;
  let paceStart = last;
  let paceFrames = 0;
  let qualityTier = 0;
  let slowWindows = 0;
  let completeAt;

  canvas.addEventListener('webglcontextlost', onEnd, { signal: listeners.signal });
  zone.append(canvas);
  fire.configure(performanceSettings);

  function layout() {
    const bounds = canvas.getBoundingClientRect();
    const paper = zone.getBoundingClientRect();
    const width = Math.round(bounds.width);
    const height = Math.round(bounds.height);
    if (!width || !height || !paper.width || !paper.height) return;
    density = Math.min(devicePixelRatio, performanceSettings.resolution);
    const w = Math.round(width * density);
    const h = Math.round(height * density);
    if (view?.[0] === width && view[1] === height && canvas.width === w && canvas.height === h) return;
    if (lit) {
      onEnd();
      return;
    }
    canvas.width = w;
    canvas.height = h;
    view = [width, height];
    surface = {
      x: paper.left - bounds.left, y: paper.top - bounds.top,
      w: paper.width, h: paper.height, radius: parseFloat(getComputedStyle(cover).borderRadius),
    };
    surfaces.uRects.v4.set([surface.x, surface.y, surface.w, surface.h]);
    surfaces.uRadii.f1[0] = surface.radius;
    fire.setDomain({ x: 0, y: 0, w: width, h: height });
    if (simulation) renderer.freeSim(simulation);
    simulation = renderer.createSim(Math.round(width / 2), Math.round(height / 2), { mips: false });
    simulation.reset = true;

    const image = paintCover(photo, surface.w, surface.h, surface.radius, density);
    const layer = document.createElement('canvas');
    layer.width = w;
    layer.height = h;
    layer.getContext('2d').drawImage(image, Math.round(surface.x * density), Math.round(surface.y * density));
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, layer);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    renderer.buildPyramid(texture, w, h);
  }

  function touchesPaper(x, y) {
    return x >= surface.x && x <= surface.x + surface.w &&
      y >= surface.y && y <= surface.y + surface.h;
  }

  function ignite(entry) {
    if (lit) return;
    const bounds = canvas.getBoundingClientRect();
    const left = surface.x;
    const top = surface.y;
    const right = left + surface.w;
    const bottom = top + surface.h;
    const x = Math.max(left, Math.min(right, entry.x - bounds.left));
    const y = Math.max(top, Math.min(bottom, entry.y - bounds.top));
    const edges = [x - left, right - x, y - top, bottom - y];
    const edge = edges.indexOf(Math.min(...edges));
    const entryX = edge === 0 ? left : edge === 1 ? right : x;
    const entryY = edge === 2 ? top : edge === 3 ? bottom : y;
    ignitionPoint = [entryX / view[0], entryY / view[1], 1, ignition.igniteSize];
    lit = true;
    last = performance.now();
    paceStart = last;
    // A lost or very slow GPU should always be able to reveal the underlying chart.
    watchdog = setTimeout(onEnd, 30000);
    animation = requestAnimationFrame(frame);
  }

  function move(event) {
    const bounds = canvas.getBoundingClientRect();
    position.x = event.clientX - bounds.left;
    position.y = event.clientY - bounds.top;
  }

  function clearPointer() {
    position.x = position.y = absent;
  }

  function wind(step, steps, dt) {
    if (fanX === absent) {
      fanX = position.x;
      fanY = position.y;
    }
    const known = position.x !== absent && fanX !== absent;
    const dx = known ? (position.x - fanX) / (steps - step) : 0;
    const dy = known ? (position.y - fanY) / (steps - step) : 0;
    const from = [fanX, view[1] - fanY];
    const to = [fanX + dx, view[1] - fanY - dy];
    let vx = dx / Math.max(dt, 0.001);
    let vy = -dy / Math.max(dt, 0.001);
    const scale = Math.min(1, 1400 / Math.hypot(vx, vy));
    vx *= scale;
    vy *= scale;
    fanX = known ? fanX + dx : absent;
    fanY = known ? fanY + dy : absent;
    return {
      from, to,
      push: [vx * pointer.fan, vy * pointer.fan],
      radius: pointer.fanRadius,
      linger: pointer.fanLinger,
      oxygen: pointer.oxygen,
      blowOff: pointer.blowOff,
      shove: [vx, vy, flakes.cursorReach, flakes.cursorPush],
      gust: [0, 0], band: [0, 1], time,
    };
  }

  function pieces() {
    return {
      shape: [flakes.size, flakes.specks, flakes.rimSize, flakes.curl],
      time, hotEdge: flakes.hotEdge, rimShare: flakes.rimShare,
      gap: [...view, seed, eat.holeDepth],
      rects: surfaces, fly: [0, 0, 1400, 0], life: flakes.lifetime,
    };
  }

  function stepFire(delta) {
    const [w, h] = view;
    const size = flame.size;
    const lifeSettings = [life.burnDown, life.peak, life.sustain, life.surges];
    clock += delta;
    const interval = 1 / performanceSettings.simRate;
    if (clock < interval * 0.6) return;
    const steps = Math.min(2, Math.max(1, Math.round(clock / interval)));
    const dt = Math.min(clock / steps, 1 / 24);
    clock = 0;
    for (let step = 0; step < steps; step++) {
      fire.step(dt * flame.speed, simulation, {
        time, seed, card: [0, 0, w, h], radius: surface.radius,
        drag: flame.drag, buoyancy: flame.buoyancy,
        vorticity: 90 * flame.curl ** 2,
        turbulence: [1800 * flame.curl, flame.tongueSize, flame.wobble, 0.5 + 8 * (1 - flame.curl) ** 2],
        viscosity: 1 - (1 - Math.min(0.5, 0.5 * (1 - flame.curl) ** 2 * flame.speed)) ** (dt * 60),
        draft: flame.draft, life: lifeSettings, expansion: flame.expansion * size, diffusion: flame.diffusion * size,
        fuel: [flame.fuel * size, flame.burnRate, flame.heatRelease, flame.ignition],
        cool: [flame.cooling / size, flame.radiation / size, flame.pilot, flame.source],
        edges: [flame.top, flame.sides, flame.bottom, flame.patchy],
        spark: [0.03 * sparks.amount, sparks.riseHeight * h / (260 * sparks.speed), 150 * sparks.speed, 70 * sparks.drift],
        view, stepShare: dt * 60, fan: wind(step, steps, dt), rects: surfaces,
        flake: [0.45 * flakes.amount, flakes.lifetime, flakes.sink, flakes.flutter],
        wind: [flakes.wind, flakes.gusts, flakes.carry, flakes.rimShare],
        hold: [flakes.hold, flakes.curlSpeed],
        look: pieces(),
        material: {
          uCard: [0, 0, w, h], uAspect: w / h, uCorner: 2 * surface.radius / w,
          uReset: simulation.reset && step === 0 ? 1 : 0,
          uPtr: [position.x / w, position.y / h, position.heat, position.resting > pointer.burnDelay ? 1 : 0],
          uPtrRadius: pointer.radius,
          uPtrP: [pointer.heat, 0, pointer.cap, 0],
          uHeatP: [card.edgeHeat, card.cooling, card.rise, card.flameHeat],
          uCatch: [eat.spread, ignition.preheat, eat.inward, ignition.uneven],
          uEat: [eat.holeDepth, eat.charBand, eat.burnThrough, pointer.burnAt],
          uIgnite: ignitionPoint ?? [0, 0, 0, 0],
          uGrow: [ignition.growth, ignition.edgeWidth],
          uLife: lifeSettings, uPage: [0, 0, 0, 0], uPageBurn: 1,
        },
      });
    }
    simulation.reset = false;
    if (frameCount >= 3) ignitionPoint = undefined;
  }

  function renderFrame() {
    const [w, h] = view;
    const materials = fire.materials;
    const common = {
      uCard: [0, 0, w, h], uRadius: surface.radius, uTime: time * flame.speed,
      uOpen: 1, uHeat: 1, uLight: 0, uSeed: seed,
      uEffect: { int: 0 }, uMode: { int: 3 }, uPal: palette,
    };
    const debris = { view, light: 0, pal: palette, mat: simulation.read.tex, card: common.uCard, look: pieces() };
    renderer.render({
      canvasW: canvas.width, canvasH: canvas.height, view, overlay: true, pageSRGB,
      fireScale: performanceSettings.fireScale, bloomLevels: performanceSettings.bloomLevels,
      firelight: glow.firelight,
      common,
      onScene: (scene, bloom) => fire.drawPieces({ ...debris, scene, glow: bloom }),
      afterComposite: (bloom) => {
        fire.drawLoose({ ...debris, scene: renderer.blank, glow: bloom });
        fire.drawSparks(view, density, time, 0, palette, sparks, true);
      },
      drawFire: () => {
        fire.drawLight({ ...common, uView: view, sim: simulation, rects: surfaces, emberLight: eat.emberLight },
          [flame.intensity, flame.core, flame.temperature, flame.glowPoint]);
        fire.drawEmbers({ ...debris, glow: renderer.blank, scene: renderer.blank });
      },
      compU: {
        uChar: { tex: materials.char }, uCharN: { tex: materials.charN },
        uAsh: { tex: materials.ash }, uDust: { tex: materials.dust },
        uBg: pageLinear,
        uSharpUp: density >= 1.5 && performanceSettings.fireScale >= 0.5 ? 0 : 1,
        uTexOK: 1, uBloomAmt: glow.bloom,
        uCardFx: [card.distortion, card.dispersion, card.haze, card.afterglow],
        uToast: [card.toast, 0, 0, 0],
      },
      cardTex: texture, bloomThreshold: glow.threshold, bloomKnee: glow.knee,
      sim: simulation, blank: renderer.blank,
    });
  }

  function paperBurned() {
    const columns = [0.04, 0.22, 0.4, 0.6, 0.78, 0.96];
    return columns.every((x) => [0.15, 0.5, 0.85].every((y) =>
      (renderer.readSim(simulation, (surface.x + surface.w * x) / view[0],
        (surface.y + surface.h * y) / view[1])?.[1] ?? 0) > 0.9));
  }

  function adaptQuality(now) {
    paceFrames++;
    if (now - paceStart < 1500 || qualityTier >= qualityTiers.length - 1) return;
    slowWindows = paceFrames * 1000 / (now - paceStart) < 45 ? slowWindows + 1 : 0;
    paceStart = now;
    paceFrames = 0;
    if (slowWindows < 2) return;
    slowWindows = 0;
    const quality = qualityTiers[++qualityTier];
    for (const key of ['simRate', 'fireScale', 'bloomLevels', 'pressure', 'pressureScale', 'room']) {
      performanceSettings[key] = Math.min(performanceSettings[key], quality[key]);
    }
    for (const key of ['gasCell', 'airCell']) {
      performanceSettings[key] = Math.max(performanceSettings[key], quality[key]);
    }
    fire.configure(performanceSettings);
  }

  function frame(now) {
    try {
      if (now - last >= 1000 / performanceSettings.maxFps - 2) {
        const delta = Math.min((now - last) / 1000, 0.1);
        last = now;
        time += delta;
        frameCount++;
        adaptQuality(now);
        const over = touchesPaper(position.x, position.y);
        position.heat += ((over ? 1 : 0) - position.heat) * (1 - Math.exp(-delta * 6));
        position.resting = Math.hypot(position.x - lastX, position.y - lastY) > delta * 40 ? 0 : position.resting + delta;
        lastX = position.x;
        lastY = position.y;
        stepFire(delta);
        if (completeAt === undefined && frameCount % 20 === 0 && paperBurned()) completeAt = time + 2.4;
        if (completeAt !== undefined && time >= completeAt) {
          onEnd();
          return;
        }
        renderFrame();
        if (frameCount === 1) cover.hidden = true;
      }
      animation = requestAnimationFrame(frame);
    } catch (error) {
      console.warn('Token activity fire stopped.', error);
      onEnd();
    }
  }

  try {
    layout();
    if (!surface) throw new Error('Token activity card has no visible size');
    observer = new ResizeObserver(layout);
    observer.observe(zone);
  } catch (error) {
    dispose();
    throw error;
  }
  const pointerOptions = { passive: true, signal: listeners.signal };
  window.addEventListener('pointermove', move, pointerOptions);
  window.addEventListener('blur', clearPointer, { signal: listeners.signal });
  document.addEventListener('pointerleave', clearPointer, { signal: listeners.signal });
  return { ignite, dispose };
}
