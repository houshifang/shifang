// A real fire, for the Pricing version: an incompressible fluid with combustion.
//
//   velocity   stable-fluids solver: advection, buoyancy, vorticity confinement,
//              turbulence, expansion where gas burns, a Jacobi pressure projection
//   gas        r temperature · g unburnt fuel · b soot · a burn rate. Advected with a sharp
//              Catmull-Rom filter, so the flames keep their detail
//   material   the card itself (the per-card sim): r surface heat · g how hot the paper
//              edge is · b how far alight the edge is · a scorch
//
// Nothing here is masked or painted. The paper edge only catches when it gets hot
// enough: from the gas passing over it (so fire climbs fast), or by conduction along
// the edge (so it creeps sideways and down slowly). Once alight it gives off fuel, which
// burns, which heats the gas, which rises. Flames lick over the card's face because
// that's where the gas goes. The card browns where they touch it.
//
// Pricing V2 ("charred") swaps the paper model: any cell can catch from a burning
// neighbour, chars, and burns through to a hole, down to a ragged depth; and it sheds
// thin flakes of char that ride the same air and flutter down.
//
// The domain is a CSS-px rectangle around the card. Gas uv.y points up the screen, and
// velocities are CSS px per second.

import { COMMON, PALETTE } from './glsl.js';

const HEAD = /* glsl */ `#version 300 es
${COMMON}
in vec2 vUv;
out vec4 o;
`;

const ADVECT = /* glsl */ `${HEAD}
uniform sampler2D uVel;
uniform vec2 uDomain;
uniform float uDt;
uniform float uDrag;
uniform float uDraft;      // the steady updraft a fire sets up round itself, px/s
uniform vec2 uTexel;
uniform float uViscosity;  // 0 … 0.9: blurs small eddies out of the air
void main() {
  vec2 back = vUv - uDt * (texture(uVel, vUv).xy + vec2(0.0, uDraft)) / uDomain;
  // a soft sponge at the domain's edges, so nothing ever reaches them
  vec2 e = smoothstep(vec2(0.0), vec2(0.04), vUv) * smoothstep(vec2(0.0), vec2(0.04), 1.0 - vUv);
  vec2 v = texture(uVel, back).xy;
  vec2 around = (texture(uVel, back + vec2(uTexel.x, 0.0)).xy + texture(uVel, back - vec2(uTexel.x, 0.0)).xy
               + texture(uVel, back + vec2(0.0, uTexel.y)).xy + texture(uVel, back - vec2(0.0, uTexel.y)).xy) * 0.25;
  v = mix(v, around, uViscosity);
  o = vec4(v * exp(-uDt * uDrag) * e.x * e.y, 0.0, 1.0);
}`;

// The room's air, a coarse grid over the whole viewport. Moving the cursor drags this air along
// with it; a pressure solve turns that into a real wake, curling back on itself round
// the cursor's path. Flames, sparks and flakes all feel it.
const WIND = /* glsl */ `${HEAD}
uniform sampler2D uWind;
uniform vec2 uView;
uniform vec2 uTexel;
uniform float uDt;
uniform float uLinger;
uniform vec2 uFrom;        // the cursor's path this step, CSS px, y up
uniform vec2 uTo;
uniform vec2 uPush;        // the cursor's velocity, px/s, y up
uniform float uRadius;
uniform vec2 uGust;        // a push from the carousel's content moving, px/s
uniform vec2 uBand;        // where that air is, y up: centre, half height
uniform float uTime;
void main() {
  vec2 back = vUv - uDt * texture(uWind, vUv).xy / uView;
  vec2 w = texture(uWind, back).xy;
  vec2 around = (texture(uWind, back + vec2(uTexel.x, 0.0)).xy + texture(uWind, back - vec2(uTexel.x, 0.0)).xy
               + texture(uWind, back + vec2(0.0, uTexel.y)).xy + texture(uWind, back - vec2(0.0, uTexel.y)).xy) * 0.25;
  w = mix(w, around, 0.12);
  w *= exp(-uDt * uLinger);
  if (dot(uPush, uPush) > 1.0) {
    // anything near the path gets dragged towards the cursor's own velocity
    vec2 px = vUv * uView;
    vec2 ab = uTo - uFrom;
    float t = clamp(dot(px - uFrom, ab) / max(dot(ab, ab), 1e-3), 0.0, 1.0);
    vec2 d = px - (uFrom + ab * t);
    w = mix(w, uPush, exp(-dot(d, d) / (uRadius * uRadius)));
  }
  if (dot(uGust, uGust) > 1.0) {
    // it drags the air round the card along, unevenly
    float by = (vUv.y * uView.y - uBand.x) / uBand.y;
    float uneven = 0.72 + 0.56 * snoise(vUv * uView * 0.007 + vec2(uTime * 0.8, 3.0));
    w += (uGust * uneven - w) * exp(-by * by) * (1.0 - exp(-uDt * 8.0));
  }
  vec2 e = smoothstep(vec2(0.0), vec2(0.03), vUv) * smoothstep(vec2(0.0), vec2(0.03), 1.0 - vUv);
  o = vec4(w * e.x * e.y, 0.0, 1.0);
}`;

const CURL = /* glsl */ `${HEAD}
uniform sampler2D uVel;
uniform vec2 uTexel;
uniform float uCell;
void main() {
  float l = texture(uVel, vUv - vec2(uTexel.x, 0.0)).y;
  float r = texture(uVel, vUv + vec2(uTexel.x, 0.0)).y;
  float b = texture(uVel, vUv - vec2(0.0, uTexel.y)).x;
  float t = texture(uVel, vUv + vec2(0.0, uTexel.y)).x;
  o = vec4(0.5 * ((r - l) - (t - b)) / uCell, 0.0, 0.0, 1.0);
}`;

const FORCES = /* glsl */ `${HEAD}
uniform sampler2D uVel;
uniform sampler2D uCurl;
uniform sampler2D uGas;
uniform vec2 uTexel;
uniform vec2 uDomain;
uniform float uDt;
uniform float uTime;
uniform float uSeed;
uniform float uBuoyancy;
uniform float uVorticity;
uniform vec4 uTurb;        // eddy strength, size (px), sideways wobble, sideways drag
float n2(vec2 p) { return fbm3(p); }
void main() {
  vec2 v = texture(uVel, vUv).xy;
  float T = texture(uGas, vUv).r;
  // hot gas rises
  vec2 f = vec2(0.0, uBuoyancy * T);
  // vorticity confinement: gives back the curls the grid dissipates
  float c = texture(uCurl, vUv).r;
  float cl = abs(texture(uCurl, vUv - vec2(uTexel.x, 0.0)).r);
  float cr = abs(texture(uCurl, vUv + vec2(uTexel.x, 0.0)).r);
  float cb = abs(texture(uCurl, vUv - vec2(0.0, uTexel.y)).r);
  float ct = abs(texture(uCurl, vUv + vec2(0.0, uTexel.y)).r);
  vec2 g = vec2(cr - cl, ct - cb);
  f += uVorticity * c * vec2(g.y, -g.x) / (length(g) + 1e-3);
  float heat = smoothstep(0.02, 0.35, T);
  if (heat > 0.001) {
    vec2 w = vUv * uDomain;
    // eddies (divergence free: the curl of a noise). These are what make it twirl
    if (uTurb.x > 0.0) {
      vec2 q = w / uTurb.y + vec2(uSeed, -uTime * 1.7);
      float e = 0.15;
      vec2 cn = vec2(n2(q + vec2(0.0, e)) - n2(q - vec2(0.0, e)), n2(q - vec2(e, 0.0)) - n2(q + vec2(e, 0.0))) / (2.0 * e);
      f += cn * uTurb.x * heat;
    }
    // wobble: a sideways push in tall bands that travel up with the flame, so tongues
    // waver and flicker without rolling over
    f.x += uTurb.z * heat * fbm3(vec2(w.x / uTurb.y + uSeed, (w.y - uTime * 340.0) / (uTurb.y * 3.2)));
  }
  v.x *= exp(-uDt * uTurb.w);
  o = vec4(v + f * uDt, 0.0, 1.0);
}`;

const DIVERGENCE = /* glsl */ `${HEAD}
uniform sampler2D uVel;
uniform sampler2D uGas;
uniform vec2 uTexel;
uniform float uCell;
uniform float uExpansion;
void main() {
  float l = texture(uVel, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uVel, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture(uVel, vUv - vec2(0.0, uTexel.y)).y;
  float t = texture(uVel, vUv + vec2(0.0, uTexel.y)).y;
  // burning gas expands: that pushes the flame outward against the air it draws in
  o = vec4(0.5 * (r - l + t - b) / uCell - uExpansion * texture(uGas, vUv).a, 0.0, 0.0, 1.0);
}`;

const JACOBI_FS = /* glsl */ `${HEAD}
uniform sampler2D uP;
uniform sampler2D uDiv;
uniform vec2 uTexel;
uniform float uCell;
void main() {
  float l = texture(uP, vUv - vec2(uTexel.x, 0.0)).r;
  float r = texture(uP, vUv + vec2(uTexel.x, 0.0)).r;
  float b = texture(uP, vUv - vec2(0.0, uTexel.y)).r;
  float t = texture(uP, vUv + vec2(0.0, uTexel.y)).r;
  o = vec4(0.25 * (l + r + b + t - uCell * uCell * texture(uDiv, vUv).r), 0.0, 0.0, 1.0);
}`;

const GRADIENT = /* glsl */ `${HEAD}
uniform sampler2D uVel;
uniform sampler2D uP;
uniform vec2 uTexel;
uniform float uCell;
void main() {
  float l = texture(uP, vUv - vec2(uTexel.x, 0.0)).r;
  float r = texture(uP, vUv + vec2(uTexel.x, 0.0)).r;
  float b = texture(uP, vUv - vec2(0.0, uTexel.y)).r;
  float t = texture(uP, vUv + vec2(0.0, uTexel.y)).r;
  o = vec4(texture(uVel, vUv).xy - 0.5 * vec2(r - l, t - b) / uCell, 0.0, 1.0);
}`;

// The state of a cell of paper edge, in the material's b channel:
//   0        not alight
//   -1 … 0   catching: comes up to its peak
//   0 … 1    burning down: the fuel it has left, decaying to where it just sustains itself
const LIFE = /* glsl */ `
float intensity(float state, vec4 life) {
  if (state < 0.0) return (1.0 + state) * life.y;
  if (state > 0.0) return mix(life.z, life.y, state);
  return 0.0;
}
`;

// How far in from the edge the paper at this point can burn through.
const HOLE = /* glsl */ `
float holeLimit(vec2 q, float seed, float depth) {
  float big = fbm3(q * 3.4 + seed * 1.3) * 0.5 + 0.5;
  float fine = fbm3(q * 17.0 + seed * 2.1) * 0.5 + 0.5;
  // (everywhere bites in at least a little: none of the card's straight edge survives)
  return depth * (0.42 + smoothstep(0.25, 0.75, big) * 1.5 + (fine - 0.5) * 0.3);
}
`;

// What can burn: rounded rectangles, in CSS px on the page. Distance to the nearest one
// (negative inside), and which way its edge faces (y up).
const RECTS = /* glsl */ `
uniform vec4 uRects[8];
uniform float uRadii[8];
uniform int uRectCount;
uniform vec4 uPageRect;    // the page the cards sit on, when it can burn too (w 0: it can't)
uniform float uPageFuel;   // how much fuel the page gives off, against the card
float sdCards(vec2 px, out vec2 n) {
  float best = 1e6;
  n = vec2(0.0, 1.0);
  for (int i = 0; i < uRectCount; i++) {
    vec2 h = uRects[i].zw * 0.5;
    vec2 c = uRects[i].xy + h;
    float rr = min(uRadii[i], min(h.x, h.y));
    vec2 p = px - c;
    vec2 q = abs(p) - h + rr;
    vec2 qc = max(q, 0.0);
    float lc = length(qc);
    float d = lc + min(max(q.x, q.y), 0.0) - rr;
    if (d < best) {
      best = d;
      vec2 nn = lc > 1e-5 ? qc / lc : (q.x > q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
      n = vec2(p.x < 0.0 ? -nn.x : nn.x, p.y < 0.0 ? nn.y : -nn.y);
    }
  }
  return best;
}
// a cell on the page, not on a card
bool onPage(vec2 px, float sdCard) {
  return uPageRect.z > 0.0 && sdCard > 0.0 && px.x >= uPageRect.x && px.y >= uPageRect.y && px.x <= uPageRect.x + uPageRect.z && px.y <= uPageRect.y + uPageRect.w;
}
// everything that can burn: the cards, and the page if it can
float sdRects(vec2 px, out vec2 n) {
  float d = sdCards(px, n);
  if (uPageRect.z > 0.0) {
    vec2 h = uPageRect.zw * 0.5;
    vec2 q = abs(px - uPageRect.xy - h) - h;
    float dp = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
    // (the page's open face gives off fuel like a top edge: up)
    if (dp < d) { d = dp; n = vec2(0.0, 1.0); }
  }
  return d;
}
// a random point on something that can burn: mostly the page, when there is one, as it's most of it
vec2 randomOnPaper(float a, vec2 r) {
  if (uPageRect.z > 0.0 && fract(a * 331.7) < 0.82) return uPageRect.xy + r * uPageRect.zw;
  int which = int(fract(a * 917.3) * float(uRectCount)) % max(uRectCount, 1);
  return uRects[which].xy + r * uRects[which].zw;
}
`;

const GAS = /* glsl */ `${HEAD}
${LIFE}
#ifdef CHARRED
${RECTS}
#endif
uniform sampler2D uPrev;
uniform sampler2D uVel;
uniform sampler2D uMat;
uniform vec2 uSize;        // gas texels
uniform vec4 uDom;         // domain: x, y (top), w, h in CSS px
uniform vec4 uCard;        // card rect, CSS px
uniform float uRadius;
uniform float uDt;
uniform float uTime;
uniform float uSeed;
uniform vec4 uFuel;        // fuel rate, burn rate, heat release, ignition temperature
uniform vec4 uCool;        // linear, radiative, pilot temperature, source band (px)
uniform vec4 uEdges;       // top, sides, bottom fuel, how patchy it is
uniform float uDiffuse;    // px^2 per second
uniform float uCell;
uniform float uStepShare;  // this step's length, in 60ths of a second of real time
uniform float uDraft;
uniform vec4 uLife;        // burn-down (s), peak, sustain, slow surges
uniform sampler2D uWind;
uniform vec2 uView;
uniform float uOxygen;

// Catmull-Rom, clamped to the surrounding texels: sharp, without ringing
vec4 sharp(sampler2D t, vec2 uv) {
  vec2 sp = uv * uSize - 0.5;
  vec2 i = floor(sp);
  vec2 f = sp - i;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 a = (i - 0.5) / uSize;
  vec2 b = (i + 0.5 + w2 / w12) / uSize;
  vec2 c = (i + 2.5) / uSize;
  vec4 s =
    texture(t, vec2(a.x, a.y)) * w0.x * w0.y + texture(t, vec2(b.x, a.y)) * w12.x * w0.y + texture(t, vec2(c.x, a.y)) * w3.x * w0.y +
    texture(t, vec2(a.x, b.y)) * w0.x * w12.y + texture(t, vec2(b.x, b.y)) * w12.x * w12.y + texture(t, vec2(c.x, b.y)) * w3.x * w12.y +
    texture(t, vec2(a.x, c.y)) * w0.x * w3.y + texture(t, vec2(b.x, c.y)) * w12.x * w3.y + texture(t, vec2(c.x, c.y)) * w3.x * w3.y;
  vec2 lo = (i + 0.5) / uSize;
  vec2 hi = (i + 1.5) / uSize;
  vec4 n0 = texture(t, lo), n1 = texture(t, vec2(hi.x, lo.y)), n2 = texture(t, vec2(lo.x, hi.y)), n3 = texture(t, hi);
  return clamp(s, min(min(n0, n1), min(n2, n3)), max(max(n0, n1), max(n2, n3)));
}

void main() {
  vec2 px = uDom.xy + vec2(vUv.x, 1.0 - vUv.y) * uDom.zw;
  vec2 n;
#ifdef CHARRED
  // the paper burns wherever it's alight, and that moves in from the edge as it goes
  vec2 cuv = vec2((px.x - uCard.x) / uCard.z, (px.y - uCard.y) / uCard.w);
  ivec2 ms0 = textureSize(uMat, 0);
  float state = texelFetch(uMat, clamp(ivec2(cuv * vec2(ms0)), ivec2(0), ms0 - 1), 0).b;
  float band = state != 0.0 ? 1.0 : 0.0;
  // (fuel only comes off the card itself, not the few cells kept burning past its edge)
  if (band > 0.0) band *= 1.0 - smoothstep(-2.0, 1.0, sdRects(px, n));
  // (the page is a wide front, not an edge: it gives off less for each bit of it alight)
  if (band > 0.0 && onPage(px, sdCards(px, n))) { band *= uPageFuel; n = vec2(0.0, 1.0); }
#else
  vec2 ctr = uCard.xy + uCard.zw * 0.5;
  vec2 p = vec2(px.x - ctr.x, ctr.y - px.y) / uCard.w;
  float r = 0.5 * uCard.z / uCard.w;
  float d = sdCard(p, r, (uRadius / uCard.w) / r, n) * uCard.w;
  float band = exp(-d * d / (uCool.w * uCool.w));
#endif

  // a draught carries the gas along on top of its own motion, so the flames keep rising under
  // their own heat, whatever the room's air is doing
  vec2 room = texture(uWind, vec2((uDom.x + vUv.x * uDom.z) / uView.x, 1.0 - (uDom.y + (1.0 - vUv.y) * uDom.w) / uView.y)).xy;
  vec2 back = vUv - uDt * (texture(uVel, vUv).xy + room + vec2(0.0, uDraft)) / uDom.zw;
  // most of the domain is empty air: four bilinear reads cover every texel the full
  // filter below would touch, and if they're all cold there's no work to do
  vec2 tx = 1.0 / uSize;
  vec4 near = texture(uPrev, back + tx * vec2(1.5, 1.5)) + texture(uPrev, back + tx * vec2(-1.5, 1.5))
            + texture(uPrev, back + tx * vec2(1.5, -1.5)) + texture(uPrev, back + tx * vec2(-1.5, -1.5));
  if (near.r + near.g + near.b < 1e-3 && band <= 0.01) { o = vec4(0.0); return; }

  vec4 s = sharp(uPrev, back);
  // heat and fuel diffuse into the air, so flames are soft volumes, not ribbons
  vec4 around = (texture(uPrev, back + vec2(tx.x, 0.0)) + texture(uPrev, back - vec2(tx.x, 0.0)) + texture(uPrev, back + vec2(0.0, tx.y)) + texture(uPrev, back - vec2(0.0, tx.y))) * 0.25;
  // (this much per 60th of a second of real time, however many steps that's split into: per
  // step, a higher simulation rate blurs the flames away, and a wobbling frame rate makes them pulse)
  s = mix(s, around, 1.0 - pow(1.0 - clamp(uDiffuse * uDt / (uCell * uCell) * 4.0, 0.0, 0.8), uStepShare));
  float T = s.r;
  float fuel = s.g;

  // where the paper edge is alight, it gives off fuel, in patches that come and go
  if (band > 0.01) {
    ivec2 ms = textureSize(uMat, 0);
#ifndef CHARRED
    vec2 cuv = vec2((px.x - uCard.x) / uCard.z, (px.y - uCard.y) / uCard.w);
    float state = texelFetch(uMat, clamp(ivec2(cuv * vec2(ms)), ivec2(0), ms - 1), 0).b;
#endif
    float alight = intensity(state, uLife);
#ifdef CHARRED
    // (read smoothly: the paper's cells and the gas's don't line up, and reading the nearest one
    // prints a lattice of dots into the flames)
    alight *= clamp(abs(texture(uMat, cuv).b) / max(abs(state), 1e-3), 0.0, 1.0);
#endif
    float w = n.y > 0.0 ? mix(uEdges.y, uEdges.x, n.y) : mix(uEdges.y, uEdges.z, -n.y);
    // Broad pockets of fuel leave gaps along the edge as the tongues rise.
    float patchy = snoise(px * vec2(0.016, 0.022) + vec2(uSeed, -uTime * 1.65)) * 0.5 + 0.5;
    patchy = mix(1.0, smoothstep(0.34, 0.8, patchy) * 1.65, uEdges.w);
    // and it waxes and wanes along the edge over seconds, as a real burn does
    float surge = 1.0 + uLife.w * fbm3(vec2(px.x, px.y) * 0.007 + vec2(uSeed * 3.0, uTime * 0.16));
    // a draught brings oxygen: the burning edge comes up, and gives off more
    float draught = length(texture(uWind, vec2(px.x / uView.x, 1.0 - px.y / uView.y)).xy);
    float fanned = 1.0 + uOxygen * smoothstep(40.0, 1100.0, draught) * 0.9;
    float give = uDt * uFuel.x * band * alight * w * patchy * max(surge, 0.1) * fanned;
    // and stays hot enough to light it, unevenly: an ember line, not a drawn one
#ifdef CHARRED
    // (a lone burning cell doesn't light the gas on its own: no little squares of flame)
    ivec2 mc = clamp(ivec2(cuv * vec2(ms)), ivec2(3), ms - 4);
    float around_ = step(1e-3, abs(texelFetch(uMat, mc + ivec2(3, 0), 0).b)) + step(1e-3, abs(texelFetch(uMat, mc - ivec2(3, 0), 0).b))
                  + step(1e-3, abs(texelFetch(uMat, mc + ivec2(0, 3), 0).b)) + step(1e-3, abs(texelFetch(uMat, mc - ivec2(0, 3), 0).b));
    float taken = smoothstep(0.5, 2.5, around_);
    give *= taken;
    T = max(T, uCool.z * band * min(alight, 1.0) * min(patchy, 1.0) * taken);
#else
    T = max(T, uCool.z * band * min(alight, 1.0) * min(patchy, 1.0));
#endif
    // (air pinned against the burning edge can't pile up more fuel than the edge gives off when
    // it's clear, or it would swell into a ball)
    fuel = max(fuel, min(fuel + give, 1.2 * uFuel.x / uFuel.y));
  }

  // combustion: fuel past its ignition temperature burns, and the burning heats the gas
  float burn = uFuel.y * fuel * smoothstep(uFuel.w * 0.5, uFuel.w, T);
  burn = min(burn, fuel / max(uDt, 1e-4));
  fuel -= burn * uDt;
  T = max(T, min(T + uFuel.z * burn * uDt, 1.6));
  // cooling: mostly radiative, so the hottest gas loses heat fastest
  float T2 = T * T;
  T = max(T - uDt * (uCool.x * T + uCool.y * T2 * T2), 0.0);

  vec2 e = smoothstep(vec2(0.0), vec2(0.04), vUv) * smoothstep(vec2(0.0), vec2(0.04), 1.0 - vUv);
  // Soot shares the upward airflow, but spreads faster and outlasts the hot gas.
  float soot = mix(s.b, around.b, 1.0 - exp(-uDt * 22.0)) * exp(-uDt * 2.25);
  soot += burn * uDt * 0.56;
  o = vec4(vec3(T, fuel, soot) * e.x * e.y, burn);
}`;

// The card: its surface heat, and its paper edge catching fire.
const MATERIAL = /* glsl */ `${HEAD}
${LIFE}
uniform sampler2D uPrev;
uniform sampler2D uGas;
uniform vec2 uTexel;
uniform vec2 uRes;
uniform vec4 uDom;
uniform vec4 uCard;
uniform float uDt;
uniform float uAspect;
uniform float uCorner;
uniform float uSeed;
uniform float uTime;
uniform float uReset;
uniform vec4 uPtr;         // uv xy, hover strength, -
uniform float uPtrRadius;
uniform vec4 uPtrP;        // heat rate, -, cap, -
uniform vec4 uHeatP;       // edge heat, cooling, rise, gas heat
uniform vec4 uCatch;       // conduction reach (texels), preheat, ignition temperature, how uneven
uniform vec4 uIgnite;      // uv xy, active, spot radius
uniform vec2 uGrow;        // how fast a lit cell comes up, edge width
uniform vec4 uLife;        // burn-down (s), peak, sustain, -
void main() {
  if (uReset > 0.5) { o = vec4(0.0); return; }
  vec4 s = texture(uPrev, vUv);
  float h = s.r, edge = s.g, alight = s.b, scorch = s.a;
  vec2 px = uTexel;

  vec2 world = uCard.xy + vUv * uCard.zw;
  vec2 g = vec2((world.x - uDom.x) / uDom.z, 1.0 - (world.y - uDom.y) / uDom.w);
  float gasT = texture(uGas, g).r;

  // ---- surface heat: diffuses, drifts up, cools; flames and the cursor heat it
  float hN = texture(uPrev, vUv - vec2(0.0, px.y)).r;
  float hS = texture(uPrev, vUv + vec2(0.0, px.y)).r;
  float hE = texture(uPrev, vUv + vec2(px.x, 0.0)).r;
  float hW = texture(uPrev, vUv - vec2(px.x, 0.0)).r;
  h += (hN + hS + hE + hW - 4.0 * h) * clamp(uDt * 60.0 * 0.2, 0.0, 0.24);
  h = mix(h, hS, clamp(uDt * uHeatP.z, 0.0, 0.6));
  h *= exp(-uDt * uHeatP.y);
  h += uDt * uHeatP.w * gasT;
  vec2 d = (vUv - uPtr.xy) * vec2(uAspect, 1.0);
  float near = dot(d, d) / (uPtrRadius * uPtrRadius);
  if (near < 9.0 && uPtr.z > 0.001) {
    float lump = 0.55 + 0.9 * (snoise(vUv * vec2(uAspect, 1.0) * 26.0 + vec2(0.0, -uTime * 3.0)) * 0.5 + 0.5);
    h += exp(-near) * lump * uPtr.z * uDt * uPtrP.x * (1.0 - smoothstep(uPtrP.z - 0.25, uPtrP.z, h));
  }

  // ---- the paper edge
  vec2 pc = vec2((vUv.x - 0.5) * uAspect, 0.5 - vUv.y);
  vec2 n;
  float dE = sdCard(pc, 0.5 * uAspect, uCorner, n);
  float strip = smoothstep(-uGrow.y, -uGrow.y * 0.4, dE);
  // conduction runs along the edge (tangent), and evens out across it
  vec2 tan_ = vec2(-n.y, -n.x);   // card units (y up) to uv (y down), turned 90 degrees
  vec2 step_ = tan_ * uCatch.x * vec2(px.x, px.y);
  float a = texture(uPrev, vUv + step_).g;
  float b = texture(uPrev, vUv - step_).g;
  float across = texture(uPrev, vUv + vec2(n.x, -n.y) * px * 2.0).g + texture(uPrev, vUv - vec2(n.x, -n.y) * px * 2.0).g;
  float k = min(0.45, uDt * 60.0 * 0.4);
  edge += (a + b - 2.0 * edge) * k + (across - 2.0 * edge) * k * 0.3;
  // heat lost to the air, and gained from any hot gas passing over it
  edge *= exp(-uDt * 2.2);
  edge += uDt * uCatch.y * max(gasT - edge * 0.4, 0.0);

  // the spot the cursor came in over
  vec2 di = (vUv - uIgnite.xy) * vec2(uAspect, 1.0);
  if (uIgnite.z > 0.5 && dot(di, di) < uIgnite.w * uIgnite.w) edge = max(edge, 3.0);

  // catch at a point that varies along the edge, then come up gradually, and never go out
  if (alight == 0.0 && strip > 0.4 && edge > uCatch.z * 0.2) {
    float uneven = fbm3(vUv * vec2(uAspect, 1.0) * 14.0 + uSeed * 1.7) * 0.5 + 0.5;
    if (edge > uCatch.z * (1.0 + uCatch.w * (uneven - 0.5) * 1.6)) alight = -0.98;
  }
  if (alight < 0.0) {
    alight += uDt * uGrow.x;
    if (alight >= 0.0) alight = 1.0;
  } else if (alight > 0.0) {
    // never quite out: it settles at the sustain level for good. A long burn-down takes
    // off less per frame than a half float can hold, which would round to nothing and
    // stall it, so the remainder is rounded at random: right on average
    float ulp = exp2(floor(log2(alight)) - 10.0);
    float loss = alight * (1.0 - exp(-uDt / uLife.x)) / ulp;
    float whole = floor(loss);
    alight = max(alight - ulp * (whole + step(hash12(gl_FragCoord.xy + fract(uTime * 0.37) * 211.0), loss - whole)), 0.001);
  }
  if (strip <= 0.4) alight = 0.0;
  float now = intensity(alight, uLife);
  // a lit edge stays hot: that is what it conducts onward
  edge = max(edge, now * 1.6) * smoothstep(0.0, 0.3, strip);

  h += uDt * uHeatP.x * now;
  scorch = max(scorch, smoothstep(0.45, 1.9, h) * 1.6);
  o = vec4(max(h, 0.0), edge, alight, scorch);
}`;

// V2's paper, over the whole card: r surface heat · g how far burnt through (1 is a hole) ·
// b burning state (as above) · a char (past about 1 it's black).
const PAPER = /* glsl */ `${HEAD}
${LIFE}
${HOLE}
${RECTS}
uniform sampler2D uPrev;
uniform sampler2D uGas;
uniform vec2 uTexel;
uniform vec2 uRes;
uniform vec4 uDom;
uniform vec4 uCard;
uniform float uDt;
uniform float uAspect;
uniform float uCorner;
uniform float uSeed;
uniform float uTime;
uniform float uReset;
uniform vec4 uPtr;         // uv xy, hover strength, at rest
uniform float uPtrRadius;
uniform vec4 uPtrP;        // heat rate, -, cap, -
uniform vec4 uHeatP;       // edge heat, cooling, rise, gas heat
uniform vec4 uCatch;       // spread (per second), preheat, inward factor, how uneven
uniform vec4 uIgnite;      // uv xy, active, spot radius
uniform vec2 uGrow;        // how fast a lit cell comes up, rim width
uniform vec4 uLife;        // burn-down (s), peak, sustain, -
uniform vec4 uEat;         // hole depth, char band (card heights), burn-through rate, how hot the cursor must make it
uniform vec4 uPage;        // the page under the cards: how fast it creeps cold (share of hot), how fast it spreads hot (/s), the heat it takes, how much its flames speed it up the page
uniform float uPageBurn;   // how much faster the page burns through than the card
void main() {
  if (uReset > 0.5) { o = vec4(0.0); return; }
  vec2 world = uCard.xy + vUv * uCard.zw;
  // only what's on a burning surface has anything to do. (It carries on a few texels past the
  // edge, so reads at the very edge see burnt paper on both sides, not a faint rim.)
  vec2 n;
  float sd = sdCards(world, n);
  // the page is heavier paper than the card on it: it burns all the way through, but only
  // catches once the fire beside it has made it hot
  bool page = onPage(world, sd);
  if (sd > 8.0 && !page) { o = vec4(0.0); return; }
  vec4 s = texture(uPrev, vUv);
  float h = s.r, burnt = s.g, state = s.b, ch = s.a;
  vec2 px = uTexel;

  vec2 g = vec2((world.x - uDom.x) / uDom.z, 1.0 - (world.y - uDom.y) / uDom.w);
  float gasT = texture(uGas, g).r;

  // ---- surface heat, as in V1
  float hN = texture(uPrev, vUv - vec2(0.0, px.y)).r;
  float hS = texture(uPrev, vUv + vec2(0.0, px.y)).r;
  float hE = texture(uPrev, vUv + vec2(px.x, 0.0)).r;
  float hW = texture(uPrev, vUv - vec2(px.x, 0.0)).r;
  h += (hN + hS + hE + hW - 4.0 * h) * clamp(uDt * 60.0 * 0.2, 0.0, 0.24);
  h = mix(h, hS, clamp(uDt * uHeatP.z, 0.0, 0.6));
  h *= exp(-uDt * uHeatP.y);
  h += uDt * uHeatP.w * gasT;
  vec2 dp = (vUv - uPtr.xy) * uCard.zw / 616.0;
  float nearP = dot(dp, dp) / (uPtrRadius * uPtrRadius);
  if (nearP < 9.0 && uPtr.z > 0.001) {
    float lump = 0.55 + 0.9 * (snoise(vUv * vec2(uAspect, 1.0) * 26.0 + vec2(0.0, -uTime * 3.0)) * 0.5 + 0.5);
    h += exp(-nearP) * lump * uPtr.z * uDt * uPtrP.x * (1.0 - smoothstep(uPtrP.z - 0.25, uPtrP.z, h));
  }

  // ---- how deep the fire can go here: holes bite in unevenly, with a char band beyond
  // them, and some stretches of edge only ever char
  // (measured in 616ths of a px: every length here is a share of a 616 px tall card)
  float depth = page ? 0.0 : -sd / 616.0;
  vec2 q = vUv * uCard.zw / 616.0;
  // the cursor resting in one place is a heat source: past the burning point, it goes
  // (uPtr.w: it has actually come to rest. Heat alone isn't enough, or just dragging it over
  // paper the flames have already warmed would set that alight)
  bool underCursor = nearP < 5.0 && uPtr.w > 0.5;
  bool scorching = underCursor && h > uEat.w * 0.7;
  bool burningThrough = underCursor && h > uEat.w;
  bool mayBurn = state != 0.0 || scorching || depth < uEat.x * 2.6 + uEat.y * 1.5;
  // (cold page, nothing alight: nothing can happen here this step, and that's most of the page)
  if (page && state == 0.0 && !scorching) {
    if (burnt >= 1.0) mayBurn = false;
    else if (gasT < 0.04) {
      // (nothing alight or burnt beside it)
      vec2 a1 = texture(uPrev, vUv + vec2(px.x * 2.5, 0.0)).gb, a2 = texture(uPrev, vUv - vec2(px.x * 2.5, 0.0)).gb;
      vec2 a3 = texture(uPrev, vUv + vec2(0.0, px.y * 2.5)).gb, a4 = texture(uPrev, vUv - vec2(0.0, px.y * 2.5)).gb;
      vec2 nb = abs(a1) + abs(a2) + abs(a3) + abs(a4);
      if (nb.x + nb.y < 1e-3) mayBurn = false;
    }
  }
  if (mayBurn) {
    float fine = fbm3(q * 17.0 + uSeed * 2.1) * 0.5 + 0.5;
    float holeTo = page ? 1e3 : holeLimit(q, uSeed, uEat.x);
    float charTo = holeTo + uEat.y * (0.45 + 1.1 * fine);
    if (scorching && state == 0.0 && burnt < 1.0) state = -0.98;

    // ---- catching: from burning neighbours at random, which makes a ragged front, and
    // from hot gas passing over the rim, which makes it climb
    if (state == 0.0 && burnt < 1.0 && depth < charTo) {
      float a = hash12(gl_FragCoord.xy + 1.7) * 6.2832;
      vec2 r1 = vec2(cos(a), sin(a)) * 2.5 * px;
      vec2 r2 = vec2(-r1.y * px.x / px.y, r1.x * px.y / px.x);
      float near = step(1e-3, abs(texture(uPrev, vUv + r1).b)) + step(1e-3, abs(texture(uPrev, vUv - r1).b))
                 + step(1e-3, abs(texture(uPrev, vUv + r2).b)) + step(1e-3, abs(texture(uPrev, vUv - r2).b));
      float rim = 1.0 - smoothstep(uGrow.y * 0.5, uGrow.y, depth);
      // paper the fire has already burnt past on both sides doesn't get left behind as a sliver
      float past = texture(uPrev, vUv + r1).g + texture(uPrev, vUv - r1).g + texture(uPrev, vUv + r2).g + texture(uPrev, vUv - r2).g;
      float rate = uCatch.x * (near * 0.25 * mix(uCatch.z, 1.0, rim) + step(depth < 0.016 ? 0.35 : 1.2, past)) * mix(1.0, fine * 2.0, uCatch.w);
      rate += uCatch.y * rim * gasT * gasT;
      if (page) {
        // Heavier paper than the card: the card's edge can't light it until the flames have made
        // it hot (above the card first, where they go). Once it's going, it creeps across the
        // page by itself, and races wherever its own flames heat it
        float warm = smoothstep(uPage.z * 0.6, uPage.z * 1.4, h * (0.7 + 0.6 * fine));
        float creep = uPage.x;
        if (sd < 6.0) {
          // right by the card, only the page burning through beside it counts, not the card: so
          // the card can't light it cold, and no ring of page is left round the card either
          creep = 0.0;
          vec2 nn_;
          past = 0.0;
          for (int k = 0; k < 4; k++) {
            vec2 off = k == 0 ? r1 : k == 1 ? -r1 : k == 2 ? r2 : -r2;
            vec2 w = uCard.xy + (vUv + off) * uCard.zw;
            if (onPage(w, sdCards(w, nn_))) past += texture(uPrev, vUv + off).g;
          }
        }
        // Only ever from paper alight beside it, so it's one front, moving: if flames could
        // light the page wherever they reached, they'd light more page, which makes more flame,
        // and a third of the page goes up at once, then dies. Flames passing over just make the
        // front move faster there, which is how it climbs. (And paper beside a hole goes, hot or not)
        rate = uPage.y * (near * 0.25 * mix(creep, 1.0, warm) * (1.0 + uPage.w * 3.0 * gasT) + step(1.2, past)) * mix(1.0, fine * 2.0, uCatch.w);
      }
      if (hash12(gl_FragCoord.xy + fract(uTime * 0.613) * 173.0) < rate * uDt) state = -0.98;
    }
    // the spot the cursor came in over
    vec2 di = (vUv - uIgnite.xy) * uCard.zw / 616.0;
    if (uIgnite.z > 0.5 && dot(di, di) < uIgnite.w * uIgnite.w && state == 0.0 && burnt < 1.0) state = -0.98;

    // ---- burning through, where it's allowed to; beyond that it just chars and smoulders
    if (state != 0.0 && burnt < 1.0) {
      if (depth < holeTo || burningThrough) burnt += uDt * uEat.z * (page ? uPageBurn : 1.0) * (0.45 + 1.1 * fine);
      ch += uDt * 0.9;
      if (burnt >= 1.0) { burnt = 1.0; state = 0.0; }
      // paper at the edge of a hole keeps flaring, however long it has been burning
      else if (state > 0.0) {
        float gone = max(max(texture(uPrev, vUv + vec2(px.x * 3.0, 0.0)).g, texture(uPrev, vUv - vec2(px.x * 3.0, 0.0)).g),
                         max(texture(uPrev, vUv + vec2(0.0, px.y * 3.0)).g, texture(uPrev, vUv - vec2(0.0, px.y * 3.0)).g));
        state = max(state, 0.75 * smoothstep(0.5, 0.95, gone));
      }
    }
  }
  if (state < 0.0) {
    state += uDt * uGrow.x;
    if (state >= 0.0) state = 1.0;
  } else if (state > 0.0) {
    float ulp = exp2(floor(log2(state)) - 10.0);
    float loss = state * (1.0 - exp(-uDt / uLife.x)) / ulp;
    float whole = floor(loss);
    state = max(state - ulp * (whole + step(hash12(gl_FragCoord.xy + fract(uTime * 0.37) * 211.0), loss - whole)), 0.001);
  }
  // (a piece lifting off cuts a gap under itself, which ends the burning there)
  if (burnt >= 0.999) state = 0.0;
  h += uDt * uHeatP.x * intensity(state, uLife);
  // heat alone only browns the paper; it takes being alight to turn it black
  ch = max(ch, smoothstep(0.45, 1.9, h) * 0.72);
  o = vec4(max(h, 0.0), burnt, state, min(ch, 2.0));
}`;

// How far a loose piece has come up off the page towards the eye (px), from how long it has been
// loose. The step and the drawing work it out the same way, so the state needs no slot for it
const LIFT = /* glsl */ `
float flakeLift(float life, float seed, vec4 fly, float lifetime) {
  if (fract(seed * 53.17) >= fly.x) return 0.0;
  float age = (1.0 - life) * lifetime * (0.5 + 0.5 * fract(seed * 17.3));
  float t = max(age - 0.2, 0.0);
  return min(fly.y * (0.6 + 0.8 * fract(seed * 29.3)) * t * min(t * 1.5, 1.0), fly.z * 0.9);
}
`;

// Pieces of char are made of the paper itself. A new piece lies flat with the exact pixels
// beneath it as its skin, so nothing changes on screen. It then curls up from its free end
// while its skin turns to burnt paper, and cuts a matching gap in the sheet under it. Once
// fully curled it has nothing holding it, and it goes: up on the hot air at first, then
// slipping down like a leaf. Rim pieces (a fixed share of the pool) curl and stay. Two texels each:
//   x, y, vx (attached: how far it has curled), vy
//   state, seed, phase, yaw
// state: 0 none · (0, 1] free, counting down its life · (1, 2] attached · 3 attached for good.
const FLAKE_STEP = /* glsl */ `${HEAD}
${RECTS}
${LIFT}
uniform vec4 uFly;
uniform sampler2D uPrev;
uniform sampler2D uVel;
uniform sampler2D uMat;
uniform vec4 uDom;
uniform vec4 uCard;
uniform vec2 uView;
uniform float uDt;
uniform float uTime;
uniform vec4 uFlake;       // spawn rate, lifetime (s), sink (px/s), flutter (px/s)
uniform vec4 uWind;        // wind (px/s), gusts, carried by the flames' air, share that stay on the edge
uniform vec2 uHold;        // seconds attached before breaking free, how fast they curl
uniform sampler2D uRoom;
uniform float uBlowOff;    // air speed that tears a curling piece away
uniform vec4 uPath;        // the cursor's path this step, y up: from, to
uniform vec4 uShove;       // its velocity (px/s, y up), reach (px), strength
vec4 mat(vec2 uv) {
  ivec2 ms = textureSize(uMat, 0);
  return texelFetch(uMat, clamp(ivec2(uv * vec2(ms)), ivec2(0), ms - 1), 0);
}
void main() {
  ivec2 me = ivec2(gl_FragCoord.xy);
  ivec2 base = ivec2(me.x & ~1, me.y);
  vec4 A = texelFetch(uPrev, base, 0);
  vec4 B = texelFetch(uPrev, base + ivec2(1, 0), 0);
  vec2 id = vec2(base) + 0.5;
  if (B.x <= 0.0) {
    vec3 r = vec3(hash12(id + fract(uTime * 0.731) * 91.0), hash12(id.yx + fract(uTime * 0.417) * 57.0), hash12(id * 1.7 + fract(uTime * 0.271) * 33.0));
    if (r.x < uFlake.x * uDt) {
      vec2 cuv = (randomOnPaper(r.x, r.yz) - uCard.xy) / uCard.zw;
      vec4 m = mat(cuv);
      // forms where the paper's alight next to where it's burning through
      vec2 t = 8.0 / vec2(textureSize(uMat, 0));
      vec2 grad = vec2(mat(cuv + vec2(t.x, 0.0)).g - mat(cuv - vec2(t.x, 0.0)).g, mat(cuv + vec2(0.0, t.y)).g - mat(cuv - vec2(0.0, t.y)).g);
      if (m.b != 0.0 && m.g < 0.75 && (m.g > 0.18 || length(grad) > 0.05)) {
        float seed = fract(r.y * 13.7 + r.z * 7.3 + r.x * 91.0);
        A = vec4(uCard.xy + cuv * uCard.zw, 0.0, 0.0);
        // most peel back over the paper, the way burning paper curls; some hang out over the hole
        float toHole = atan(-grad.y, grad.x) - 1.5708;
        float yaw = (length(grad) > 1e-3 ? toHole : seed * 6.283) + (fract(seed * 9.7) < 0.5 ? 3.1416 : 0.0) + (fract(seed * 3.1) - 0.5) * 0.9;
        // (flaps that stay get their own fixed share of the pool, so there are always pieces
        // left to fall)
        B = vec4((float(base.y) + 0.5) / 16.0 < uWind.w ? 3.0 : 2.0, seed, seed * 6.283, yaw);
      }
    }
  } else if (B.x > 1.0) {
    // attached: curls up as it burns, then lets go (or, when what held it is gone, falls)
    A.z = min(A.z + uDt * uHold.y, 1.0);
    vec2 cuv = (A.xy - uCard.xy) / uCard.zw;
    vec4 m = mat(cuv);
    if (B.x <= 2.0) B.x = max(B.x - uDt / (uHold.x * (0.4 + 1.2 * fract(B.y * 3.91))), 1.001);
    // it goes once it has curled free and its time's up, or when what held it has burnt
    // away, or when a gust gets under it
    vec2 gust_ = texture(uRoom, vec2(A.x / uView.x, 1.0 - A.y / uView.y)).xy;
    bool blown = B.x <= 2.0 && A.z > 0.25 && length(gust_) > uBlowOff * (0.7 + 0.6 * fract(B.y * 8.3));
    if ((B.x <= 1.001 && A.z >= 1.0) || m.g >= 0.99 || blown) { B.x = 1.0; A.zw = vec2(0.0); }
  } else {
    float seed = B.y;
    float mass = fract(seed * 7.31);
    vec2 g = vec2((A.x - uDom.x) / uDom.z, 1.0 - (A.y - uDom.y) / uDom.w);
    vec2 air = g.x > 0.0 && g.x < 1.0 && g.y > 0.0 && g.y < 1.0 ? texture(uVel, g).xy * uWind.z : vec2(0.0);
    // wind: a steady push that gusts, and turns as it goes
    float gust = 0.5 + uWind.y * snoise(vec2(uTime * 0.22, A.y * 0.002));
    vec2 eddy = vec2(snoise(A.xy * 0.006 + vec2(uTime * 0.2, seed)), snoise(A.xy * 0.006 + vec2(7.0 - uTime * 0.2, seed))) * 0.7;
    vec2 wind = (vec2(1.0, 0.0) * gust + eddy) * uWind.x;
    // falling like a leaf: it rocks, and slips sideways the way it's tilted
    // the room's air: light pieces are carried by it, and a push sets them tumbling
    vec2 room = texture(uRoom, vec2(A.x / uView.x, 1.0 - A.y / uView.y)).xy;
    float phase = B.z + uDt * (1.1 + 1.7 * fract(seed * 3.3) + length(room) * 0.012);
    vec2 want = air + room * (1.25 - 0.5 * mass) + wind + vec2(cos(phase) * uFlake.w * (0.5 + mass), -uFlake.z * (0.5 + mass) * (0.75 + 0.5 * abs(sin(phase))));
    vec2 v = A.zw + (want - A.zw) * (1.0 - exp(-uDt / (0.25 + 0.3 * mass)));
    // a passing hand: thin paper this light goes with it straight away, then coasts to a stop
    // (its own dials, so the flames can be tuned without changing this)
    float shoved = 0.0;
    if (dot(uShove.xy, uShove.xy) > 1.0 && uShove.w > 0.0) {
      vec2 me = vec2(A.x, uView.y - A.y);
      vec2 ab = uPath.zw - uPath.xy;
      vec2 off = me - (uPath.xy + ab * clamp(dot(me - uPath.xy, ab) / max(dot(ab, ab), 1e-3), 0.0, 1.0));
      shoved = exp(-dot(off, off) / (uShove.z * uShove.z));
      v += (uShove.xy * uShove.w * (1.25 - 0.5 * mass) - v) * shoved * (1.0 - exp(-uDt * 16.0));
    }
    A = vec4(A.xy + vec2(v.x, -v.y) * uDt, v);
    B.x -= uDt / (uFlake.y * (0.5 + 0.5 * fract(seed * 17.3)));
    B.z = phase;
    // and a shove sets it spinning
    B.w += uDt * (fract(seed * 23.1) - 0.5) * (0.9 + length(room) * 0.012 + shoved * length(uShove.xy) * 0.02);
    if (A.y > uView.y + 80.0 || A.y < -80.0 || A.x < -80.0 || A.x > uView.x + 80.0) B.x = 0.0;
    // gone past the eye: free the slot for a new piece
    if (B.x > 0.0 && flakeLift(B.x, seed, uFly, uFlake.y) > uFly.z * 0.88) B.x = 0.0;
  }
  o = (me.x & 1) == 0 ? A : B;
}`;

// Each piece is a real curved sheet: a small mesh rolled round a cylinder, with a cross
// curve and a twist, turned in 3D. Nothing is squashed to fake a rotation.
const FLAKE_GRID = 8;
const FLAKE_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uState;
uniform sampler2D uGlow;
uniform sampler2D uMat;
uniform vec4 uCard;
uniform vec2 uView;
uniform vec4 uLook;        // biggest piece (px), share of small pieces, rim piece size, curl
uniform vec2 uAtlas;       // pieces in the atlas: curled, all
uniform float uRimShare;
uniform highp int uPass;         // 0 the piece · 1 again over the fire (loose ones) · 2 its shadow · 3 the gap it cuts · 4 ember light
uniform vec4 uFly;         // share that come up off the page at you, how fast (px/s), how far away the eye is (px), shadow strength
uniform float uFlakeLife;  // seconds a loose piece lives, at most
out float vBlur;           // out of focus (pieces), or how soft (shadows): mip levels
out vec2 vUv;
out vec3 vN;
out vec3 vT;
out float vHot;
out vec2 vHotDir;
out vec2 vQ;
out vec3 vGlow;
out float vSeed;
out vec2 vRest;
out float vSkin;
out float vVal;
out vec2 vGapUv;
out vec2 vGapPx;
const vec2 CORNERS[6] = vec2[6](vec2(0, 0), vec2(1, 0), vec2(0, 1), vec2(0, 1), vec2(1, 0), vec2(1, 1));
const int N = ${FLAKE_GRID};
${LIFT}
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1, 0, 0, 0, c, s, 0, -s, c); }
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0, -s, 0, 1, 0, s, 0, c); }
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0, -s, c, 0, 0, 0, 1); }
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vBlur = 0.0;
  ivec2 ts = textureSize(uState, 0);
  int idx = gl_InstanceID * 2;
  ivec2 at = ivec2(idx % ts.x, idx / ts.x);
  vec4 A = texelFetch(uState, at, 0);
  vec4 B = texelFetch(uState, at + ivec2(1, 0), 0);
  if (B.x <= 0.0) return;
  bool attached = B.x > 1.0;
  float progress = attached ? A.z : 1.0;
  // how far it has settled into falling, from the moment it let go
  float rel = attached ? 0.0 : smoothstep(0.0, 0.1, 1.0 - B.x);
  if (uPass == 1 && attached) return;
  if (uPass == 2 && attached && progress < 0.02) return;
  if (uPass == 2 && !attached && uFly.w <= 0.0) return;
  if (uPass == 3 && (!attached || B.x > 2.5 || progress < 0.55)) return;

  float seed = B.y;
  vSeed = seed;
  // Some loose pieces don't just fall: the hot air throws them up off the page, towards you.
  // How high (px off the page, towards the eye) follows from how long it has been loose
  float lift = attached ? 0.0 : flakeLift(B.x, seed, uFly, uFlakeLife);
  // (past the eye: nothing to draw)
  if (lift > uFly.z * 0.88) return;
  float m = fract(seed * 7.31);
  float k2 = fract(seed * 37.7);
  float k3 = fract(seed * 61.3);
  // these never change over a piece's life: no jump when it lets go
  bool rim = (float(at.y) + 0.5) / float(ts.y) < uRimShare;
  float count = rim ? uAtlas.x : uAtlas.y;
  float cell = floor(fract(seed * 19.91) * count);
  vec2 cr = vec2(mod(cell, 8.0), floor(cell / 8.0));
  float size = rim ? uLook.z * (0.45 + 0.75 * k2) : 1.4 + uLook.x * pow(m, uLook.y);

  // this vertex, on the flat sheet
  int q = gl_VertexID / 6;
  vec2 c = CORNERS[gl_VertexID % 6];
  vec2 uv = (vec2(q % N, q / N) + c) / float(N);
  vUv = (cr + uv) / vec2(8.0, 6.0);
  vec2 f = uv * 2.0 - 1.0;
  f.y = -f.y;
  vQ = f;

  // where this bit of the piece was, lying flat in the paper
  vec3 flat_ = rotZ(B.w) * vec3(f.x, f.y + 1.0, 0.0) * size;
  vec2 rest = A.xy + flat_.xy * vec2(1.0, -1.0);
  vRest = vec2(rest.x / uView.x, 1.0 - rest.y / uView.y);
  vSkin = attached ? 1.0 - smoothstep(0.04, 0.5, progress) : 0.0;

  if (uPass == 3) {
    // the gap: where it lay, opening as it lifts
    vVal = smoothstep(0.55, 1.0, progress);
    vec2 cuv = (rest - uCard.xy) / uCard.zw;
    vGapUv = cuv;
    vGapPx = rest;
    gl_Position = vec4(cuv * 2.0 - 1.0, 0.0, 1.0);
    return;
  }

  // rolled round a cylinder from its hinge, with a cross curve and a twist
  float kappa = max(uLook.w * progress * (0.8 + 1.4 * k3), 0.02);
  float along = f.y + 1.0 - rel;
  float th = kappa * along;
  vec3 pos = vec3(f.x, sin(th) / kappa, (1.0 - cos(th)) / kappa);
  vec3 nor = vec3(0.0, -sin(th), cos(th));
  float cross_ = (k2 - 0.5) * 0.9 * progress;
  float twist = (k3 - 0.5) * 0.7 * progress;
  pos.z += cross_ * f.x * f.x + twist * f.x * along;
  nor.x -= 2.0 * cross_ * f.x + twist * along;
  nor.y -= twist * f.x;
  nor = normalize(nor);

  // on the edge it tilts up as it curls; loose, it rocks, easing in from that same pose
  float pitch = 0.75 * sin(B.z) + 0.3 * sin(B.z * 0.47 + k2 * 6.28);
  float roll = 0.75 * sin(B.z * 0.71 + k3 * 6.28);
  mat3 R = rotZ(B.w) * rotX(mix(-0.25 * progress, pitch, rel)) * rotY(roll * rel);
  vec3 w = R * pos * size;
  vN = R * nor;
  vT = R * vec3(1.0, 0.0, 0.0);
  // a little perspective, and a lot for a piece coming up at you: it grows, and slides away
  // from the middle of the screen, the way things do as they come close
  float persp = 900.0 / (900.0 - w.z * 6.0);
  float eye = max(uFly.z, 1.0);
  float near = eye / (eye - lift);
  vec2 mid = uView * 0.5;
  vec2 px = mid + (A.xy - mid) * near + w.xy * persp * near * vec2(1.0, -1.0);
  float closeness = lift / eye;
  vBlur = 3.2 * smoothstep(0.2, 0.75, closeness);
  if (uPass == 2) {
    if (attached) {
      // its shadow on the paper, pulling away as it lifts
      px += vec2(1.5, 3.5) * progress * (0.5 + size * 0.06);
      vVal = 0.32 * smoothstep(0.02, 0.5, progress);
      vBlur = 3.5;
    } else {
      // a loose piece's shadow, on the page under it: the light is above and to the left, so
      // the higher it is the further down and right it falls, the bigger and softer it gets, and
      // the fainter. (Falling ones are just above the paper; ones coming at you go way up)
      float h = lift + 16.0;
      float spread_ = 1.0 + h / 380.0;
      px = A.xy + w.xy * spread_ * vec2(1.0, -1.0) + vec2(0.32, 0.78) * h * 0.55;
      vVal = uFly.w * 0.55 * exp(-h / 520.0) * smoothstep(0.0, 0.1, 1.0 - B.x);
      vBlur = 3.0 + min(h / 140.0, 3.5);
    }
  } else {
    // over the fire, loose pieces come in slowly, so they never suddenly block it; and one
    // that has come right up to the eye goes past it
    vVal = (uPass == 1 ? smoothstep(0.0, 0.14, 1.0 - B.x) : 1.0) * (1.0 - smoothstep(0.62, 0.88, closeness));
  }
  vec2 ndc = px / uView * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, clamp(-w.z / 400.0 - closeness * 0.8, -0.99, 0.99), 1.0);

  // how hot it is: on the edge, as hot as the paper under it; free, cooling as it goes
  vec2 cuv = (A.xy - uCard.xy) / uCard.zw;
  ivec2 ms = textureSize(uMat, 0);
  float paper = texelFetch(uMat, clamp(ivec2(cuv * vec2(ms)), ivec2(0), ms - 1), 0).b;
  vHot = attached ? clamp(abs(paper) * 1.15, 0.0, 1.0) : smoothstep(0.62, 1.0, B.x);
  float ha = seed * 41.0;
  vHotDir = vec2(cos(ha), sin(ha));
  // lit by whatever fire is near it
  vGlow = texture(uGlow, vec2(A.x / uView.x, 1.0 - A.y / uView.y)).rgb * 0.2;
}`;

const FLAKE_FS = /* glsl */ `#version 300 es
${COMMON}
${PALETTE}
${HOLE}
${RECTS}
in vec2 vUv;
in vec3 vN;
in vec3 vT;
in float vHot;
in vec2 vHotDir;
in vec2 vQ;
in vec3 vGlow;
in float vSeed;
in vec2 vRest;
in float vSkin;
in float vVal;
out vec4 o;
uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
uniform sampler2D uScene;
uniform float uLight;
uniform highp int uPass;
uniform float uTime;
uniform float uHotEdge;
uniform vec4 uGap;         // page size, seed, hole depth
in vec2 vGapUv;
in vec2 vGapPx;
in float vBlur;
void main() {
  // the shadow: its silhouette from far down the mip chain, so it's soft
  if (uPass == 2) { o = vec4(0.0, 0.0, 0.0, textureLod(uAlbedo, vUv, vBlur).a * vVal); return; }
  // (a piece right up close is out of focus: soft all over, and soft at its edge)
  float dof = uPass == 3 ? 0.0 : vBlur / 3.2;
  vec4 alb = uPass == 3 ? texture(uAlbedo, vUv) : texture(uAlbedo, vUv, vBlur);
  float cut = mix(0.32, 0.08, dof);
  if (alb.a < cut) discard;
  if (uPass == 3) {
    // a gap only opens where the paper was going to burn through anyway
    vec2 n_;
    float sdc = sdCards(vGapPx, n_);
    float depth = -sdc / 616.0;
    if (!onPage(vGapPx, sdc) && (depth < 0.0 || depth >= holeLimit(vGapUv * uGap.xy / 616.0, uGap.z, uGap.w))) discard;
    o = vec4(0.0, vVal, 0.0, 0.0);
    return;
  }
  float a = smoothstep(cut, mix(0.62, 0.75, dof), alb.a) * mix(1.0, 0.9, dof);
  vec3 nm = texture(uNormal, vUv, vBlur).rgb;

  // ember: it burns in from its torn edges, hottest down one side
  float edge = nm.b;
  float side = smoothstep(-0.3, 0.8, dot(normalize(vQ + 1e-3), vHotDir));
  float fl = 0.6 + 0.4 * sin(uTime * (3.0 + 9.0 * vSeed) + vUv.x * 60.0 + vUv.y * 40.0);
  float lum = dot(alb.rgb, vec3(0.3, 0.6, 0.1));
  float rim = (1.0 - smoothstep(0.0, 0.42, edge + (1.0 - vHot) * 0.35)) * side * vHot * uHotEdge;
  float ember = rim * fl * (0.55 + 0.9 * lum);
  vec3 glow = pal(clamp(0.28 + 0.62 * ember, 0.0, 0.92)) * ember * 3.2;
  if (uPass == 4) { o = vec4(glow * vVal, 0.0); return; }

  // lit as a surface, two sided, by a soft key from above and the fire close by
  vec3 n = normalize(gl_FrontFacing ? vN : -vN);
  vec3 t = normalize(vT - n * dot(vT, n));
  vec3 b = cross(n, t);
  n = normalize(n + t * (nm.r - 0.5) * 2.2 + b * (nm.g - 0.5) * 2.2);
  float key = max(dot(n, normalize(vec3(-0.32, 0.62, 0.72))), 0.0);
  float under = max(dot(n, normalize(vec3(0.15, -0.8, 0.55))), 0.0);
  vec3 lit = alb.rgb * (0.62 + 1.15 * key);
  if (uLight < 0.5) lit += alb.rgb * vGlow * vec3(1.0, 0.72, 0.5) * (0.6 + 2.4 * under) * 3.0;
  // the sheet's underside is darker
  if (!gl_FrontFacing) lit *= 0.72;
  lit = mix(lit, toSRGB(pal(0.6) * 1.4), clamp(rim * 1.1, 0.0, 0.92));
  lit += toSRGB(glow) * ember;
  if (uPass == 1) {
    // directly to the screen, which is sRGB
    float aa = a * vVal;
    o = vec4(lit * aa, aa);
    return;
  }
  // into the linear scene: at first it's just the pixels it's lying on
  vec3 c = toLinear(clamp(lit, 0.0, 1.0));
  if (vSkin > 0.001) c = mix(c, texture(uScene, vRest).rgb, vSkin);
  a *= vVal;
  o = vec4(c * a, a);
}`;

// Gas to light. Into the half-resolution HDR target the bloom and composite read.
const LIGHT = /* glsl */ `${HEAD}
${PALETTE}
uniform sampler2D uGas;
uniform vec2 uGasSize;
uniform vec4 uDom;
uniform vec2 uView;
uniform float uLight;
uniform float uSeed;
uniform float uTime;
uniform vec4 uFlameB;      // intensity, core, temperature, glow point
#ifdef CHARRED
${RECTS}
uniform sampler2D uMat;
uniform vec4 uCard;
uniform float uEmberLight;
#endif
vec3 emission(float T) {
  float Tc = clamp(T * uFlameB.z, 0.0, 1.0);
  // gas only glows once it's hot enough, so flames end at their tips instead of trailing
  // off as smoke
  return pal(Tc) * smoothstep(uFlameB.w * 0.45, uFlameB.w, T) * (0.55 + 2.1 * uFlameB.y * smoothstep(0.55, 1.0, Tc));
}
void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uView;
  vec2 g = vec2((px.x - uDom.x) / uDom.z, 1.0 - (px.y - uDom.y) / uDom.w);
  if (g.x <= 0.0 || g.x >= 1.0 || g.y <= 0.0 || g.y >= 1.0) { o = vec4(0.0); return; }
  float T = textureBicubic(uGas, g, uGasSize).r;
  if (T > uFlameB.w * 0.5) {
    // A little waviness at the rim of each tongue without splitting its core.
    vec2 rim = px * vec2(0.044, 0.025) + vec2(uSeed, uTime * 1.9);
    T += snoise(rim) * 0.083 * (1.0 - smoothstep(0.62, 0.96, T));
  }
  vec3 E = emission(T) * uFlameB.x;
#ifdef CHARRED
  // the glowing edge lights the air round it too
  vec2 cuv = (px - uCard.xy) / uCard.zw;
  if (cuv.x > 0.0 && cuv.x < 1.0 && cuv.y > 0.0 && cuv.y < 1.0) {
    vec4 m = texture(uMat, cuv);
    float eat = smoothstep(0.3, 0.72, m.g) * (1.0 - smoothstep(0.82, 0.96, m.g));
    // (only on the paper itself: the sim runs a few cells past the edge, and that mustn't show)
    vec2 n_;
    float onPaper = 1.0 - smoothstep(-3.0, 0.0, sdRects(px, n_));
    E += pal(0.42) * eat * onPaper * clamp(abs(m.b) * 1.2, 0.0, 1.0) * uEmberLight;
  }
#endif
  if (uLight > 0.5) {
    // painted, on a light page: deep red at the thin edges, the core held at gold
    float cov = smoothstep(0.02, 0.5, T) * clamp(uFlameB.x, 0.0, 1.3);
    o = vec4(pal(clamp((0.28 + T * 0.62) * uFlameB.z, 0.0, 0.8)) * cov, cov);
  } else {
    o = vec4(E, 0.0);
  }
}`;

// Sparks are particles: they come off the lit edge, ride the same air as the flames, and
// keep climbing after the flames have died. One texel per spark: x, y (CSS px), life, seed.
const SPARK_STEP = /* glsl */ `${HEAD}
#ifdef CHARRED
${RECTS}
#endif
uniform sampler2D uPrev;
uniform sampler2D uVel;
uniform sampler2D uMat;
uniform vec4 uDom;
uniform vec4 uCard;
uniform float uDt;
uniform float uTime;
uniform vec4 uSpark;       // spawn rate, lifetime (s), lift (px/s), drift (px/s)
uniform float uDraft;
uniform sampler2D uWind;
uniform vec2 uView;
void main() {
  vec4 s = texelFetch(uPrev, ivec2(gl_FragCoord.xy), 0);
  float seed = s.w > 0.0 ? s.w : hash12(gl_FragCoord.xy + 3.1);
  float life = s.z;
  vec2 pos = s.xy;
  if (life <= 0.0) {
    // a dead spark may catch again, from a random point on the outline, if that's alight
    vec2 r = vec2(hash12(gl_FragCoord.xy + fract(uTime * 0.731) * 91.0), hash12(gl_FragCoord.yx + fract(uTime * 0.417) * 57.0));
    if (r.x < uSpark.x * uDt) {
      float t = r.y * 2.0 * (uCard.z + uCard.w);
      vec2 q = t < uCard.z ? vec2(t, 0.0) : t < uCard.z + uCard.w ? vec2(uCard.z, t - uCard.z)
             : t < 2.0 * uCard.z + uCard.w ? vec2(t - uCard.z - uCard.w, uCard.w) : vec2(0.0, t - 2.0 * uCard.z - uCard.w);
#ifdef CHARRED
      q = randomOnPaper(r.x, vec2(r.y, fract(r.y * 57.31 + r.x * 311.7))) - uCard.xy;
      vec2 cuv = q / uCard.zw;
#else
      vec2 cuv = clamp(q / uCard.zw, vec2(0.012), vec2(0.988));
#endif
      ivec2 ms = textureSize(uMat, 0);
      float state = texelFetch(uMat, clamp(ivec2(cuv * vec2(ms)), ivec2(0), ms - 1), 0).b;
      // fresh fire throws far more sparks than a settled burn
      if (state != 0.0 && (state < 0.0 || fract(seed * 31.7 + r.y * 7.0) < 0.2 + 0.8 * state)) {
        pos = uCard.xy + q;
        life = 1.0;
        seed = fract(seed * 7.13 + r.y);
      }
    }
  } else {
    vec2 g = vec2((pos.x - uDom.x) / uDom.z, 1.0 - (pos.y - uDom.y) / uDom.w);
    vec2 air = g.x > 0.0 && g.x < 1.0 && g.y > 0.0 && g.y < 1.0 ? texture(uVel, g).xy : vec2(0.0);
    float wander = snoise(vec2(seed * 91.0, uTime * (0.6 + seed)));
    // Fine ash rises more slowly than the brighter sparks.
    vec2 room = texture(uWind, vec2(pos.x / uView.x, 1.0 - pos.y / uView.y)).xy;
    float ash = step(0.62, fract(seed * 12.37));
    vec2 v = air * 0.85 + room * 1.1 + vec2(wander * uSpark.w,
      uDraft * mix(1.0, 0.48, ash) + uSpark.z * mix(0.7 + 0.6 * seed, 0.18, ash));
    pos += vec2(v.x, -v.y) * uDt;
    life -= uDt / (uSpark.y * (0.4 + 0.6 * fract(seed * 13.7)));
  }
  o = vec4(pos, max(life, 0.0), seed);
}`;

const SPARK_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uState;
uniform vec2 uView;
uniform float uDpr;
uniform vec2 uLook;        // size (px radius), halo
out float vLife;
out float vSeed;
out float vRad;
void main() {
  ivec2 size = textureSize(uState, 0);
  vec4 s = texelFetch(uState, ivec2(gl_VertexID % size.x, gl_VertexID / size.x), 0);
  vLife = s.z;
  vSeed = s.w;
  float seed2 = fract(s.w * 5.37);
  vRad = uLook.x * (0.24 + 1.32 * pow(seed2, 2.0));
  // room for the halo round the dot
  float box = (vRad + 1.0 + vRad * 3.0 * min(uLook.y * 2.0, 1.0)) * 2.0;
  gl_PointSize = s.z > 0.0 ? box * uDpr : 0.0;
  vec2 ndc = s.xy / uView * 2.0 - 1.0;
  gl_Position = s.z > 0.0 ? vec4(ndc.x, -ndc.y, 0.0, 1.0) : vec4(2.0, 2.0, 0.0, 1.0);
}`;

const SPARK_FS = /* glsl */ `#version 300 es
${COMMON}
${PALETTE}
in float vLife;
in float vSeed;
in float vRad;
out vec4 o;
uniform float uDpr;
uniform float uTime;
uniform float uLight;
uniform float uOverlay;
uniform vec3 uLook2;       // halo, twinkle, temperature
void main() {
  float box = (vRad + 1.0 + vRad * 3.0 * min(uLook2.x * 2.0, 1.0));
  vec2 offset = (gl_PointCoord - 0.5) * 2.0 * box;
  float dist = length(offset);
  float aa = 0.75 / uDpr;
  if (fract(vSeed * 12.37) >= 0.62) {
    vec2 grain = rot2(vSeed * 53.0 + uTime * (1.0 + vSeed)) * offset;
    float edge = max(abs(grain.x + grain.y * 0.3), abs(grain.y) * 1.8);
    float alpha = (1.0 - smoothstep(vRad - aa, vRad + aa, edge)) * smoothstep(0.0, 0.24, vLife) * 0.6;
    vec3 color = mix(vec3(0.36, 0.34, 0.31), vec3(0.74, 0.56, 0.38), smoothstep(0.64, 1.0, vLife));
    o = vec4(color * alpha, alpha);
    return;
  }
  float core = 1.0 - smoothstep(vRad - aa, vRad + aa, dist);
  float halo = uLook2.x * exp(-dist * dist / (vRad * vRad * 3.0)) * smoothstep(box, box * 0.6, dist);
  float tw = 1.0 - uLook2.y * 0.5 * (1.0 + sin(uTime * (7.0 + vSeed * 40.0) + vSeed * 90.0));
  // they cool from yellow to red as they climb, and go out
  float temp = clamp(uLook2.z - 0.55 * (1.0 - vLife), 0.25, 1.0);
  float k = smoothstep(0.0, 0.18, vLife) * tw;
  vec3 c = toSRGB(pal(temp) * 1.6);
  float a = clamp(core + halo, 0.0, 1.0) * k;
  if (uLight > 0.5) o = vec4(toSRGB(pal(0.62)) * a, a);
  else {
    vec3 glow = c * (core + halo * 0.7) * k;
    o = vec4(glow, uOverlay * min(maxc(glow), 1.0));
  }
}`;

export function createCombustion(gl, gfx, { charred = false, pool = 1 } = {}) {
  const v = (src) => (charred ? src.replace('#version 300 es', '#version 300 es\n#define CHARRED') : src);
  const P = {
    wind: gfx.program(gfx.FULL_VERTEX, WIND),
    advect: gfx.program(gfx.FULL_VERTEX, ADVECT),
    curl: gfx.program(gfx.FULL_VERTEX, CURL),
    forces: gfx.program(gfx.FULL_VERTEX, FORCES),
    div: gfx.program(gfx.FULL_VERTEX, DIVERGENCE),
    jacobi: gfx.program(gfx.FULL_VERTEX, JACOBI_FS),
    grad: gfx.program(gfx.FULL_VERTEX, GRADIENT),
    gas: gfx.program(gfx.FULL_VERTEX, v(GAS)),
    material: gfx.program(gfx.FULL_VERTEX, charred ? PAPER : MATERIAL),
    light: gfx.program(gfx.FULL_VERTEX, v(LIGHT)),
    sparkStep: gfx.program(gfx.FULL_VERTEX, v(SPARK_STEP)),
    sparkDraw: gfx.program(SPARK_VS, SPARK_FS),
    ...(charred ? { flakeStep: gfx.program(gfx.FULL_VERTEX, FLAKE_STEP), flakeDraw: gfx.program(FLAKE_VS, FLAKE_FS) } : {}),
  };
  const { use, set, draw, bindTarget, target, free } = gfx;

  // one 32-bit texture for the sparks (their positions need the precision)
  // (pool: how many times the usual number of sparks and flakes, for a fire the size of a page)
  const SPARKS = 32 * pool * 16;
  const sparkFmt = { internal: gl.RGBA32F, type: gl.FLOAT };
  const sparkOK = !!gl.getExtension('EXT_color_buffer_float');
  const sparkTargets = sparkOK ? [target(32 * pool, 16, sparkFmt), target(32 * pool, 16, sparkFmt)] : [];
  for (const t of sparkTargets) {
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    bindTarget(t);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  // the smallest formats that hold each field: less memory, less bandwidth
  const small = gl.getExtension('EXT_color_buffer_float');
  const RG = small ? { internal: gl.RG16F, format: gl.RG, type: gl.HALF_FLOAT } : undefined;
  const R1 = small ? { internal: gl.R16F, format: gl.RED, type: gl.HALF_FLOAT } : undefined;

  // flakes: two texels each
  const FLAKES = 64 * pool * 16 / 2;
  const flakeTargets = sparkOK && charred ? [target(64 * pool, 16, sparkFmt), target(64 * pool, 16, sparkFmt)] : [];
  for (const t of flakeTargets) {
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    bindTarget(t);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  const dom = { x: 0, y: 0, w: 1, h: 1 };
  const q = { airCell: 3, gasCell: 1.5, pressure: 16, pressureScale: 1, room: 1 };
  let T = null;
  function allocate(w, h, keep = true) {
    const old = keep ? T : null;
    if (T && !old) Object.values(T).forEach(free);
    const vw = Math.max(8, Math.round(w / q.airCell));
    const vh = Math.max(8, Math.round(h / q.airCell));
    const gw = Math.max(8, Math.round(w / q.gasCell));
    const gh = Math.max(8, Math.round(h / q.gasCell));
    // pressure can run coarser than the air: much less work per iteration, at the cost of
    // softer, blobbier flames
    const pw = Math.max(8, Math.round(vw * q.pressureScale));
    const ph = Math.max(8, Math.round(vh * q.pressureScale));
    T = {
      velA: target(vw, vh, RG), velB: target(vw, vh, RG),
      pA: target(pw, ph, R1), pB: target(pw, ph, R1),
      div: target(pw, ph, R1), curl: target(vw, vh, R1),
      gasA: target(gw, gh), gasB: target(gw, gh),
    };
    for (const t of Object.values(T)) {
      bindTarget(t);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    if (old) {
      // the new grids start from what's burning now: the flames carry on, they don't blink out
      const carry = (a, b) => {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a.fb);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b.fb);
        gl.blitFramebuffer(0, 0, a.w, a.h, 0, 0, b.w, b.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      };
      carry(old.gasA, T.gasA);
      carry(old.velA, T.velA);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      Object.values(old).forEach(free);
    }
  }
  // the room's air: coarse, over the whole viewport
  const WIND_CELL = 12;
  let W = null;
  function sizeWind(view) {
    const w = Math.max(8, Math.round(view[0] / WIND_CELL));
    const h = Math.max(8, Math.round(view[1] / WIND_CELL));
    if (W && W.a.w === w && W.a.h === h) return;
    if (W) Object.values(W).forEach(free);
    W = { a: target(w, h, RG), b: target(w, h, RG), div: target(w, h, R1), p: target(w, h, R1), q: target(w, h, R1) };
    for (const t of Object.values(W)) {
      bindTarget(t);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }
  function stepWind(dt, view, fan) {
    sizeWind(view);
    const texel = [1 / W.a.w, 1 / W.a.h];
    const cell = view[0] / W.a.w;
    let t;
    bindTarget(W.b);
    use(P.wind);
    set({
      uWind: { tex: W.a.tex }, uView: view, uTexel: texel, uDt: dt, uLinger: fan.linger,
      uFrom: fan.from, uTo: fan.to, uPush: fan.push, uRadius: fan.radius, uGust: fan.gust, uBand: fan.band, uTime: fan.time,
    });
    draw();
    t = W.a; W.a = W.b; W.b = t;
    bindTarget(W.div);
    use(P.div);
    set({ uVel: { tex: W.a.tex }, uGas: { tex: gfx.blank }, uTexel: texel, uCell: cell, uExpansion: 0 });
    draw();
    use(P.jacobi);
    for (let i = 0; i < 10; i++) {
      bindTarget(W.q);
      P.jacobi.units = 0;
      set({ uP: { tex: W.p.tex }, uDiv: { tex: W.div.tex }, uTexel: texel, uCell: cell });
      draw();
      t = W.p; W.p = W.q; W.q = t;
    }
    bindTarget(W.b);
    use(P.grad);
    set({ uVel: { tex: W.a.tex }, uP: { tex: W.p.tex }, uTexel: texel, uCell: cell });
    draw();
    t = W.a; W.a = W.b; W.b = t;
  }

  const swap = (a, b) => {
    const t = T[a];
    T[a] = T[b];
    T[b] = t;
  };

  // the domain: room above the card for the flames, and to either side for them to wander
  let lastRect = null;
  function setDomain(rect) {
    lastRect = rect;
    if (charred) {
      // a layered page: the fire can be anywhere on it
      if (!T || Math.abs(rect.w - dom.w) > 0.5 || Math.abs(rect.h - dom.h) > 0.5) allocate(rect.w, rect.h);
      Object.assign(dom, { x: 0, y: 0, w: rect.w, h: rect.h });
      return;
    }
    const side = rect.w * 0.55 * q.room;
    const up = rect.h * 0.75 * q.room;
    const x = rect.x - side;
    const y = rect.y - up;
    const w = rect.w + 2 * side;
    const h = rect.h + up + rect.h * 0.08;
    if (!T || Math.abs(w - dom.w) > 0.5 || Math.abs(h - dom.h) > 0.5) allocate(w, h);
    Object.assign(dom, { x, y, w, h });
  }
  // the quality dials. Changing the grids restarts the gas; the paper keeps burning, so
  // the flames are back within a moment
  function configure({ airCell, gasCell, pressure, pressureScale, room }) {
    const regrid = airCell !== q.airCell || gasCell !== q.gasCell || pressureScale !== q.pressureScale;
    Object.assign(q, { airCell, gasCell, pressure, pressureScale, room });
    if (regrid && T) allocate(dom.w, dom.h);
    if (lastRect) setDomain(lastRect);
  }

  // one step of everything. p: see app.js
  function step(dt, sim, p) {
    const vel = T.velA;
    const cell = dom.w / vel.w;
    const texel = [1 / vel.w, 1 / vel.h];
    const domain = [dom.w, dom.h];
    const D = [dom.x, dom.y, dom.w, dom.h];

    // the room's air first: everything below feels it
    stepWind(dt, p.view, p.fan);

    // the card
    gfx.stepSim(sim, { uGas: { tex: T.gasA.tex }, uDom: D, uDt: dt, uTime: p.time, uSeed: p.seed, ...p.material, ...(charred ? p.rects : {}) }, P.material);

    // velocity
    bindTarget(T.velB);
    use(P.advect);
    set({ uVel: { tex: T.velA.tex }, uDomain: domain, uDt: dt, uDrag: p.drag, uDraft: p.draft, uTexel: texel, uViscosity: p.viscosity });
    draw();
    swap('velA', 'velB');

    bindTarget(T.curl);
    use(P.curl);
    set({ uVel: { tex: T.velA.tex }, uTexel: texel, uCell: cell });
    draw();

    bindTarget(T.velB);
    use(P.forces);
    set({
      uVel: { tex: T.velA.tex }, uCurl: { tex: T.curl.tex }, uGas: { tex: T.gasA.tex },
      uTexel: texel, uDomain: domain, uDt: dt, uTime: p.time, uSeed: p.seed,
      uBuoyancy: p.buoyancy, uVorticity: p.vorticity, uTurb: p.turbulence,
    });
    draw();
    swap('velA', 'velB');

    bindTarget(T.div);
    use(P.div);
    const pTexel = [1 / T.pA.w, 1 / T.pA.h];
    const pCell = dom.w / T.pA.w;
    set({ uVel: { tex: T.velA.tex }, uGas: { tex: T.gasA.tex }, uTexel: pTexel, uCell: pCell, uExpansion: p.expansion });
    draw();

    use(P.jacobi);
    for (let i = 0; i < q.pressure; i++) {
      bindTarget(T.pB);
      P.jacobi.units = 0;
      set({ uP: { tex: T.pA.tex }, uDiv: { tex: T.div.tex }, uTexel: pTexel, uCell: pCell });
      draw();
      swap('pA', 'pB');
    }

    bindTarget(T.velB);
    use(P.grad);
    set({ uVel: { tex: T.velA.tex }, uP: { tex: T.pA.tex }, uTexel: pTexel, uCell: pCell });
    draw();
    swap('velA', 'velB');

    // gas: moves with the velocity, burns, cools
    bindTarget(T.gasB);
    use(P.gas);
    set({
      uPrev: { tex: T.gasA.tex }, uVel: { tex: T.velA.tex }, uMat: { tex: sim.read.tex },
      uSize: [T.gasA.w, T.gasA.h], uDom: D, uCard: p.card, uRadius: p.radius,
      uDt: dt, uTime: p.time, uSeed: p.seed, uFuel: p.fuel, uCool: p.cool, uEdges: p.edges,
      uDiffuse: p.diffusion, uStepShare: p.stepShare, uCell: dom.w / T.gasA.w, uDraft: p.draft, uLife: p.life,
      uWind: { tex: W.a.tex }, uView: p.view, uOxygen: p.fan.oxygen, ...(charred ? p.rects : {}),
    });
    draw();
    swap('gasA', 'gasB');

    if (sparkOK) {
      bindTarget(sparkTargets[1]);
      use(P.sparkStep);
      set({
        uPrev: { tex: sparkTargets[0].tex }, uVel: { tex: T.velA.tex }, uMat: { tex: sim.read.tex },
        uDom: D, uCard: p.card, uDt: dt, uTime: p.time, uSpark: p.spark, uDraft: p.draft, uWind: { tex: W.a.tex }, uView: p.view, ...(charred ? p.rects : {}),
      });
      draw();
      sparkTargets.reverse();
    }
    if (flakeTargets.length) {
      bindTarget(flakeTargets[1]);
      use(P.flakeStep);
      set({
        uPrev: { tex: flakeTargets[0].tex }, uVel: { tex: T.velA.tex }, uMat: { tex: sim.read.tex },
        uDom: D, uCard: p.card, uView: p.view, uDt: dt, uTime: p.time, uFlake: p.flake, uWind: p.wind, uHold: p.hold, uRoom: { tex: W.a.tex }, uBlowOff: p.fan.blowOff, uPath: [...p.fan.from, ...p.fan.to], uShove: p.fan.shove, ...p.rects,
        uFly: p.look?.fly ?? [0, 0, 1400, 0],
      });
      draw();
      flakeTargets.reverse();
      cutGaps(sim, p.card, p.view, p.look);
    }
  }

  const PASS = { piece: 0, over: 1, shadow: 2, gap: 3, ember: 4 };
  function flakePass(pass, { view, light, pal, glow, scene, mat, card, look }) {
    use(P.flakeDraw);
    set({
      uState: { tex: flakeTargets[0].tex }, uGlow: { tex: glow }, uMat: { tex: mat }, uScene: { tex: scene },
      uAlbedo: { tex: textures.flakes }, uNormal: { tex: textures.flakesN },
      uCard: card, uView: view, uLight: light, uPal: pal, uLook: look.shape, uAtlas: textures.flakeCounts,
      uRimShare: look.rimShare, uGap: look.gap, uPass: { int: pass }, ...look.rects, uTime: look.time, uHotEdge: look.hotEdge,
      uFly: look.fly ?? [0, 0, 1400, 0], uFlakeLife: look.life ?? 30,
    });
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6 * FLAKE_GRID * FLAKE_GRID, FLAKES);
  }
  // onto the lit card, under the fire: shadows, then the curved pieces with a depth buffer,
  // so they fold over themselves and each other
  function drawPieces(o) {
    if (!flakeTargets.length || !textures) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    flakePass(PASS.shadow, o);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    flakePass(PASS.piece, o);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
  }
  // and the loose ones again over the fire, where they block its light as they pass
  function drawLoose(o) {
    if (!flakeTargets.length || !textures) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    flakePass(PASS.over, o);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
  }
  function drawEmbers(o) {
    if (!flakeTargets.length || !textures) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    flakePass(PASS.ember, o);
    gl.disable(gl.BLEND);
  }
  // each lifting piece opens a gap in the paper, the shape of itself
  function cutGaps(sim, card, view, look) {
    if (!flakeTargets.length || !textures) return;
    bindTarget(sim.read);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.colorMask(false, true, false, false);
    flakePass(PASS.gap, { view, light: 0, pal: null, glow: gfx.blank, scene: gfx.blank, mat: sim.write.tex, card, look });
    gl.colorMask(true, true, true, true);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
  }

  // the generated materials
  let textures = null;
  function makeTexture(img, wrap) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    return t;
  }
  function setMaterials(m) {
    textures = {
      char: makeTexture(m.char, gl.REPEAT),
      charN: makeTexture(m.charN, gl.REPEAT),
      ash: makeTexture(m.ash, gl.REPEAT),
      dust: makeTexture(m.dust, gl.REPEAT),
      flakes: makeTexture(m.flakes, gl.CLAMP_TO_EDGE),
      flakesN: makeTexture(m.flakesN, gl.CLAMP_TO_EDGE),
      flakeCounts: [17, 46],
    };
  }

  // on top of the finished image: crisp, round dots at full resolution
  function drawSparks(view, dpr, time, light, pal, look, overlay = false) {
    if (!sparkOK) return;
    use(P.sparkDraw);
    set({
      uState: { tex: sparkTargets[0].tex }, uView: view, uDpr: dpr, uTime: time, uLight: light, uPal: pal,
      uOverlay: overlay ? 1 : 0,
      uLook: [look.size, look.halo], uLook2: [look.halo, look.twinkle, look.temperature],
    });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.POINTS, 0, SPARKS);
    gl.disable(gl.BLEND);
  }

  // called with the fire target bound
  function drawLight(common, flameB) {
    use(P.light);
    set({
      uGas: { tex: T.gasA.tex }, uGasSize: [T.gasA.w, T.gasA.h], uDom: [dom.x, dom.y, dom.w, dom.h],
      uView: common.uView, uLight: common.uLight, uPal: common.uPal, uFlameB: flameB, uSeed: common.uSeed, uTime: common.uTime,
      ...(charred && common.sim ? { uMat: { tex: common.sim.read.tex }, uCard: common.uCard, uEmberLight: common.emberLight, ...common.rects } : {}),
    });
    draw();
  }

  return {
    domain: dom,
    setDomain,
    configure,
    step,
    drawLight,
    drawSparks,
    drawPieces,
    drawLoose,
    drawEmbers,
    get smokeTexture() {
      return T.gasA.tex;
    },
    setMaterials,
    get materials() {
      return textures;
    },
    // wipe the gas and the air (Extinguish)
    clear() {
      if (T) allocate(dom.w, dom.h, false);
      for (const t of [...sparkTargets, ...flakeTargets, ...(W ? Object.values(W) : [])]) {
        bindTarget(t);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    },
  };
}
