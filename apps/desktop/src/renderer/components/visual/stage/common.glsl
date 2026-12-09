#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_res;
uniform float u_time;
uniform float u_bands[16];
uniform float u_bass;
uniform float u_level;
uniform float u_progress;
const vec3 INK = vec3(0.047, 0.063, 0.051);
const vec3 SAGE = vec3(0.663, 0.710, 0.627);
const vec3 ACCENT = vec3(0.878, 0.537, 0.353);
const vec3 NEEDLE = vec3(0.898, 0.282, 0.302);
// The level of the sound at x, 0 for the lowest band to 1 for the highest.
float band(float x) {
  float at = clamp(x, 0.0, 1.0) * 15.0;
  float sum = 0.0;
  for (int i = 0; i < 16; i++) sum += u_bands[i] * max(0.0, 1.0 - abs(at - float(i)));
  return sum;
}
