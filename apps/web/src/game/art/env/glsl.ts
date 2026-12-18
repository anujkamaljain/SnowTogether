/** GLSL helpers shared by the environment shaders (prefixed st_ to avoid clashes). */
export const GLSL_NOISE = /* glsl */ `
float st_hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 st_hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}
float st_noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = st_hash12(i);
  float b = st_hash12(i + vec2(1.0, 0.0));
  float c = st_hash12(i + vec2(0.0, 1.0));
  float d = st_hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float st_fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * st_noise(p);
    p = p * 2.03 + vec2(17.1, 9.7);
    a *= 0.5;
  }
  return s * 1.0667;
}
float st_fbm2(vec2 p) {
  return (st_noise(p) * 0.6667 + st_noise(p * 2.03 + vec2(17.1, 9.7)) * 0.3333);
}
`;

/** Standard closing of a custom ShaderMaterial (linear HDR in, display out). */
export const GLSL_OUTPUT = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;
