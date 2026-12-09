// The fire pass, rendered into a half-resolution HDR target that the bloom chain
// and the composite read.
//
// Fire is a temperature field T (0 cold … 1 white-hot) coloured through a
// temperature palette (deep red → orange → yellow → near-white), with emission
// rising steeply with T so the cores glow and bloom. The field is Firecards'
// flame (flame.js: distance envelope eroded by rising, domain-warped turbulence),
// with an extra warp layer and finer detail octaves for crisper licks.
//
// Output (premultiplied):
//   dark page:  rgb = emitted light (HDR), a = 0 (added onto the scene)
//   light page: rgb = pigment × coverage, a = coverage (painted onto the scene, since
//               light can't brighten white; the hottest core is held at gold)

import { COMMON, PALETTE } from './glsl.js';

export const FIRE = /* glsl */ `#version 300 es
${COMMON}
${PALETTE}
in vec2 vPx;
out vec4 o;

uniform vec4 uCard;      // card rect, CSS px
uniform float uRadius;
uniform float uTime;
uniform float uOpen;
uniform float uHeat;
uniform float uLight;
uniform float uSeed;
uniform int uEffect;     // 0 fire · 1 solar · 3 wind · 7 bloom
uniform int uMode;       // 0 aura (whole outline burns) · 1 burn (the burn map)
uniform vec4 uFlameA;    // height, height variation, thickness, taper
uniform vec4 uFlameB;    // intensity, core, temperature, flicker
uniform vec4 uFlameC;    // (unused), sway, curl, overlap
uniform vec4 uFlameD;    // tongue width, tongue length, detail, root erosion
uniform vec4 uFlameE;    // tip erosion, aura glow, aura radius, burn flame length
uniform sampler2D uSim;
uniform float uSimOK;
uniform vec4 uLighter;   // card units xy, pressed strength, radius

const vec4 SOLAR = vec4(7.0, 0.3, 1.0, 1.0);
const vec4 WIND = vec4(0.9, 4.3, 1.39, 0.33);
const vec4 BLOOM = vec4(0.32, 1.0, 1.0, 1.0);

float R_;  // card half-width (card units)

vec2 cardUV(vec2 p) { return vec2(p.x / (2.0 * R_) + 0.5, 0.5 - p.y); }
vec4 simAt(vec2 p, float lod) {
  vec2 uv = cardUV(p);
  if (uSimOK < 0.5 || uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec4(0.0);
  return textureLod(uSim, uv, lod);
}

// emitted light for a temperature: dim deep-red edges, a body of orange, a hot core
vec3 emission(float T) {
  float Tc = clamp(T * uFlameB.z, 0.0, 1.0);
  return pal(Tc) * smoothstep(0.0, 0.22, T) * (0.55 + 2.1 * uFlameB.y * smoothstep(0.55, 1.0, Tc));
}

// ------------------------------------------------------------ fire along the outline
// Two parts. A thin sheet of fire lies along the outline, licking at the sides and the
// bottom. Above the top edge, each column of the card sends up its own flame: the
// column's height is found exactly, so the flame is straight-sided and never wider than
// the card, however low or tall. Turbulence then eats it away, a little at its root and
// a lot at its tips, so it breaks into tongues and detached wisps.
float outlineFire(vec2 p, float r, float corner, float t, float boost) {
  vec2 q1 = vec2(p.x * 2.4, p.y * 1.7 - t * 0.85) + uSeed;
  vec2 w1 = vec2(fbm3(q1), fbm3(q1 + vec2(5.7, 1.3)));
  vec2 q2 = vec2(p.x * 7.0, p.y * 4.5 - t * 2.1) + uSeed * 2.0;
  vec2 w2 = vec2(snoise(q2), snoise(q2 + vec2(3.3, 7.1)));
  // the higher the flame, the more it sways and curls
  vec2 warp = w1 * vec2(0.07, 0.025) * uFlameC.y + w2 * vec2(0.018, 0.007) * uFlameC.z;

  vec2 s0 = p + warp * 0.25;
  vec2 nd;
  float skin = uFlameA.z * (1.0 + 0.6 * boost);
  float T = exp(-abs(sdCard(s0, r, corner, nd) + skin * 0.3) / skin);
  float hAt = 0.0;

  float above = p.y - 0.5;
  if (above > -0.03) {
    float colH = uFlameA.x * (1.0 + 0.5 * boost) * max(0.15, 1.0 + uFlameA.y * fbm3(vec2(p.x * 3.0 + uSeed, t * 0.22)));
    float fk = clamp(above / colH, 0.0, 1.0);
    vec2 sc = p + warp * (0.25 + fk);
    sc.x *= 1.0 + uFlameA.w * fk;
    // the top edge under this column, round the corners too
    float rr = r * clamp(corner, 0.02, 1.0);
    float ax = abs(sc.x) - (r - rr);
    float topY = ax > 0.0 ? 0.5 - rr + sqrt(max(rr * rr - ax * ax, 0.0)) : 0.5;
    float h = max(sc.y - topY, 0.0);
    // shorter toward the corners, so the top isn't a flat wall
    float side = smoothstep(r * 0.45, r, abs(sc.x));
    float fk2 = clamp(h / (colH * (1.0 - 0.3 * side)), 0.0, 1.0);
    float inside = 1.0 - smoothstep(r - 0.035, r - 0.005, abs(sc.x));
    float v = (1.0 - fk2) * inside * smoothstep(-0.03, 0.0, sc.y - topY);
    if (v > T) { T = v; hAt = fk2; }
  }
  float tn = fbmG(vec2(p.x * uFlameD.x, p.y * uFlameD.y - t * 1.9) + uSeed * 1.37, uFlameD.z, 5) * 0.5 + 0.5;
  T = T * (0.62 + 0.55 * tn) - (1.0 - tn) * mix(uFlameD.w, uFlameE.x, hAt);
  float flick = 1.0 + uFlameB.w * 0.08 * snoise(vec2(t * 1.3, uSeed));
  return clamp(T * flick, 0.0, 1.0);
}

// ------------------------------------------------------------ fire from the burn map
// Flames rise from every burning cell (and from the lighter).
float burnFire(vec2 p, float t) {
  float L = 0.05 + 0.2 * uFlameE.w;
  vec2 q = vec2(p.x * 8.0, p.y * 5.0 - t * 2.2) + uSeed;
  vec2 w = vec2(fbm3(q), fbm3(q + vec2(4.1, 1.7)));
  float jitter = hash12(gl_FragCoord.xy + fract(t) * 91.0);
  float T = 0.0;
  float hAt = 0.0;
  for (int k = 0; k < 14; k++) {
    float fk = (float(k) + jitter) / 14.0;
    vec2 sp = p - vec2(0.0, fk * L) + w * vec2(0.06, 0.014) * uFlameC.y * (0.15 + fk * 1.3);
    vec4 s = simAt(sp, 1.0);
    float src = s.b * (1.05 - 0.7 * s.g) + max(s.r - 1.6, 0.0) * 0.2;
    vec2 dl = (sp - uLighter.xy) / max(uLighter.w, 1e-3);
    src = max(src, uLighter.z * exp(-dot(dl, dl)) * 1.1);
    float v = clamp(src, 0.0, 1.2) * (1.0 - fk * fk * 0.6);
    if (v > T) { T = v; hAt = fk; }
  }
  float tn = fbmG(vec2(p.x * uFlameD.x * 2.8, p.y * uFlameD.y * 3.0 - t * 2.9) + uSeed * 1.3, uFlameD.z, 5) * 0.5 + 0.5;
  T = T * (0.55 + 0.6 * tn) - (1.0 - tn) * mix(uFlameD.w, uFlameE.x, hAt);
  return clamp(T, 0.0, 1.0);
}

// ------------------------------------------------------------ the other elements
vec3 fxSolar(vec2 p, float d, float heat, float t) {
  float dd = max(d, 0.0);
  float ang = atan(p.x, p.y * 0.62);
  float a = ang * SOLAR.x / 6.2831853 * 6.0 + t * 0.12 * SOLAR.z;
  float rays = fbm3(vec2(a, t * 0.3 + uSeed)) * 0.5 + 0.5;
  float flick = snoise(vec2(ang * SOLAR.x * 0.9 - t * 0.35 * SOLAR.z, t * 0.55)) * 0.5 + 0.5;
  float ag = smoothstep(0.0, 1.0, uOpen);
  float len = SOLAR.y * (0.3 + 1.0 * rays * rays) * (0.7 + 0.6 * flick) * ag;
  float ray = exp(-dd / max(len, 1e-3)) * (0.45 + 0.55 * pow(rays, 2.5));
  float plasma = fbm3(vec2(ang * 4.0, dd * 14.0 - t * 1.1)) * 0.5 + 0.5;
  float corona = exp(-dd / ((0.018 + 0.02 * heat) * max(ag, 0.08))) * (0.55 + 0.45 * plasma) * SOLAR.w;
  float T = clamp(ray * 0.72 + corona, 0.0, 1.0);
  vec3 col = pal(T) * (0.45 + 1.1 * smoothstep(0.55, 1.0, T));
  col += pal(0.6) * exp(-dd / max(0.32 * ag, 0.01)) * 0.1;
  return col * heat;
}
vec3 fxWind(vec2 p, float d, float r, float heat, float t) {
  float dd = max(d, 0.0);
  vec2 q = vec2(p.x / (r + 0.02), p.y / 0.52);
  float rr = max(dot(q, q), 1.0);
  float psi = q.y * (1.0 - 1.0 / rr);
  float sx = p.x - t * WIND.x;
  float s = psi * WIND.y;
  float gust = mix(1.0, snoise(vec2(t * 0.35, s * 0.12 + uSeed)) * 0.5 + 0.5, WIND.w);
  float k1 = fbm3(vec2(s, sx * 1.3 + uSeed));
  float k2 = snoise(vec2(s * 3.1 + 5.0, (p.x - t * WIND.x * 1.35) * 3.4));
  float streak = smoothstep(0.42, 0.78, k1 * 0.5 + 0.5) * 0.7 + smoothstep(0.7, 0.95, k2 * 0.5 + 0.5) * 0.5;
  float ag = smoothstep(0.0, 1.0, uOpen);
  float env = exp(-dd / ((0.028 + 0.065 * WIND.z) * max(ag, 0.04))) * smoothstep(-0.015, 0.01, d);
  float wake = smoothstep(-0.05, 0.35, p.x) * exp(-dd / max(0.15 * ag, 0.01)) * 0.14 * ag;
  float T = clamp(streak * (env + wake) * gust * 0.75, 0.0, 1.0) * ag * (2.0 - ag);
  vec3 col = pal(0.2 + 0.8 * T) * T * (0.7 + 0.7 * T);
  col += pal(0.6) * exp(-dd / max(0.09 * ag, 0.01)) * 0.08;
  return col * heat;
}
vec4 bloomPetal(vec2 q, float ang, float len, float hw, float bend, float aa) {
  vec2 r = rot2(ang) * q;
  float u = r.y / len;
  float v = r.x - bend * len * u * u;
  float w = hw * pow(max(sin(3.14159 * pow(clamp(u, 0.0, 1.0), 0.72)), 0.0), 0.55);
  float e = w - abs(v);
  float cov = smoothstep(-aa, aa, e) * step(0.0, u) * step(u, 1.0);
  return vec4(cov, u, v / max(w, 1e-4), e);
}
vec3 fxBloom(vec2 p, float d, float r, float heat, float t) {
  float dd = max(d, 0.0);
  float S = (0.75 + BLOOM.x * 0.8) * clamp(r / 0.36, 0.85, 1.25);
  float aa = max(fwidth(p.x), 1e-4) * 1.2;
  vec2 q = p - vec2(0.0, -0.36);
  float th = atan(q.x, q.y);
  vec3 col = vec3(0.0);
  for (int L = 0; L < 3; L++) {
    float n = L == 0 ? 5.0 : (L == 1 ? 4.0 : 2.0);
    float spread = L == 0 ? 0.78 : (L == 1 ? 1.12 : 1.48);
    float len = (L == 0 ? 0.98 : (L == 1 ? 0.84 : 0.66)) * S;
    float hw = (L == 0 ? 0.2 : (L == 1 ? 0.21 : 0.19)) * S;
    float tone = L == 0 ? 0.5 : (L == 1 ? 0.78 : 1.0);
    float op = smoothstep(0.0, 1.0, clamp(uOpen * 1.5 - float(L) * 0.25, 0.0, 1.0));
    op = 1.0 - (1.0 - op) * (1.0 - op);
    float sp = spread * mix(0.12, 1.0, op);
    float ln = len * mix(0.45, 1.0, op);
    float step_ = n > 1.0 ? 2.0 * sp / (n - 1.0) : 0.0;
    float k0 = floor((th + sp) / max(step_, 1e-3) + 0.5);
    for (int j = -1; j <= 1; j++) {
      float k = k0 + float(j);
      if (k < 0.0 || k > n - 1.0) continue;
      float ph = k * 2.3 + float(L) * 1.7;
      float ang = -sp + k * step_ + 0.032 * sin(t * 2.3 + ph) * op;
      float bend = 0.1 * sign(ang + 1e-4) * smoothstep(0.3, 1.5, abs(ang));
      vec4 pt = bloomPetal(q, ang, ln, hw, bend, aa);
      if (pt.x <= 0.0) continue;
      float rim = smoothstep(0.35, 1.0, abs(pt.z));
      vec3 pc = pal(clamp(0.3 + 0.35 * rim + 0.1 * smoothstep(0.5, 1.0, pt.y), 0.0, 0.85)) * (0.3 + 0.6 * rim * rim) * tone;
      col *= 1.0 - pt.x * 0.7;
      col += pc * pt.x;
    }
  }
  float ag = smoothstep(0.0, 1.0, uOpen);
  col += pal(0.72) * exp(-dd / (0.055 * max(ag, 0.1))) * 0.32;
  return col * heat;
}

void main() {
  vec2 ctr = uCard.xy + uCard.zw * 0.5;
  vec2 p = vec2(vPx.x - ctr.x, ctr.y - vPx.y) / uCard.w;
  float r = 0.5 * uCard.z / uCard.w;
  R_ = r;
  float corner = (uRadius / uCard.w) / r;
  vec2 n;
  float d = sdCard(p, r, corner, n);
  float ag = smoothstep(0.0, 1.0, uOpen);
  float tf = uTime;
  float tx = uTime * 0.31;

  float T = 0.0;
  vec3 E = vec3(0.0);
  bool isFire = uEffect == 0 || uMode != 0;

  if (uMode == 1) {
    T = burnFire(p, tf);
    E = emission(T);
  } else {
    // the cursor's lingering heat (from the sim) makes the nearby outline flare
    vec2 pc = clamp(p, vec2(-r + 0.03, -0.47), vec2(r - 0.03, 0.47));
    float boost = uSimOK > 0.5 ? clamp(simAt(pc, 2.0).r * 0.35, 0.0, 1.0) : 0.0;
    float heat = uHeat;
    if (isFire) {
      T = outlineFire(p, r, corner, tf, boost) * ag;
      // only a sliver laps over the card's edge; nothing sits behind the card
      T *= exp(-max(-d, 0.0) / max(uFlameC.w, 1e-3));
      // a soft glow round the burning outline (outside only)
      // it gathers above the card, where the flames are; the sides only get a tight rim
      float up = smoothstep(-0.2, 1.0, n.y);
      float glow = exp(-max(d, 0.0) / (uFlameE.z * (0.5 + 2.1 * up))) * (0.2 + 0.8 * up) * smoothstep(-0.006, 0.0, d);
      E = emission(T) * heat + pal(0.55) * glow * 0.12 * uFlameE.y * heat * ag;
    } else {
      if (uEffect == 1) E = fxSolar(p, d, heat, tx);
      else if (uEffect == 3) E = fxWind(p, d, r, heat, tx);
      else E = fxBloom(p, d, r, heat, tx);
      E *= 3.0 * exp(-max(-d, 0.0) / 0.012);
    }
  }
  E *= uFlameB.x;

  if (uLight > 0.5) {
    float cov;
    vec3 pig;
    if (isFire) {
      // painted: deep red at the thin edges, orange body, the core held at gold
      cov = smoothstep(0.02, 0.5, T) * clamp(uFlameB.x, 0.0, 1.3);
      pig = pal(clamp((0.28 + T * 0.62) * uFlameB.z, 0.0, 0.8));
      cov = max(cov, clamp(maxc(E) * 0.12, 0.0, 0.35));
    } else {
      float b = maxc(E);
      cov = clamp(1.0 - exp(-b * 0.9), 0.0, 1.0);
      pig = pal(clamp(0.45 + 0.25 * b, 0.45, 0.8));
    }
    o = vec4(pig * cov, cov);
  } else {
    o = vec4(E, 0.0);
  }
}
`;
