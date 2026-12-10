// Multi-pass WebGL2 renderer:
//   sim (per card, ping-pong) → fire (½ res, HDR) → bloom (dual-filter chain)
//   card blur pyramid (only when the card's HTML changes) → composite to screen.

import { COMMON, QUAD_VERTEX, FULL_VERTEX } from './glsl.js';
import { DOWN_BOX, GAUSS, KAWASE_DOWN, KAWASE_UP } from './blurShaders.js';
import { SIM } from './simShader.js';
import { FIRE } from './fireShader.js';
import { COMPOSITE, FINISH } from './compositeShader.js?v=78c386a6';

export function createRenderer(gl) {
  const floatOK = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
  gl.getExtension('OES_texture_float_linear');
  const HDR = floatOK ? { internal: gl.RGBA16F, type: gl.HALF_FLOAT } : { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE };

  // ------------------------------------------------------------ programs
  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      console.error(log, src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
      throw new Error(log);
    }
    return s;
  }
  function program(vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const loc = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const { name } = gl.getActiveUniform(p, i);
      loc[name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, name);
    }
    return { p, loc, units: 0 };
  }
  const P = {
    down: program(FULL_VERTEX, DOWN_BOX),
    gauss: program(FULL_VERTEX, GAUSS),
    kDown: program(FULL_VERTEX, KAWASE_DOWN),
    kUp: program(FULL_VERTEX, KAWASE_UP),
    sim: program(FULL_VERTEX, SIM.replace('__NOISE__', COMMON)),
    fire: program(QUAD_VERTEX, FIRE),
    comp: program(FULL_VERTEX, COMPOSITE),
    finish: program(FULL_VERTEX, FINISH),
  };

  let cur = null;
  function use(prog) {
    gl.useProgram(prog.p);
    prog.units = 0;
    cur = prog;
  }
  // set uniforms by value shape
  function set(values) {
    for (const [k, v] of Object.entries(values)) {
      const l = cur.loc[k];
      if (l === undefined || l === null) continue;
      if (v && v.tex !== undefined) {
        gl.activeTexture(gl.TEXTURE0 + cur.units);
        gl.bindTexture(gl.TEXTURE_2D, v.tex);
        gl.uniform1i(l, cur.units++);
      } else if (v && v.int !== undefined) gl.uniform1i(l, v.int);
      else if (typeof v === 'number') gl.uniform1f(l, v);
      else if (v === null) continue;
      else if (v.v4) gl.uniform4fv(l, v.v4);
      else if (v.f1) gl.uniform1fv(l, v.f1);
      else if (v instanceof Float32Array) gl.uniform3fv(l, v);
      else if (v.length === 2) gl.uniform2f(l, v[0], v[1]);
      else if (v.length === 3) gl.uniform3f(l, v[0], v[1], v[2]);
      else if (v.length === 4) gl.uniform4f(l, v[0], v[1], v[2], v[3]);
    }
  }

  // ------------------------------------------------------------ geometry
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const draw = () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // ------------------------------------------------------------ targets
  function target(w, h, fmt = HDR, { mips = false } = {}) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt.internal, w, h, 0, fmt.format ?? gl.RGBA, fmt.type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h, fmt };
  }
  function free(t) {
    if (!t) return;
    gl.deleteTexture(t.tex);
    gl.deleteFramebuffer(t.fb);
  }
  function bindTarget(t) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fb : null);
    if (t) gl.viewport(0, 0, t.w, t.h);
  }
  const LDR = { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE };

  // ------------------------------------------------------------ the card's blur pyramid
  let pyr = [];   // [{lv, tmp}] for ½ … 1/16
  let pyrSize = '';
  function buildPyramid(cardTex, w, h) {
    const key = `${w}x${h}`;
    if (key !== pyrSize) {
      pyr.forEach((l) => {
        free(l.lv);
        free(l.tmp);
      });
      pyr = [];
      let lw = w;
      let lh = h;
      for (let i = 0; i < 4; i++) {
        lw = Math.max(1, Math.ceil(lw / 2));
        lh = Math.max(1, Math.ceil(lh / 2));
        pyr.push({ lv: target(lw, lh, LDR), tmp: target(lw, lh, LDR) });
      }
      pyrSize = key;
    }
    let src = { tex: cardTex, w, h };
    for (const l of pyr) {
      // box-downsample the previous level, then a separable Gaussian
      bindTarget(l.tmp);
      use(P.down);
      set({ uSrc: { tex: src.tex }, uTexel: [1 / src.w, 1 / src.h] });
      draw();
      bindTarget(l.lv);
      use(P.gauss);
      set({ uSrc: { tex: l.tmp.tex }, uTexel: [1 / l.tmp.w, 1 / l.tmp.h], uDir: [1, 0] });
      draw();
      bindTarget(l.tmp);
      set({ uSrc: { tex: l.lv.tex }, uTexel: [1 / l.lv.w, 1 / l.lv.h], uDir: [0, 1] });
      draw();
      // result lives in tmp; swap so .lv holds it
      const t = l.lv;
      l.lv = l.tmp;
      l.tmp = t;
      src = l.lv;
    }
  }

  // ------------------------------------------------------------ fire + bloom targets
  let fire = null;
  let chain = [];   // bloom down levels
  let ups = [];
  function sizeTargets(cw, ch, scale) {
    const fw = Math.max(1, Math.round(cw * scale));
    const fh = Math.max(1, Math.round(ch * scale));
    if (fire && fire.w === fw && fire.h === fh) return;
    free(fire);
    chain.forEach(free);
    ups.forEach(free);
    fire = target(fw, fh);
    chain = [];
    ups = [];
    let w = fw;
    let h = fh;
    for (let i = 0; i < 5; i++) {
      w = Math.max(1, Math.round(w / 2));
      h = Math.max(1, Math.round(h / 2));
      chain.push(target(w, h));
      ups.push(target(w, h));
    }
  }

  // ------------------------------------------------------------ simulation
  function createSim(w, h, { mips = true } = {}) {
    const a = target(w, h, HDR, { mips });
    const b = target(w, h, HDR, { mips });
    for (const t of [a, b]) {
      bindTarget(t);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    return { a, b, w, h, read: a, write: b, mips };
  }
  function freeSim(s) {
    if (!s) return;
    free(s.a);
    free(s.b);
  }
  function stepSim(sim, uniforms, prog = P.sim) {
    bindTarget(sim.write);
    use(prog);
    // uPrev last: it leaves its texture unit active for the filter changes below
    set({ uTexel: [1 / sim.w, 1 / sim.h], uRes: [sim.w, sim.h], ...uniforms, uPrev: { tex: sim.read.tex } });
    // the sim reads its own previous state at exact texels: no mip filtering
    if (sim.mips) {
      gl.bindTexture(gl.TEXTURE_2D, sim.read.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    draw();
    if (sim.mips) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const t = sim.read;
    sim.read = sim.write;
    sim.write = t;
    if (sim.mips) {
      gl.bindTexture(gl.TEXTURE_2D, sim.read.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  }
  // carry a sim's state over to a new size (the card changed height): burns and lit
  // edges must survive that
  function copySim(from, to) {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.read.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.read.fb);
    gl.blitFramebuffer(0, 0, from.w, from.h, 0, 0, to.w, to.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (to.mips) {
      gl.bindTexture(gl.TEXTURE_2D, to.read.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  }
  function readSim(sim, u, v) {
    try {
      bindTarget(sim.read);
      const out = new Float32Array(4);
      gl.readPixels(Math.min(sim.w - 1, Math.max(0, Math.floor(u * sim.w))), Math.min(sim.h - 1, Math.max(0, Math.floor(v * sim.h))), 1, 1, gl.RGBA, gl.FLOAT, out);
      return out;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------ V2's scene targets
  let scene = null;
  let sceneCopy = null;
  function sizeScene(w, h) {
    if (scene && scene.w === w && scene.h === h) return;
    if (scene) {
      gl.deleteRenderbuffer(scene.depth);
      free(scene);
      free(sceneCopy);
    }
    scene = target(w, h);
    sceneCopy = target(w, h);
    scene.depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, scene.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, scene.depth);
  }

  // ------------------------------------------------------------ frame
  // f: { canvasW, canvasH, view:[w,h], quad:[x,y,w,h], fireU:{...}, compU:{...}, cardTex, cardSize:[w,h], sim }
  function render(f) {
    sizeTargets(f.canvasW, f.canvasH, f.fireScale ?? 0.5);
    // only this CSS-px rectangle of the screen can have anything but the flat page in it
    const clip = (r, W, H) => {
      const k = W / f.view[0];
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(Math.floor(r[0] * k), Math.floor(H - (r[1] + r[3]) * k), Math.ceil(r[2] * k), Math.ceil(r[3] * k));
    };

    // fire, half resolution
    bindTarget(fire);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (f.drawFire) {
      if (f.fireClip) clip(f.fireClip, fire.w, fire.h);
      f.drawFire();
      gl.disable(gl.SCISSOR_TEST);
    } else {
      use(P.fire);
      set({ uQuad: f.quad, uView: f.view, ...f.common, ...f.fireU, uSim: { tex: f.sim ? f.sim.read.tex : f.blank }, uSimOK: f.sim ? 1 : 0 });
      draw();
    }

    // bloom: dual-filter down chain, then back up
    let src = fire;
    use(P.kDown);
    const levels = f.bloomLevels ?? 5;
    chain.slice(0, levels).forEach((t, i) => {
      bindTarget(t);
      set({ uSrc: { tex: src.tex }, uTexel: [1 / src.w, 1 / src.h], uThreshold: i === 0 ? f.bloomThreshold : 0, uKnee: f.bloomKnee });
      draw();
      src = t;
    });
    use(P.kUp);
    let up = chain[levels - 1];
    for (let i = levels - 2; i >= 0; i--) {
      bindTarget(ups[i]);
      cur.units = 0;
      set({ uSrc: { tex: up.tex }, uTexel: [1 / up.w, 1 / up.h], uBase: { tex: chain[i].tex }, uBaseAmt: 1 });
      draw();
      up = ups[i];
    }
    const bloom = up;

    // composite
    if (f.onScene) {
      // the lit card into its own target, in linear light; a frozen copy of it for pieces to
      // take their skin from; then the pieces; and the fire goes on top in the finishing pass
      sizeScene(f.canvasW, f.canvasH);
      bindTarget(scene);
      gl.clearColor(f.compU.uBg[0], f.compU.uBg[1], f.compU.uBg[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (f.compClip) clip(f.compClip, f.canvasW, f.canvasH);
    } else {
      bindTarget(null);
      gl.viewport(0, 0, f.canvasW, f.canvasH);
    }
    if (f.compClip && !f.onScene) {
      gl.clearColor(f.pageSRGB[0], f.pageSRGB[1], f.pageSRGB[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      clip(f.compClip, f.canvasW, f.canvasH);
    }
    use(P.comp);
    const lv = pyr.length ? pyr : null;
    set({
      uView: f.view,
      ...f.common,
      ...f.compU,
      uTex0: { tex: f.cardTex },
      uTex1: { tex: lv ? lv[0].lv.tex : f.cardTex },
      uTex2: { tex: lv ? lv[1].lv.tex : f.cardTex },
      uTex3: { tex: lv ? lv[2].lv.tex : f.cardTex },
      uTex4: { tex: lv ? lv[3].lv.tex : f.cardTex },
      uLv1: lv ? [lv[0].lv.w, lv[0].lv.h] : [1, 1],
      uLv2: lv ? [lv[1].lv.w, lv[1].lv.h] : [1, 1],
      uLv3: lv ? [lv[2].lv.w, lv[2].lv.h] : [1, 1],
      uLv4: lv ? [lv[3].lv.w, lv[3].lv.h] : [1, 1],
      uFire: { tex: fire.tex },
      uFireSize: [fire.w, fire.h],
      uBloom: { tex: bloom.tex },
      uBloomSize: [bloom.w, bloom.h],
      uSim: { tex: f.sim ? f.sim.read.tex : f.blank },
      uSimOK: f.sim ? 1 : 0,
      uSimSize: f.sim ? [f.sim.w, f.sim.h] : [1, 1],
    });
    set({ uBloomNorm: 1 / levels, uStage: f.onScene ? 1 : 0, uOverlay: f.overlay ? 1 : 0 });
    draw();
    gl.disable(gl.SCISSOR_TEST);
    if (f.onScene) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.fb);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, sceneCopy.fb);
      gl.blitFramebuffer(0, 0, scene.w, scene.h, 0, 0, scene.w, scene.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      bindTarget(scene);
      f.onScene(sceneCopy.tex, bloom.tex);
      bindTarget(null);
      gl.viewport(0, 0, f.canvasW, f.canvasH);
      if (f.compClip) {
        gl.clearColor(f.pageSRGB[0], f.pageSRGB[1], f.pageSRGB[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        clip(f.compClip, f.canvasW, f.canvasH);
      }
      use(P.finish);
      set({
        uScene: { tex: scene.tex }, uFire: { tex: fire.tex }, uFireSize: [fire.w, fire.h], uBloom: { tex: bloom.tex }, uBloomSize: [bloom.w, bloom.h],
        uSmoke: { tex: f.smokeTexture ?? f.blank }, uView: f.view,
        uOverlay: f.overlay ? 1 : 0, uPageSRGB: f.pageSRGB,
        uFirelight: f.firelight ?? 0, uBloomAmt: f.compU.uBloomAmt, uBloomNorm: 1 / levels, uSharpUp: f.compU.uSharpUp, uLight: f.common.uLight, uTime: f.common.uTime, uPal: f.common.uPal,
      });
      draw();
      gl.disable(gl.SCISSOR_TEST);
    }
    f.afterComposite?.(bloom.tex);
  }

  // a 1×1 transparent texture for unbound samplers
  const blank = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, blank);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));

  return {
    render, buildPyramid, createSim, freeSim, stepSim, copySim, readSim, blank, floatOK,
    // for the combustion engine
    gfx: { program, use, set, draw, bindTarget, target, free, stepSim, FULL_VERTEX, blank },
  };
}
