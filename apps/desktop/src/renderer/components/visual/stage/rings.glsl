// The barcode tuner bent into a dial: one tick for each pitch, bass at the top, mirrored left and right.
// The red tick is the place in the song, and each beat of the bass sends a ring outwards.
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float r = length(p);
  float turn = atan(p.x, p.y) / 6.2831853;      // 0 at the top, -0.5 to 0.5 round the dial
  float ticks = 144.0;
  float cell = floor(turn * ticks + 0.5);
  float within = abs(turn * ticks - cell);
  float level = band(abs(cell) / (ticks * 0.5));
  float inner = 0.16;
  float rest = mod(cell, 6.0) < 0.5 ? 0.018 : 0.009;
  float outer = inner + rest + 0.14 * level;
  float aa = 1.5 / u_res.y;
  float radial = smoothstep(inner - aa, inner, r) * (1.0 - smoothstep(outer, outer + aa, r));
  float tick = radial * (1.0 - smoothstep(0.24, 0.36, within));
  float sung = step(fract(turn + 1.0), u_progress);
  vec3 colour = INK;
  // Rings that leave the dial with the bass and fade on the way out.
  float wave = fract(r * 2.2 - u_time * 0.12);
  float ring = (1.0 - smoothstep(0.0, 0.035, abs(wave - 0.5))) * smoothstep(0.32, 0.38, r) * smoothstep(0.95, 0.45, r);
  colour += SAGE * ring * (0.03 + 0.14 * u_bass);
  colour = mix(colour, mix(SAGE * 0.55, SAGE, sung), tick * (0.5 + 0.5 * level));
  colour = mix(colour, SAGE, (1.0 - smoothstep(0.0, aa * 1.5, abs(r - (inner - 0.012)))) * 0.35);
  // The needle.
  float needleTurn = abs(fract(turn + 1.0) - u_progress);
  needleTurn = min(needleTurn, 1.0 - needleTurn) * 6.2831853 * r;
  float needle = (1.0 - smoothstep(0.0015, 0.0015 + aa, needleTurn)) * smoothstep(inner - 0.03, inner - 0.03 + aa, r) * (1.0 - smoothstep(0.33, 0.33 + aa, r));
  colour = mix(colour, NEEDLE, needle);
  // The core breathes with the whole sound.
  colour += ACCENT * (1.0 - smoothstep(0.0, inner - 0.04, r)) * (0.03 + 0.16 * u_level) * (1.0 - r / inner);
  gl_FragColor = vec4(colour, 1.0);
}
