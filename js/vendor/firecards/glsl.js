// Shared GLSL: noise, the card's distance field, colour helpers and the fire palette.

export const COMMON = /* glsl */ `
precision highp float;
precision highp sampler2D;

vec3 permute3(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
// 2D simplex noise (Gustavson / Ashima), roughly [-1, 1]
float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute3(permute3(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
const mat2 ROT_OCT = mat2(0.80, -0.60, 0.60, 0.80);
float fbm3(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * snoise(p); p = ROT_OCT * p * 2.03 + 11.7; a *= 0.5; }
  return s / 0.875;
}
float fbm4(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * snoise(p); p = ROT_OCT * p * 2.0 + 17.3; a *= 0.5; }
  return s / 0.9375;
}
// fbm with a chosen gain and octave count (gain < 0.5 = smoother, > 0.5 = rougher)
float fbmG(vec2 p, float gain, int oct) {
  float s = 0.0, a = 1.0, n = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    s += a * snoise(p);
    n += a;
    p = ROT_OCT * p * 2.0 + 17.3;
    a *= gain;
  }
  return s / n;
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float sq2(float x) { return x * x; }
mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
float maxc(vec3 c) { return max(c.r, max(c.g, c.b)); }

// The card outline: box of half-size (r, 0.5), corner radius r·corner. n = outward normal.
float sdCard(vec2 p, float r, float corner, out vec2 n) {
  float rr = r * clamp(corner, 0.02, 1.0);
  vec2 q = abs(p) - vec2(r, 0.5) + rr;
  vec2 qc = max(q, 0.0);
  float lc = length(qc);
  vec2 nn = lc > 1e-5 ? qc / lc : (q.x > q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  n = vec2(p.x < 0.0 ? -nn.x : nn.x, p.y < 0.0 ? -nn.y : nn.y);
  return lc + min(max(q.x, q.y), 0.0) - rr;
}

vec3 toSRGB(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

// Highlight shoulder (from firecards/post.js): hot cores roll off and bleach to white
// like a real over-exposed highlight instead of clipping to a flat hue.
vec3 shoulder(vec3 c) {
  const float K = 0.75;
  float m = maxc(c);
  if (m <= K) return c;
  float mm = K + (1.0 - K) * (1.0 - exp(-(m - K) / (1.0 - K)));
  vec3 o = c * (mm / m);
  float bleach = 1.0 - exp(-max(m - 1.0, 0.0) * 0.6);
  return mix(o, vec3(mm), bleach * 0.85);
}

// Cubic B-spline texture sample from 4 bilinear taps: smooth when a small (blurred)
// texture is stretched, with none of bilinear's diamond/box artefacts.
vec4 textureBicubic(sampler2D tex, vec2 uv, vec2 size) {
  vec2 st = uv * size - 0.5;
  vec2 i = floor(st);
  vec2 f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 / 6.0) * (-f3 + 3.0 * f2 - 3.0 * f + 1.0);
  vec2 w1 = (1.0 / 6.0) * (3.0 * f3 - 6.0 * f2 + 4.0);
  vec2 w2 = (1.0 / 6.0) * (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0);
  vec2 w3 = (1.0 / 6.0) * f3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (w1 / g0) - 0.5 + i;
  vec2 h1 = (w3 / g1) + 1.5 + i;
  vec4 a = texture(tex, (vec2(h0.x, h0.y) + 0.5) / size);
  vec4 b = texture(tex, (vec2(h1.x, h0.y) + 0.5) / size);
  vec4 c = texture(tex, (vec2(h0.x, h1.y) + 0.5) / size);
  vec4 d = texture(tex, (vec2(h1.x, h1.y) + 0.5) / size);
  return g0.y * (g0.x * a + g1.x * b) + g1.y * (g0.x * c + g1.x * d);
}
`;

// Six linear-RGB stops at T = 0, .2, .4, .6, .8, 1 — a temperature ramp.
export const PALETTE = /* glsl */ `
uniform vec3 uPal[6];
vec3 pal(float T) {
  float x = clamp(T, 0.0, 1.0) * 5.0;
  float i = min(floor(x), 4.0);
  float f = x - i;
  f = f * f * (3.0 - 2.0 * f);
  int k = int(i);
  return mix(uPal[k], uPal[k + 1], f);
}
`;

// Vertex shaders: a quad over a CSS-px rectangle of the viewport, and a full-target pass.
export const QUAD_VERTEX = /* glsl */ `#version 300 es
in vec2 aPos;
uniform vec4 uQuad;   // x, y (top), w, h in CSS px
uniform vec2 uView;   // viewport, CSS px
out vec2 vPx;
void main() {
  vec2 px = uQuad.xy + aPos * uQuad.zw;
  vPx = px;
  vec2 ndc = px / uView * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}
`;

export const FULL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos;
  gl_Position = vec4(aPos * 2.0 - 1.0, 0.0, 1.0);
}
`;
