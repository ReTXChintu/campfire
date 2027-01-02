import type { Frame } from "./decoding";

const VERTEX = `#version 300 es
out vec2 at;
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  at = vec2(corner.x, 1.0 - corner.y);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

// Whole-number textures, so a 10-bit picture arrives exactly as it was decoded. They can't be
// smoothed by the graphics card, hence the smoothing by hand; at its own size a picture's
// brightness is read one to one.
const FRAGMENT = `#version 300 es
precision highp float;
precision highp usampler2D;
uniform usampler2D luma, blue, red;
uniform float top;
uniform vec4 range;
uniform vec4 matrix;
in vec2 at;
out vec4 colour;

float look(usampler2D plane, vec2 place) {
  ivec2 last = textureSize(plane, 0) - 1;
  vec2 p = place - 0.5;
  vec2 f = fract(p);
  ivec2 i = ivec2(floor(p));
  float a = float(texelFetch(plane, clamp(i, ivec2(0), last), 0).r);
  float b = float(texelFetch(plane, clamp(i + ivec2(1, 0), ivec2(0), last), 0).r);
  float c = float(texelFetch(plane, clamp(i + ivec2(0, 1), ivec2(0), last), 0).r);
  float d = float(texelFetch(plane, clamp(i + ivec2(1, 1), ivec2(0), last), 0).r);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y) / top;
}

void main() {
  vec2 size = vec2(textureSize(luma, 0));
  vec2 half_ = vec2(textureSize(blue, 0));
  float y = (look(luma, at * size) - range.x) * range.y;
  // Colour sits level with the left of each pair of pixels, not between them.
  vec2 place = at * half_ + vec2(half_.x < size.x ? 0.25 : 0.0, 0.0);
  float u = (look(blue, place) - range.z) * range.w;
  float v = (look(red, place) - range.z) * range.w;
  vec3 rgb = vec3(y + matrix.x * v, y - matrix.y * u - matrix.z * v, y + matrix.w * u);
  // The screen shows 8 bits: a faint pattern in place of bands across a dark sky.
  ivec2 cell = ivec2(gl_FragCoord.xy) & 3;
  int order = ((cell.x ^ cell.y) & 1) * 8 + (cell.y & 1) * 4 + (((cell.x ^ cell.y) >> 1) & 1) * 2 + ((cell.y >> 1) & 1);
  colour = vec4(rgb + (top > 255.0 ? (float(order) + 0.5) / 16.0 - 0.5 : 0.0) / 255.0, 1.0);
}`;

/** How much red and blue count towards brightness, which is how colour is taken out of it again. */
const WEIGHTS: Record<number, [number, number]> = { 1: [0.2126, 0.0722], 5: [0.299, 0.114], 6: [0.299, 0.114], 9: [0.2627, 0.0593] };

export type Painter = { paint: (frame: Frame) => void; destroy: () => void };

/** Draws decoded pictures on a canvas. Null where WebGL 2 isn't to be had. */
export function painterFor(canvas: HTMLCanvasElement, colour: { matrix: number; full: boolean } | null): Painter | null {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" });
  if (!gl) return null;

  let program: WebGLProgram;
  let sizes: string[];
  const prepare = () => {
    program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    sizes = ["", "", ""];
    ["luma", "blue", "red"].forEach((name, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, side, gl.NEAREST);
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
    });
    return true;
  };
  if (!prepare()) return null;

  const lost = (event: Event) => event.preventDefault();
  const restored = () => void prepare();
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);

  const upload = (unit: number, data: Uint16Array<ArrayBuffer>, width: number, height: number) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    const size = `${width}x${height}`;
    if (sizes[unit] === size) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED_INTEGER, gl.UNSIGNED_SHORT, data);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, width, height, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, data);
    sizes[unit] = size;
  };

  return {
    paint(frame) {
      if (gl.isContextLost()) return;
      upload(0, frame.y, frame.width, frame.height);
      upload(1, frame.cb, frame.chromaWidth, frame.chromaHeight);
      upload(2, frame.cr, frame.chromaWidth, frame.chromaHeight);
      const top = 2 ** frame.bitDepth - 1;
      const step = 2 ** (frame.bitDepth - 8);
      // What a file doesn't say is what's usual for its size.
      const [red, blue] = WEIGHTS[colour?.matrix ?? 2] ?? WEIGHTS[frame.height > 576 ? 1 : 6];
      const green = 1 - red - blue;
      const at = (name: string) => gl.getUniformLocation(program, name);
      gl.uniform1f(at("top"), top);
      if (colour?.full) gl.uniform4f(at("range"), 0, 1, (128 * step) / top, 1);
      else gl.uniform4f(at("range"), (16 * step) / top, top / (219 * step), (128 * step) / top, top / (224 * step));
      gl.uniform4f(at("matrix"), 2 * (1 - red), (2 * (1 - blue) * blue) / green, (2 * (1 - red) * red) / green, 2 * (1 - blue));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    destroy() {
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
    },
  };
}
