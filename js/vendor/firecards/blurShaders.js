// Real blurs. No "offset copies with transparency" anywhere: every blur here is a
// proper low-pass filter.
//
// · Card blur pyramid: each level is the previous one box-downsampled to half size,
//   then a separable 9-tap Gaussian (5 bilinear taps per direction). Sampling
//   between levels (with a B-spline upsample) gives a smooth, variable-radius
//   Gaussian blur across the card.
// · Bloom: the dual-filter (Kawase) down/up chain used by most game engines.

const HEAD = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uTexel;   // 1 / source size
`;

// 2×2 box (4 bilinear taps at ±0.5 texel = a 4×4 tent) into a half-size target
export const DOWN_BOX = HEAD + /* glsl */ `
void main() {
  vec2 h = uTexel * 0.5;
  o = 0.25 * (texture(uSrc, vUv + vec2(-h.x, -h.y)) + texture(uSrc, vUv + vec2(h.x, -h.y))
            + texture(uSrc, vUv + vec2(-h.x, h.y)) + texture(uSrc, vUv + vec2(h.x, h.y)));
}
`;

// separable Gaussian, sigma ≈ 2 texels, linear-sampling form (9 taps from 5 fetches)
export const GAUSS = HEAD + /* glsl */ `
uniform vec2 uDir;
void main() {
  vec2 d = uDir * uTexel;
  vec4 c = texture(uSrc, vUv) * 0.2270270270;
  c += (texture(uSrc, vUv + d * 1.3846153846) + texture(uSrc, vUv - d * 1.3846153846)) * 0.3162162162;
  c += (texture(uSrc, vUv + d * 3.2307692308) + texture(uSrc, vUv - d * 3.2307692308)) * 0.0702702703;
  o = c;
}
`;

// dual-filter downsample (the first one also applies the bloom threshold: only the
// bright cores bloom, with a soft knee)
export const KAWASE_DOWN = HEAD + /* glsl */ `
uniform float uThreshold;   // 0 = none
uniform float uKnee;
vec4 pre(vec4 c) {
  if (uThreshold <= 0.0) return c;
  float m = max(c.r, max(c.g, c.b));
  float s = clamp(m - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  s = s * s / (4.0 * uKnee + 1e-4);
  float w = max(s, m - uThreshold) / max(m, 1e-4);
  return c * w;
}
void main() {
  vec2 h = uTexel * 0.5;
  vec4 c = pre(texture(uSrc, vUv)) * 4.0;
  c += pre(texture(uSrc, vUv - h));
  c += pre(texture(uSrc, vUv + h));
  c += pre(texture(uSrc, vUv + vec2(h.x, -h.y)));
  c += pre(texture(uSrc, vUv - vec2(h.x, -h.y)));
  o = c / 8.0;
}
`;

// dual-filter upsample, added onto the level below (uBase)
export const KAWASE_UP = HEAD + /* glsl */ `
uniform sampler2D uBase;
uniform float uBaseAmt;
void main() {
  vec2 h = uTexel * 0.5;
  vec4 c = texture(uSrc, vUv + vec2(-h.x * 2.0, 0.0));
  c += texture(uSrc, vUv + vec2(-h.x, h.y)) * 2.0;
  c += texture(uSrc, vUv + vec2(0.0, h.y * 2.0));
  c += texture(uSrc, vUv + vec2(h.x, h.y)) * 2.0;
  c += texture(uSrc, vUv + vec2(h.x * 2.0, 0.0));
  c += texture(uSrc, vUv + vec2(h.x, -h.y)) * 2.0;
  c += texture(uSrc, vUv + vec2(0.0, -h.y * 2.0));
  c += texture(uSrc, vUv + vec2(-h.x, -h.y)) * 2.0;
  o = c / 12.0 + texture(uBase, vUv) * uBaseAmt;
}
`;
