// The card's heat and burn map, a small ping-pong simulation in card space
// (uv.y = 0 at the card's top). One texel ≈ 2 CSS px.
//
//   r  heat         transient: diffuses, rises (convection), cools
//   g  consumed     0 intact … 1 burnt away. Only ever grows: burns are permanent.
//   b  burning      1 while a cell is alight
//   a  scorch       permanent browning from heat. Only ever grows.
//
// The pointer adds heat. In "aura" mode that is all (the heat lingers, drifts up and
// fades). In "burn" mode heat past a cell's ignition point sets it alight: it burns
// for about a second, heating its neighbours (so fire creeps, faster upward), and
// leaves a hole. Ignition points vary with a static "damp" field, so fire spreads
// in ragged tongues and dies out where the paper won't take it.

export const SIM = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;

uniform sampler2D uPrev;
uniform vec2 uTexel;
uniform vec2 uRes;
uniform float uDt;
uniform float uAspect;     // card width / height
uniform vec4 uPtr;         // uv xy, hover strength, pressed strength
uniform float uPtrRadius;  // card-height units
uniform vec4 uPtrP;        // heat rate, -, cap, -
uniform int uMode;         // 0 aura (heat only) · 1 burn
uniform vec4 uHeatP;       // -, cooling, rise, -
uniform vec4 uBurn;        // ignition, burn rate, spread, cooling
uniform float uAccel;      // accelerant: the whole card takes fire readily
uniform float uIgniteLine; // heat poured in along the bottom edge
uniform float uSeed;
uniform float uTime;
uniform float uReset;

__NOISE__

void main() {
  if (uReset > 0.5) { o = vec4(0.0); return; }
  vec2 uv = vUv;
  vec4 s = texture(uPrev, uv);
  float h = s.r, cons = s.g, burning = s.b, scorch = s.a;

  // ---- heat: diffuse, rise, cool
  vec2 px = uTexel;
  float hN = texture(uPrev, uv - vec2(0.0, px.y)).r;
  float hS = texture(uPrev, uv + vec2(0.0, px.y)).r;
  float hE = texture(uPrev, uv + vec2(px.x, 0.0)).r;
  float hW = texture(uPrev, uv - vec2(px.x, 0.0)).r;
  float k = clamp(uDt * 60.0 * 0.2, 0.0, 0.24);
  h += (hN + hS + hE + hW - 4.0 * h) * k;
  // convection: heat drifts upward, wandering a little sideways
  float sway = snoise(vec2(uv.x * 6.0 + uSeed, uv.y * 4.0 + uTime * 0.6)) * 0.6;
  float hUp = texture(uPrev, uv + vec2(px.x * sway, px.y * 1.0)).r;
  h = mix(h, hUp, clamp(uDt * uHeatP.z, 0.0, 0.6));
  h *= exp(-uDt * uHeatP.y);

  // ---- the pointer: a lumpy, flickering heat source, not a clean dot
  vec2 d = (uv - uPtr.xy) * vec2(uAspect, 1.0);
  float r2 = uPtrRadius * uPtrRadius;
  float lump = 0.55 + 0.9 * (snoise(uv * vec2(uAspect, 1.0) * 26.0 + vec2(0.0, -uTime * 3.0)) * 0.5 + 0.5);
  float g = exp(-dot(d, d) / r2) * lump;
  // hovering warms (capped below ignition); pressing is a lighter
  float cap = uPtrP.z;
  h += g * uPtr.z * uDt * uPtrP.x * (1.0 - smoothstep(cap - 0.25, cap, h));
  h += g * uPtr.w * uDt * 7.0;
  h += uIgniteLine * uDt * 6.0 * smoothstep(0.965, 1.0, uv.y) * (0.6 + 0.8 * hash12(floor(uv * uRes) + uTime));

  if (uMode == 1) {
    // ---- burning
    // smooth per-area variation (not per-texel dice, which prints pixel staircases)
    vec2 cell = floor(uv * uRes);
    float n = clamp(snoise(uv * vec2(uAspect, 1.0) * 38.0 + uSeed * 1.7) * 0.42 + 0.5 + (hash12(cell + uSeed) - 0.5) * 0.12, 0.0, 1.0);
    float damp = fbm3(uv * vec2(uAspect, 1.0) * 5.0 + uSeed * 0.37) * 0.5 + 0.5;
    float thr = uBurn.x * (0.8 + 0.4 * n) * mix(0.65 + 0.9 * damp, 0.45, uAccel);
    // a patch with burnt cells all round it doesn't survive: no unburnt specks in holes
    float nb = (texture(uPrev, uv - vec2(0.0, px.y)).g + texture(uPrev, uv + vec2(0.0, px.y)).g
              + texture(uPrev, uv + vec2(px.x, 0.0)).g + texture(uPrev, uv - vec2(px.x, 0.0)).g) * 0.25;
    thr *= mix(1.0, 0.15, smoothstep(0.55, 0.9, nb));
    if (burning < 0.5 && cons < 0.99 && h > thr) burning = 1.0;
    if (burning > 0.5) {
      cons += uDt * uBurn.y * (0.55 + 0.9 * n);
      // a burning cell stays hot and heats its neighbours: this is what spreads it
      h += uDt * uBurn.z * mix(1.0, 2.6, uAccel) * (1.0 - cons * 0.6);
      if (cons >= 1.0) { cons = 1.0; burning = 0.0; }
    }
  }
  // scorch only ever darkens
  scorch = max(scorch, smoothstep(0.45, 1.9, h) * 1.6 * (uMode == 1 ? 1.0 : 0.0));
  o = vec4(max(h, 0.0), cons, burning, scorch);
}
`;
