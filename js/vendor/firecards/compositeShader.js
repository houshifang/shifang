// Final pass: page background, the card (heat-distorted, blurred with a real
// Gaussian pyramid, toasted, and in burn mode permanently charred and holed), the
// fire and its bloom. Works in linear light; writes sRGB.

import { COMMON, PALETTE } from './glsl.js';

export const COMPOSITE = /* glsl */ `#version 300 es
${COMMON}
${PALETTE}
in vec2 vUv;
out vec4 o;

uniform vec2 uView;        // CSS px
uniform vec3 uBg;          // page colour, linear
uniform float uLight;
uniform vec4 uCard;
uniform float uRadius;
uniform float uTexOK;
uniform sampler2D uTex0;   // the card, sharp (premultiplied)
uniform sampler2D uTex1;   // Gaussian pyramid: ½, ¼, ⅛, 1/16 size
uniform sampler2D uTex2;
uniform sampler2D uTex3;
uniform sampler2D uTex4;
uniform vec2 uLv1;
uniform vec2 uLv2;
uniform vec2 uLv3;
uniform vec2 uLv4;
uniform sampler2D uFire;
uniform vec2 uFireSize;
uniform sampler2D uBloom;
uniform vec2 uBloomSize;
uniform float uBloomAmt;
uniform float uBloomNorm;  // 1 / bloom levels
uniform float uStage;      // 1: stop at the lit card, in linear light, so pieces can go on it before the fire
uniform float uOverlay;
uniform float uSharpUp;    // 0: the fire target is already sharp enough for plain bilinear
uniform sampler2D uSim;
uniform float uSimOK;
uniform vec2 uSimSize;
uniform int uMode;         // 0 aura · 1 burn · 2 pricing · 3 pricing V2 (charred)
uniform int uEffect;
uniform float uTime;
uniform float uOpen;
uniform float uHeat;
uniform float uSeed;
uniform vec4 uCardFx;      // distortion, dispersion, haze, what's left of them with no flames near
uniform vec4 uInner;       // (aura) -, toast, reach, whole-card shimmer
uniform vec4 uToast;       // toast, char, -, -
uniform vec4 uEdges;       // top, sides, bottom heat
uniform vec4 uSpark;       // amount, size (px), halo, rise height (card units)
uniform vec4 uSpark2;      // -, drift, twinkle, temperature
uniform float uSparkTime;
uniform sampler2D uChar;   // V2's generated materials
uniform sampler2D uCharN;  // normal.xy, height
uniform sampler2D uAsh;
uniform sampler2D uDust;

float R_;

vec2 cardUV(vec2 p) { return vec2(p.x / (2.0 * R_) + 0.5, 0.5 - p.y); }
bool inUnit(vec2 uv) { return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0; }

// the card at blur level b (0 sharp … 4 = sigma ≈ 32 px): between two pyramid levels
vec4 level(int i, vec2 uv) {
  if (i <= 0) return texture(uTex0, uv);
  if (i == 1) return textureBicubic(uTex1, uv, uLv1);
  if (i == 2) return textureBicubic(uTex2, uv, uLv2);
  if (i == 3) return textureBicubic(uTex3, uv, uLv3);
  return textureBicubic(uTex4, uv, uLv4);
}
vec4 cardAt(vec2 pd, float b) {
  vec2 uv = cardUV(pd);
  // outside the card: nothing (sampled blur still fades out softly at the border)
  if (b < 0.02) return inUnit(uv) ? texture(uTex0, uv) : vec4(0.0);
  b = clamp(b, 0.0, 4.0);
  // beyond the card there is nothing to blur in: the levels are clamped at their
  // border, so fade out over the blur's own radius instead of smearing edge pixels
  vec2 out2 = max(max(-uv, uv - 1.0), 0.0) * vec2(2.0 * R_, 1.0);
  float fade = 1.0 - smoothstep(0.0, 0.004 * exp2(b), length(out2));
  if (fade <= 0.0) return vec4(0.0);
  int i = int(floor(b));
  float f = b - float(i);
  vec4 a = level(i, uv);
  if (f > 0.001) a = mix(a, level(i + 1, uv), f);
  return a * fade;
}

// how hot each point of the card runs from the burning edges (aura mode)
float heatField(vec2 p, float r, float t) {
  float reach = uInner.z;
  float wander = fbm3(vec2(p.x * 3.2 + uSeed, p.y * 2.2 - t * 0.35));
  float dt = max(0.5 - p.y, 0.0);
  float db = max(p.y + 0.5, 0.0);
  float ds = max(r - abs(p.x), 0.0);
  float top = exp(-dt / (0.11 * reach * (0.75 + 0.5 * (wander * 0.5 + 0.5))));
  float sides = exp(-ds / (0.055 * reach * (0.8 + 0.4 * (wander * 0.5 + 0.5))));
  float bottom = exp(-db / (0.04 * reach));
  float sideW = uEdges.y * mix(0.7, 1.25, smoothstep(-0.5, 0.5, p.y));
  return top * uEdges.x + sides * sideW + bottom * uEdges.z;
}

// displacement for each element (card units, before scaling)
vec2 fieldDisp(vec2 p, float t) {
  if (uEffect == 0 || uMode == 1) {
    // heat shimmer: turbulence rising through the content plus a fine fast ripple
    vec2 q = vec2(p.x * 6.5, p.y * 3.6 - t * 1.25) + uSeed;
    vec2 w = vec2(fbm3(q), fbm3(q + vec2(5.2, 1.3)));
    vec2 rip = vec2(snoise(vec2(p.x * 20.0, p.y * 12.0 - t * 3.6)), snoise(vec2(p.x * 17.0 + 3.0, p.y * 15.0 - t * 4.2)));
    return w * vec2(1.0, 0.65) + rip * 0.4 + vec2(0.0, 0.25);
  }
  if (uEffect == 1) {
    float ang = atan(p.x, p.y * 0.62);
    float rays = fbm3(vec2(ang * 6.7 + t * 0.12, t * 0.3 + uSeed)) * 0.5 + 0.5;
    return normalize(p + 1e-4) * (rays - 0.35) * 1.4;
  }
  if (uEffect == 3) {
    float k = fbm3(vec2(p.y * 11.0 + uSeed, p.x * 1.6 - t * 1.4));
    return vec2(0.6 + 0.9 * k, 0.25 * snoise(vec2(p.x * 4.0 - t * 2.0, p.y * 9.0)));
  }
  vec2 c = p - vec2(0.0, -0.36);
  float br = 0.5 + 0.5 * sin(t * 1.4 - length(c) * 7.0);
  return normalize(c + 1e-4) * br * 0.8;
}

// ---- sparks (Aura, Burn; Pricing has real particles, see combustion.js): crisp round dots drawn at full resolution, rising well above the flames
// and cooling from yellow to red as they climb. Each cell of a scrolling grid may
// hold one; it drifts sideways, twinkles, and burns out at its own height.
vec3 sparks(vec2 p, float r, float Hpx, float t, out float a) {
  a = 0.0;
  vec3 col = vec3(0.0);
  if (uSpark.x <= 0.0) return col;
  float above = p.y - 0.5;
  // where they come from: the burning top edge
  float src = 1.0;
  if (uMode == 1) { src = clamp(textureLod(uSim, cardUV(clamp(p - vec2(0.0, 0.1), vec2(-r, -0.5), vec2(r, 0.5))), 3.0).b * 4.0, 0.0, 1.0); above = 0.1; }
  float region = src * smoothstep(-0.04, 0.04, above) * (1.0 - smoothstep(r * 0.9, r + 0.12, abs(p.x)));
  if (region < 0.005) return col;
  for (int L = 0; L < 3; L++) {
    float fl = float(L);
    float sc = 11.0 + fl * 6.0;                  // cells per card height
    float vy = 0.28 + 0.1 * fl;                   // rise speed, card heights per second (t carries the dial)
    vec2 q = p * sc;
    q.y -= t * vy * sc;
    // each row drifts as a whole: warping by q.y itself would shear the dots into ellipses
    float row = floor(q.y);
    q.x += (sin(row * 0.37 + fl * 2.1 + t * 0.6) + 0.6 * snoise(vec2(row * 0.21, fl + t * 0.3))) * 0.45 * uSpark2.y;
    vec2 id = floor(q);
    float h = hash12(id + fl * 37.1);
    if (h > 0.05 * uSpark.x) continue;
    vec2 off = (vec2(hash12(id + 3.7), hash12(id + 9.1)) - 0.5) * 0.6;
    vec2 dpx = (fract(q) - 0.5 - off) / sc * Hpx;   // to CSS px: the dot stays round
    float rad = uSpark.y * (0.6 + 0.8 * hash12(id + 11.0)) * (1.0 - 0.22 * fl);
    float dist = length(dpx);
    float core = 1.0 - smoothstep(rad - 0.7, rad + 0.7, dist);
    float halo = exp(-dist * dist / (rad * rad * 5.0)) * uSpark.z;
    // each spark burns out at its own height
    float top = uSpark.w * (0.35 + 0.65 * hash12(id + 5.0));
    float life = 1.0 - smoothstep(top * 0.55, top, above);
    float tw = 1.0 - uSpark2.z * 0.5 * (1.0 + sin(t * (7.0 + h * 60.0) + h * 40.0));
    float temp = clamp(uSpark2.w - 0.45 * above / max(uSpark.w, 0.1) + 0.08 * hash12(id + 2.0), 0.3, 1.0);
    float k = life * tw;
    col += pal(temp) * (core * 2.4 + halo) * k;
    a = max(a, clamp(core + halo * 0.6, 0.0, 1.0) * k);
  }
  a *= region;
  return col * region;
}

void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uView;
  vec3 col = uBg;

  vec2 ctr = uCard.xy + uCard.zw * 0.5;
  vec2 p = vec2(px.x - ctr.x, ctr.y - px.y) / uCard.w;
  float r = 0.5 * uCard.z / uCard.w;
  R_ = r;
  float corner = (uRadius / uCard.w) / r;
  vec2 n;
  float d = sdCard(p, r, corner, n);
  float ag = smoothstep(0.0, 1.0, uOpen);
  float tf = uTime;
  float te = (uEffect == 0 || uMode != 0) ? tf : uTime * 0.93;

  vec3 emissive = vec3(0.0);   // light the card itself gives off (embers)
  float emissiveA = 0.0;
  float coverage = 0.0;

  // (a layered page is mostly transparent above the real page: nothing to do there)
  if (uTexOK > 0.5 && d < 0.06 && !(uMode == 3 && texture(uTex0, cardUV(p)).a < 0.004)) {
    vec2 uvc = cardUV(p);
    // (V2 keeps its reads off the sim's outermost cells, so no sliver of the card's rim survives)
    vec2 uvs = uMode == 3 ? clamp(uvc, 2.0 / uSimSize, 1.0 - 2.0 / uSimSize) : uvc;
    vec4 S = (uSimOK > 0.5 && inUnit(uvc)) ? max(textureBicubic(uSim, uvs, uSimSize), 0.0) : vec4(0.0);
    float hot = uHeat * ag;
    float Hf = uMode == 0 ? heatField(p, r, te) * exp(-max(d, 0.0) / 0.03) * hot : 0.0;
    float H = Hf + S.r * 0.75;

    // ---- distortion (and, near the hottest spots, a touch of real blur)
    // shimmer is air heated by flames: where they've died down, most of it goes too
    float nearFire = smoothstep(0.015, 0.3, maxc(texture(uBloom, vUv).rgb) * uBloomNorm);
    float shimmering = uMode == 3 ? mix(uCardFx.w, 1.0, nearFire) : 1.0;
    float amp = shimmering * 0.011 * uCardFx.x * min(H, 1.6) + (uMode == 0 ? 0.0016 * uInner.w * hot : 0.0);
    vec2 off = amp > 1e-5 ? fieldDisp(p, te) * amp : vec2(0.0);
    float blur;
    if (uMode == 0 && uEffect == 3) blur = clamp(H * 2.2, 0.0, 3.2);        // breeze: blown soft
    else if (uMode == 0 && uEffect == 7) blur = clamp(H * 2.6, 0.0, 3.5);   // bloom: diffused
    else blur = shimmering * clamp((H - 0.25) * 0.9, 0.0, 1.1) * uCardFx.z;             // heat haze softens a little
    vec2 pd = p - off;
    vec4 C = cardAt(pd, blur);
    // dispersion: the channels refract slightly apart in the hot zone (most of the card
    // isn't, and needs only the one read)
    if (amp > 2e-4 && uCardFx.y > 0.0) {
      vec4 cR = cardAt(p - off * (1.0 + uCardFx.y), blur);
      vec4 cB = cardAt(p - off * (1.0 - uCardFx.y), blur);
      C = vec4(cR.r, C.g, cB.b, (cR.a + C.a + cB.a) / 3.0);
      C.rgb = min(C.rgb, vec3(C.a));
    }

    if (C.a > 0.001) {
      vec3 c = C.rgb / C.a;   // sRGB, straight
      float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      // static: no flicker in the stain (and only worked out where there is one)
      bool warm = H > 0.05 || S.a > 1e-3 || uMode == 1;
      float noiseS = warm ? fbm3(pd * vec2(9.0, 7.0) + uSeed * 3.1) : 0.0;
      if (uEffect == 0 || uMode != 0) {
        // heat browns the content like toasting paper: transient in aura mode, and in
        // burn / pricing mode the scorch it leaves is permanent (S.a only ever grows)
        float toast = smoothstep(0.15, 0.9, H * (0.85 + 0.3 * noiseS)) * uToast.x;
        if (uMode != 0) toast = max(toast, S.a * (0.8 + 0.3 * noiseS) * uToast.x);
        vec3 sepia = vec3(lum) * vec3(1.04, 0.82, 0.56) + vec3(0.03, 0.008, 0.0);
        // a dark card has nothing to brown, so in pricing the scorch stains it instead
        if (uMode >= 2) sepia = max(sepia, vec3(0.3, 0.145, 0.06));
        c = mix(c, sepia, clamp(toast * 0.95, 0.0, 1.0));
        c *= 1.0 - clamp(toast, 0.0, 1.0) * 0.3;
        // past toasting it chars: deep brown to black, mottled
        float charA = smoothstep(0.75, 1.6, S.a * (0.85 + 0.35 * noiseS) + (uMode == 2 ? 0.0 : -9.0)) * uToast.y;
        c = mix(c, vec3(0.07, 0.04, 0.025), clamp(charA, 0.0, 0.92));
      } else if (uEffect == 1) {
        float decol = smoothstep(0.1, 0.8, H) * uToast.x;
        c = mix(c, mix(vec3(lum), c, 0.4) * 0.6 + vec3(1.0, 0.96, 0.86) * 0.45, clamp(decol * 0.85, 0.0, 1.0));
      } else if (uEffect == 3) {
        float decol = smoothstep(0.1, 0.8, H) * uToast.x;
        c = mix(c, mix(vec3(lum), c, 0.5) * 0.92 + 0.08, clamp(decol * 0.45, 0.0, 1.0));
      } else {
        float decol = smoothstep(0.1, 0.8, H) * uToast.x;
        c = mix(c, mix(vec3(lum), toSRGB(pal(0.6)), 0.5) + 0.1, clamp(decol * 0.4, 0.0, 1.0));
      }

      if (uMode == 1) {
        // ---- permanent burn, the way paper goes: brown scorch ahead of the fire, a
        // thin glowing front, black char behind it, a grey ash lip, then the hole
        float rag = fbmG(uvc * vec2(2.0 * r, 1.0) * 30.0 + uSeed, 0.6, 4);
        // the noise roughens the edge but can't pull a burnt-through cell back
        float e = S.g + (rag * 0.16 + S.b * 0.12) * (1.0 - smoothstep(0.8, 0.97, S.g));
        float hole = smoothstep(0.9, 0.95, e);
        float charB = smoothstep(0.18, 0.5, e);
        float ash = smoothstep(0.72, 0.88, e) * (1.0 - hole);
        vec3 charCol = mix(vec3(0.035, 0.024, 0.018), vec3(0.2, 0.19, 0.18), ash * 0.75);
        c = mix(c, charCol, clamp(charB, 0.0, 1.0) * 0.97);
        // the front: a thin bright line where the char is advancing
        float front = exp(-abs(e - 0.17) / 0.05) * clamp(S.b * 1.6 + max(S.r - 0.6, 0.0) * 0.4, 0.0, 1.4);
        // fresh char keeps a dull, slowly shifting glow until it cools
        float cool = fbm3(uvc * vec2(2.0 * r, 1.0) * 12.0 + vec2(0.0, uTime * 0.25) + uSeed) * 0.5 + 0.5;
        float embers = charB * (1.0 - ash) * clamp((S.r - 0.4) * 0.7, 0.0, 1.0) * (0.35 + 0.65 * cool);
        // nothing glows where there's nothing left
        float glow = (front + embers * 0.55) * (1.0 - hole);
        emissive += pal(clamp(0.45 + 0.4 * front, 0.0, 0.95)) * glow * 1.7;
        emissiveA = max(emissiveA, clamp(glow, 0.0, 1.0));
        C.a *= 1.0 - hole;
      } else if (uMode == 3 && (S.a > 1e-3 || S.g > 1e-3)) {
        // ---- the card burning away. The sim says roughly where; the materials decide
        // exactly, so every boundary follows the fibres of the char at full resolution
        vec2 cp = uvc * uCard.zw / 616.0;   // in the units the burn is measured in, on any page
        vec2 tuv = cp * 616.0 / 430.0;
        vec3 nh = texture(uCharN, tuv).rgb;
        vec3 nh2 = texture(uCharN, rot2(0.7) * tuv * 0.37 + 0.31).rgb;
        float hgt = nh.b * 0.62 + nh2.b * 0.38;
        float big = fbm3(cp * 6.0 + uSeed);
        float fib = hgt - 0.5;

        // how far burnt through: ragged at every scale
        float e = S.g + (fib * 0.42 + big * 0.05) * (1.0 - smoothstep(0.86, 1.0, S.g)) * smoothstep(0.0, 0.2, S.g);
        // (limited: at the card's outermost pixels the gradient jumps, and an edge that soft would
        // leave a faint ghost of the card's border where it has burnt away)
        float wE = clamp(fwidth(e) * 0.8, 0.004, 0.03);
        float hole = smoothstep(0.76 - wE, 0.76 + wE, e);

        // how charred: brown stain, then dark, then black
        float cl = S.a + fib * 0.62 + big * 0.1;
        float stain = smoothstep(0.08, 0.8, cl);
        float chr = smoothstep(0.74, 0.98, cl);

        // the stain goes through browns before it goes black
        vec3 scorched = mix(c, c * vec3(0.5, 0.36, 0.26) + vec3(0.2, 0.1, 0.045), stain);
        scorched = mix(scorched, vec3(0.1, 0.055, 0.03), smoothstep(0.5, 0.82, cl) * 0.95);

        // soot dust, settled on the paper near the burn
        float dust = texture(uDust, tuv * 1.15 + big * 0.02).r;
        float dustNear = smoothstep(0.04, 0.5, S.a) * (1.0 - chr);
        scorched = mix(scorched, vec3(0.022, 0.018, 0.016), dust * dustNear);

        c = scorched;
        if (chr > 0.002) {
          vec3 alb = texture(uChar, tuv).rgb;
          // ash: pale, on the raised parts, and thickest near the tear
          vec3 ashCol = texture(uAsh, tuv * 1.4 + 0.17).rgb;
          float ashAmt = smoothstep(0.42, 0.7, fbm3(cp * 11.0 + uSeed * 1.9) * 0.5 + 0.5 + (e - 0.42) * 0.65 + fib * 0.5);
          vec3 surf = mix(alb * 1.15, ashCol * 0.78, ashAmt * smoothstep(0.1, 0.5, e + S.a * 0.1));

          // lit as a surface: the texture's own relief, plus the lip curling up at the tear
          vec2 gE = vec2(dFdx(S.g), dFdy(S.g)) / max(length(vec2(dFdx(cp.x), dFdy(cp.y))), 1e-5);
          float lipBand = smoothstep(0.2, 0.6, e) * (1.0 - hole);
          vec3 n = normalize(vec3((nh.rg - 0.5) * 2.4 - gE * 0.03 * lipBand, 1.0));
          float key = max(dot(n, normalize(vec3(-0.34, 0.62, 0.7))), 0.0);
          vec3 lit = surf * (0.3 + 1.0 * key);
          // firelight from the bloom nearby, raking across the relief
          vec3 fireHere = texture(uBloom, vUv).rgb * uBloomNorm;
          lit += surf * fireHere * vec3(1.0, 0.7, 0.45) * (0.8 + 1.6 * max(n.y * -1.0, 0.0));
          // a pale rim of ash along the tear itself, broken up
          float lip = smoothstep(0.62, 0.74, e) * (1.0 - hole) * smoothstep(0.4, 0.62, nh2.b + big * 0.2);
          lit = mix(lit, ashCol * (0.55 + 0.6 * key), lip * 0.8);
          c = mix(c, lit, chr);
        }

        // embers. Where the paper's still burning it glows along the tear, and in the
        // troughs of the char just behind it; as it cools, only flecks are left
        float hot = clamp(abs(S.b) * 1.25 + max(S.r - 0.8, 0.0) * 0.18, 0.0, 1.15);
        float flick = 0.62 + 0.38 * (snoise(cp * 22.0 + vec2(uTime * 0.55, -uTime * 0.3)) * 0.5 + 0.5);
        float line = exp(-abs(e - 0.74) / 0.022) * smoothstep(0.2, 0.42, S.g);
        float breakUp = smoothstep(0.3, 0.62, nh2.b + flick * 0.28);
        float crack = smoothstep(0.34, 0.2, nh.b) * chr * smoothstep(0.3, 0.7, e) * (1.0 - hole);
        float ember = min(line * breakUp * (0.14 + hot * 0.8) * (1.0 - hole * 0.85) + crack * hot * 0.32, 1.0);
        ember *= flick;
        emissive += pal(clamp(0.3 + 0.46 * ember, 0.0, 0.8)) * ember * 2.3;
        emissiveA = max(emissiveA, clamp(ember, 0.0, 1.0));
        C.a *= 1.0 - hole;
      } else if (uMode == 3) {
      } else if (uEffect == 0) {
        // aura: the edges glow where the flame laps them, the light spills inward
        float spill = clamp(Hf, 0.0, 1.4) * 0.22 + clamp(S.r, 0.0, 1.0) * 0.12;
        c = mix(c, toSRGB(pal(0.62)), spill * mix(0.55, 0.3, uLight));
      }
      // into linear light, premultiplied, over the page
      col = col * (1.0 - C.a) + toLinear(c) * C.a;
      coverage = C.a;
    }
  }

  if (uStage > 0.5) {
    if (uLight > 0.5) col = mix(col, pal(0.62), emissiveA * 0.9);
    else col += shoulder(emissive);
    o = vec4(col, uOverlay > 0.5 ? coverage : 1.0);
    return;
  }

  // ---- the fire and its bloom
  vec2 suv = vUv;
  vec4 F = uSharpUp > 0.5 ? textureBicubic(uFire, suv, uFireSize) : texture(uFire, suv);
  vec4 B = (uSharpUp > 0.5 ? textureBicubic(uBloom, suv, uBloomSize) : texture(uBloom, suv)) * uBloomNorm;   // the chain sums its levels
  float sa;
  vec3 sp = sparks(p, r, uCard.w, uSparkTime, sa);
  if (uLight > 0.5) {
    col = mix(col, pal(0.62), emissiveA * 0.9);
    col = col * (1.0 - F.a) + F.rgb;
    // the glow: a soft wash of the flame's colour around it
    float ga = clamp(B.a * uBloomAmt * 1.1, 0.0, 0.5);
    vec3 gc = B.a > 1e-4 ? B.rgb / B.a : vec3(0.0);
    col = mix(col, gc, ga);
    col = mix(col, pal(0.68), clamp(sa, 0.0, 1.0));
  } else {
    // (a real fire's glow in the air is deep orange, however white its core reads)
    vec3 bloom = uMode == 2 ? B.rgb * vec3(1.0, 0.5, 0.18) : B.rgb;
    vec3 light = F.rgb + bloom * uBloomAmt * 1.4 + emissive + sp;
    col += shoulder(light);
  }

  // dither against banding in the long soft gradients
  col = toSRGB(col);
  col += (hash12(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) / 255.0;
  o = vec4(col, 1.0);
}
`;

// V2's last step: the card and its pieces, then the fire and its bloom in front of them.
export const FINISH = /* glsl */ `#version 300 es
${COMMON}
${PALETTE}
in vec2 vUv;
out vec4 o;
uniform sampler2D uScene;
uniform sampler2D uFire;
uniform vec2 uFireSize;
uniform sampler2D uBloom;
uniform sampler2D uSmoke;
uniform vec2 uView;
uniform vec2 uBloomSize;
uniform float uBloomAmt;
uniform float uBloomNorm;
uniform float uSharpUp;
uniform float uLight;
uniform float uTime;
uniform float uFirelight;
uniform float uOverlay;
uniform vec3 uPageSRGB;
void main() {
  vec4 scene = texture(uScene, vUv);
  vec3 col = scene.rgb;
  vec4 F = uSharpUp > 0.5 ? textureBicubic(uFire, vUv, uFireSize) : texture(uFire, vUv);
  vec4 B = (uSharpUp > 0.5 ? textureBicubic(uBloom, vUv, uBloomSize) : texture(uBloom, vUv)) * uBloomNorm;
  // Composite soot behind the fire. The broader filter keeps smoke from repeating
  // the same silhouette as the flame, even though both travel with the same air.
  vec2 spread = vec2(16.0, 9.0) / uView;
  float soot = texture(uSmoke, vUv).b * 0.36;
  soot += 0.16 * (texture(uSmoke, vUv + spread * vec2(1.0, 0.6)).b +
    texture(uSmoke, vUv + spread * vec2(-1.0, 0.6)).b +
    texture(uSmoke, vUv + spread * vec2(0.6, -1.0)).b +
    texture(uSmoke, vUv + spread * vec2(-0.6, -1.0)).b);
  float smoke = 0.0;
  if (soot > 0.001) {
    vec2 plume = vUv * uView * 0.021 - vec2(0.0, uTime * 0.76);
    float billows = smoothstep(0.22, 0.79, fbm3(plume) * 0.5 + 0.5);
    float density = mix(0.28, 1.35, billows) * (0.78 + 0.22 * snoise(plume * 2.7));
    float edge = smoothstep(0.04, 0.47, 1.0 - vUv.y);
    edge *= smoothstep(0.0, 0.035, min(vUv.x, 1.0 - vUv.x));
    smoke = (1.0 - exp(-soot * density * 4.0)) * 0.40 * edge;
    float warm = smoothstep(0.02, 0.45, maxc(B.rgb));
    vec3 tint = mix(vec3(0.092, 0.085, 0.079), vec3(0.18, 0.112, 0.071), warm);
    col = mix(col, tint, smoke);
  }
  // the fire lights whatever's near it: the page, the other panels
  col += col * B.rgb * uFirelight;
  if (uLight > 0.5) {
    col = col * (1.0 - F.a) + F.rgb;
    float ga = clamp(B.a * uBloomAmt * 1.1, 0.0, 0.5);
    vec3 gc = B.a > 1e-4 ? B.rgb / B.a : vec3(0.0);
    col = mix(col, gc, ga);
  } else {
    // a flame has body: light can't brighten something already white, so in front of a bright
    // surface it reads as colour (on a dark page this changes nothing)
    col *= 1.0 - (1.0 - exp(-maxc(F.rgb) * 2.5)) * 0.92;
    col += shoulder(F.rgb + B.rgb * uBloomAmt * 1.4);
  }
  col = toSRGB(col);
  if (uOverlay > 0.5) {
    // Preserve the original lighting over the card background and let the live chart
    // show through wherever the paper is gone. The browser expects premultiplied RGB.
    vec3 brighten = (col - uPageSRGB) / (1.0 - uPageSRGB);
    vec3 darken = (uPageSRGB - col) / uPageSRGB;
    float coverage = smoke + (1.0 - smoke) * scene.a;
    float alpha = clamp(max(coverage, max(maxc(brighten), maxc(darken))), 0.0, 1.0);
    o = vec4(clamp(col - (1.0 - alpha) * uPageSRGB, 0.0, alpha), alpha);
    return;
  }
  col += (hash12(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) / 255.0;
  o = vec4(col, 1.0);
}
`;
