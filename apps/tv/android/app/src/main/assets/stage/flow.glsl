// Slow smoke in the room's colours: ink, olive and sage, with terracotta where it folds. The sound
// stirs it, and the fine upright lines are the barcode texture. The smoke is a point pushed around
// by three rounds of sines, a dozen sines for each point and no noise.
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float t = u_time * 0.09;
  float stir = 0.55 + 0.35 * u_bass;
  vec2 q = p * 2.0;
  q += stir * vec2(sin(q.y * 1.3 + t), cos(q.x * 1.1 - 0.8 * t));
  q += stir * 0.7 * vec2(sin(q.y * 1.9 - 1.2 * t + 1.7), cos(q.x * 1.6 + t + 0.9));
  q += stir * 0.45 * vec2(sin(q.y * 2.7 + 0.7 * t + 3.1), cos(q.x * 2.3 - 1.4 * t + 2.2));
  float f = 0.5 + 0.25 * (sin(q.x * 1.1 + 0.6 * t) + sin(q.y * 1.3 - 0.4 * t));
  float fold = 0.5 + 0.5 * sin(q.x * 2.1 - q.y * 1.7 + t);
  vec3 olive = vec3(0.16, 0.20, 0.15);
  vec3 colour = mix(INK, olive, smoothstep(0.2, 0.6, f));
  colour = mix(colour, SAGE * 0.8, smoothstep(0.55, 0.95, f) * (0.4 + 0.45 * u_level));
  colour = mix(colour, ACCENT, smoothstep(0.9, 1.0, fold) * smoothstep(0.5, 0.8, f) * (0.1 + 0.45 * u_level));
  float lines = 0.9 + 0.1 * step(0.5, fract(gl_FragCoord.x / 4.0));
  float edge = smoothstep(1.3, 0.3, length(p));
  gl_FragColor = vec4(colour * lines * mix(0.55, 1.0, edge), 1.0);
}
