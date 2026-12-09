// A map of a hill that the bass lifts: contour lines in sage, every fifth one stronger, one in the accent.
// The ground is five slow waves, not noise: their slope is known exactly, so each point costs five
// sines and five cosines, which a television's graphics chip draws without dropping frames.
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y * 1.5;
  float t = u_time * 0.05;
  float h = 0.5;
  vec2 slope = vec2(0.0);
  vec2 k;
  float a;
  k = vec2(1.7, 0.9);   a = 0.150; h += a * sin(dot(p, k) + t);              slope += a * k * cos(dot(p, k) + t);
  k = vec2(-1.1, 2.3);  a = 0.110; h += a * sin(dot(p, k) - 0.8 * t + 1.3);  slope += a * k * cos(dot(p, k) - 0.8 * t + 1.3);
  k = vec2(3.1, -1.6);  a = 0.070; h += a * sin(dot(p, k) + 1.3 * t + 4.1);  slope += a * k * cos(dot(p, k) + 1.3 * t + 4.1);
  k = vec2(-2.6, -3.4); a = 0.050; h += a * sin(dot(p, k) - 1.1 * t + 2.2);  slope += a * k * cos(dot(p, k) - 1.1 * t + 2.2);
  k = vec2(5.3, 2.1);   a = 0.028; h += a * sin(dot(p, k) + 1.7 * t + 0.7);  slope += a * k * cos(dot(p, k) + 1.7 * t + 0.7);
  float lift = 0.06 + 0.3 * u_bass;
  float hill = exp(-dot(p, p) * 1.2);
  h += lift * hill + 0.05 * u_level;
  slope += lift * hill * -2.4 * p;
  float lines = 20.0;
  float v = h * lines;
  float away = abs(fract(v) - 0.5);
  // How far the nearest line is, in pixels.
  float px = (0.5 - away) / max(length(slope) * lines * 1.5, 1e-4) * u_res.y;
  float line = 1.0 - smoothstep(0.6, 1.8, px);
  float index = floor(v + 0.5);
  float major = step(4.5, mod(index, 5.0));
  float marked = 1.0 - step(0.5, abs(index - floor(lines * (0.42 + 0.3 * u_progress))));
  vec3 colour = INK + SAGE * 0.035 * h;
  colour = mix(colour, SAGE, line * (0.22 + 0.3 * major + 0.25 * u_level));
  colour = mix(colour, ACCENT, line * marked * 0.9);
  float edge = smoothstep(1.9, 0.5, length(p));
  gl_FragColor = vec4(mix(INK, colour, edge), 1.0);
}
