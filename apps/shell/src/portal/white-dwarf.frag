#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform sampler2D u_plate;
uniform vec2 u_plate_size;
uniform vec2 u_viewport;
uniform vec2 u_resolution;
uniform vec2 u_crop_origin;
uniform float u_time;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(cell), hash(cell + vec2(1.0, 0.0)), w.x),
    mix(hash(cell + vec2(0.0, 1.0)), hash(cell + 1.0), w.x),
    w.y
  );
}

float dust(vec2 position, float density, float threshold, float speed) {
  vec2 drift = vec2(0.0031, 0.0042) * u_time * speed;
  vec2 grid = (position - drift) * density;
  vec2 cell = floor(grid);
  float seed = hash(cell);
  vec2 center = 0.2 + 0.6 * vec2(hash(cell + 17.7), hash(cell - 14.1));
  float distanceToStar = length(fract(grid) - center);
  float pulse = 0.68 + 0.32 * sin(u_time * 0.56 + seed * 41.0);
  return step(threshold, seed) * pulse * exp(-distanceToStar * 26.0);
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  float cover = max(u_viewport.x / u_plate_size.x, u_viewport.y / u_plate_size.y);
  vec2 crop = u_viewport / (u_plate_size * cover);

  vec2 plateUV = uv * crop + (1.0 - crop) * u_crop_origin;

  // Let light move around the original filaments without repainting the plate.
  bool portrait = u_plate_size.x < u_plate_size.y;
  vec2 center = portrait ? vec2(0.493, 0.270) : vec2(0.712, 0.266);
  float radius = portrait ? 0.222 : 0.418;
  vec2 p = (plateUV - center) * vec2(u_plate_size.x / u_plate_size.y, 1.0) / radius;
  float distanceToCenter = length(p);
  float coronaLight = 0.0;
  if (distanceToCenter > 1.0 && distanceToCenter < 1.66) {
    float corona = smoothstep(1.0, 1.16, distanceToCenter)
      * (1.0 - smoothstep(1.15, 1.66, distanceToCenter));
    vec2 tangent = vec2(-p.y, p.x) / distanceToCenter;
    vec2 flow = vec2(noise(p * 5.0 + u_time * 0.23), noise(p.yx * 8.0 - u_time * 0.26));
    float ripple = sin(u_time * 0.42 + noise(p * 3.9) * 6.0);
    vec2 shift = ((flow - 0.52) * 0.028 + tangent * ripple * 0.006) * corona;
    float red = texture2D(u_plate, plateUV + shift).r;
    float emission = smoothstep(0.045, 0.33, red) * (1.0 - smoothstep(0.45, 0.94, red));
    coronaLight = emission * corona * (0.037 + ripple * 0.027);
  }

  // Two faint dust planes move at different speeds and vanish against brighter stellar gas.
  vec2 plane = uv * vec2(u_viewport.x / u_viewport.y, 1.0);
  float grains = dust(plane, 30.0, 0.96, 1.0) + dust(plane + 3.5, 16.0, 0.94, 1.6);
  float blue = texture2D(u_plate, plateUV).b;
  float dustLight = grains * 0.21 * (1.0 - smoothstep(0.03, 0.27, blue));
  vec3 light = vec3(0.82, 0.88, 1.0) * coronaLight + vec3(0.81, 0.88, 1.0) * dustLight;
  gl_FragColor = vec4(light, light.b);
}
