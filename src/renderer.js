// Raw WebGL2 renderer.
// Pass 1 draws the lit bouquet into a tiny framebuffer where one pixel is one tile.
// Pass 2 covers the screen with tiles: each tile takes one flat colour from pass 1
// and shows a faint monospace glyph from an atlas drawn at startup.

import { STRIDE, FLIGHT, mulberry32 } from './bouquet.js';

const GEOM_GLYPHS = '01{}[]()<>/\\|=+-*;:#%&$@ilxo~^';
const SPECIAL = '.+*';
const ATLAS_CELL = 32;
const ATLAS_COLS = 16;

const VS_SCENE = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNor;
layout(location=2) in vec3 aCol;
layout(location=3) in vec3 aMat;
layout(location=4) in vec4 aChunk;
layout(location=5) in vec4 aFly;
layout(location=6) in float aAppear;
uniform mat4 uProj, uView, uModel;
uniform float uTime, uDur;
out vec3 vNor, vCol, vMat, vPos;
out float vGlow;
vec3 rotAxis(vec3 v, vec3 k, float a) {
  float c = cos(a), s = sin(a);
  return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c);
}
void main() {
  float k = clamp((uTime - aChunk.w) / uDur, 0.0, 1.0);
  // easeOutBack: a small overshoot gives each cluster a 'click' as it locks in.
  float km = k - 1.0;
  float e = 1.0 + 2.2 * km * km * km + 1.2 * km * km;
  float wait = 1.0 - e;
  float w0 = max(wait, 0.0);
  float since = uTime - aChunk.w - uDur;
  float flash = since >= 0.0 ? exp(-since * 12.0) : 0.0;
  float vis = smoothstep(aAppear, aAppear + 0.3, uTime);
  vec3 axis = normalize(cross(aFly.xyz, vec3(0.31, 1.0, 0.17)) + vec3(1e-4));
  float ang = aFly.w * w0;
  float ph = aChunk.w * 9.0;
  vec3 bob = vec3(sin(uTime * 1.7 + ph), cos(uTime * 1.3 + ph * 0.6), sin(uTime * 1.1 + ph * 0.3)) * 0.06 * w0;
  vec3 c = aChunk.xyz;
  vec3 p = c + rotAxis(aPos - c, axis, ang) * vis + aFly.xyz * wait + bob;
  vec3 n = rotAxis(aNor, axis, ang);
  if (abs(aMat.z - 3.0) < 0.5) {
    // Ribbon: swing around the waist, as if being tied.
    float a = w0 * 3.0 * sign(aFly.w + 1e-4);
    mat2 r = mat2(cos(a), -sin(a), sin(a), cos(a));
    p.xz = r * p.xz;
    n.xz = r * n.xz;
  }
  vec4 w = uModel * vec4(p, 1.0);
  vPos = w.xyz;
  vNor = mat3(uModel) * n;
  vCol = aCol;
  vMat = aMat;
  vGlow = w0 * vis * 0.3 + flash * 0.7;
  gl_Position = uProj * uView * w;
}`;

const FS_SCENE = `#version 300 es
precision highp float;
in vec3 vNor, vCol, vMat, vPos;
in float vGlow;
uniform vec3 uEye;
layout(location=0) out vec4 outColor;
void main() {
  vec3 N = normalize(vNor);
  vec3 V = normalize(uEye - vPos);
  float back = 0.0;
  if (dot(N, V) < 0.0) { N = -N; back = 1.0; }
  float kind = vMat.z;
  bool petal = kind > 0.5 && kind < 1.5;
  bool ribbon = kind > 2.5 && kind < 3.5;
  bool paper = kind < 0.5;
  float ao = mix(vMat.x, vMat.y, back);
  vec3 alb = pow(vCol, vec3(2.2));

  // Warm key light from the upper left, cool soft fill from the right.
  vec3 L = normalize(vec3(-0.55, 0.72, 0.6));
  vec3 F = normalize(vec3(0.8, 0.1, 0.5));
  vec3 keyC = vec3(1.0, 0.86, 0.72) * 2.0;
  vec3 fillC = vec3(0.62, 0.58, 0.64) * 0.26;
  vec3 ambC = vec3(0.4, 0.33, 0.32) * 0.32;
  float wrap = petal ? 0.4 : (paper ? 0.02 : 0.25);
  float nl = max((dot(N, L) + wrap) / (1.0 + wrap), 0.0);
  float nf = max(dot(N, F) * 0.5 + 0.5, 0.0);
  vec3 col = alb * (keyC * nl * (0.3 + 0.7 * ao) + fillC * nf * ao + ambC * ao);

  if (petal) {
    float tr = pow(max(dot(-N, L), 0.0), 1.5);
    col += alb * vec3(1.0, 0.62, 0.6) * tr * 0.4 * ao;
  }
  vec3 H = normalize(L + V);
  float sp = pow(max(dot(N, H), 0.0), ribbon ? 30.0 : 14.0);
  col += keyC * sp * (ribbon ? 0.14 : (paper ? 0.025 : 0.05)) * ao;
  // Lit insides: petals glow softly as if light comes through them.
  col += alb * (petal ? vec3(0.95, 0.62, 0.6) * 0.55 : vec3(0.35, 0.25, 0.18) * 0.25) * back * ao;
  float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  col += alb * rim * 0.16 * ao;
  col += alb * vGlow * 0.9 + vec3(0.06, 0.03, 0.04) * vGlow;

  col = 1.0 - exp(-col * 1.15);
  outColor = vec4(pow(col, vec3(1.0 / 2.2)), 1.0);
}`;

const VS_PART = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aCol;
layout(location=2) in float aCode;
uniform mat4 uProj, uView;
uniform float uPoints;
out vec3 vCol;
out float vCode;
out float vBig;
void main() {
  vCol = aCol;
  vCode = aCode;
  // Bright sparkles become a small plus of 5 tiles so the glyph can be read.
  vBig = (uPoints > 0.5 && aCode > 0.45 && aCode < 0.9) ? 1.0 : 0.0;
  gl_PointSize = vBig > 0.5 ? 3.0 : 1.0;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}`;

const FS_PART = `#version 300 es
precision highp float;
in vec3 vCol;
in float vCode;
in float vBig;
layout(location=0) out vec4 outColor;
void main() {
  if (vBig > 0.5) {
    vec2 q = abs(gl_PointCoord - 0.5);
    if (q.x > 0.2 && q.y > 0.2) discard;
  }
  outColor = vec4(vCol, vCode);
}`;

const VS_SCREEN = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS_SCREEN = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uAtlas;
uniform vec2 uFb;
uniform float uTile;
uniform vec2 uAtlasGrid;
uniform float uGeomCount;
uniform vec3 uSpecial;
uniform float uTime;
uniform float uBeams;
uniform float uGlyphLod;
out vec4 outColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float glyph(float idx, vec2 local) {
  float c = mod(idx, uAtlasGrid.x);
  float r = floor(idx / uAtlasGrid.x);
  vec2 uv = vec2((c + local.x) / uAtlasGrid.x, (r + 1.0 - local.y) / uAtlasGrid.y);
  return textureLod(uAtlas, uv, uGlyphLod).r;
}
void main() {
  vec2 tf = gl_FragCoord.xy / uTile;
  ivec2 tile = ivec2(floor(tf));
  vec2 local = fract(tf);
  vec4 s = texelFetch(uScene, clamp(tile, ivec2(0), ivec2(uFb) - 1), 0);
  vec2 uvT = (vec2(tile) + 0.5) / uFb;
  float h = hash(vec2(tile) + 0.37);
  vec3 bg = vec3(0.051);
  float gGeom = glyph(floor(h * uGeomCount), local);
  float gap = uTile >= 5.0 ? mix(0.88, 1.0, step(1.0 / uTile, local.x) * step(1.0 / uTile, local.y)) : 1.0;

  vec3 col;
  if (s.a > 0.9) {
    vec3 hi = min(s.rgb * 1.38 + 0.05, vec3(1.0));
    col = mix(s.rgb * 0.82, hi, gGeom * 0.85);
    col = mix(bg, col, gap);
  } else if (s.a > 0.1) {
    float idx = s.a < 0.375 ? uSpecial.x : (s.a < 0.625 ? uSpecial.y : uSpecial.z);
    float g = glyph(idx, local);
    col = bg + s.rgb * (0.3 + 1.1 * g);
  } else {
    vec3 glow = textureLod(uScene, uvT, 2.0).rgb * 0.55 + textureLod(uScene, uvT, 3.5).rgb * 0.6;
    // Faint warm light beams behind the bouquet, plus a soft glow halo.
    vec2 p = (vec2(tile) + 0.5) / uFb.y;
    vec2 d = p - vec2(0.5 * uFb.x / uFb.y, 0.56);
    vec2 dir = normalize(vec2(0.62, -1.0));
    float x = dot(d, vec2(-dir.y, dir.x));
    float along = dot(d, dir);
    float b = 0.6 * pow(0.5 + 0.5 * sin(x * 11.0 + 0.8 + uTime * 0.04), 5.0)
            + 0.4 * pow(0.5 + 0.5 * sin(x * 23.0 + 2.1 - uTime * 0.06), 9.0);
    float fade = (1.0 - smoothstep(-0.6, 0.9, along)) * exp(-dot(d, d) * 1.5);
    vec3 beam = vec3(0.45, 0.28, 0.14) * b * fade * uBeams * 0.75;
    // Fade out towards the bottom edge of the stage so nothing ends in a hard line.
    vec3 v = (glow * 0.3 + beam) * smoothstep(0.0, 0.14, uvT.y);
    col = bg + v * (0.45 + 0.9 * gGeom);
  }
  outColor = vec4(col, 1.0);
}`;

// ---------- GL helpers ----------
function shader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    throw new Error('Shader error: ' + gl.getShaderInfoLog(s));
  }
  return s;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, shader(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error('Link error: ' + gl.getProgramInfoLog(p));
  }
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    u[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

// ---------- matrices (column-major) ----------
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

function lookAt(e, t, up) {
  let z = [e[0] - t[0], e[1] - t[1], e[2] - t[2]];
  const zl = Math.hypot(...z);
  z = z.map((v) => v / zl);
  let x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
  const xl = Math.hypot(...x);
  x = x.map((v) => v / xl);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const d = (a) => -(a[0] * e[0] + a[1] * e[1] + a[2] * e[2]);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, d(x), d(y), d(z), 1]);
}

function modelMatrix(out, yaw, pitch) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  // Rx(pitch) * Ry(yaw)
  out.set([cy, sp * sy, -cp * sy, 0, 0, cp, sp, 0, sy, -sp * cy, cp * cy, 0, 0, 0, 0, 1]);
  return out;
}

// ---------- drifting petals and twinkling sparkles ----------
export class Particles {
  constructor(pal, reduced, buildEnd) {
    const rng = mulberry32(77);
    this.pal = pal;
    this.start = buildEnd;
    this.speedMul = reduced ? 0.25 : 1;
    this.petals = [];
    this.sparks = [];
    const nP = reduced ? 6 : 26;
    const nS = reduced ? 10 : 44;
    for (let i = 0; i < nP; i++) {
      this.petals.push({
        x: (rng() * 2 - 1) * 1.05,
        z: rng() * 1.3 - 0.45,
        speed: 0.1 + rng() * 0.12,
        off: rng() * 3,
        ph: rng() * 6.28,
        wob: 0.4 + rng() * 0.6,
        r1: 0.6 + rng() * 1.4,
        r2: 0.4 + rng() * 1.1,
        size: 0.03 + rng() * 0.03,
        tone: rng(),
      });
    }
    for (let i = 0; i < nS; i++) {
      const a = rng() * 6.28;
      const rad = 0.75 + rng() * 0.6;
      this.sparks.push({
        p: [Math.cos(a) * rad, 0.45 + (rng() * 2 - 1) * 1.05, Math.sin(a) * rad * 0.7 + 0.2],
        rate: 0.8 + rng() * 2.2,
        ph: rng() * 6.28,
      });
    }
    this.petalVerts = this.petals.length * 6;
    this.data = new Float32Array((this.petalVerts + this.sparks.length) * 7);
  }

  update(t) {
    const d = this.data;
    const vis = Math.min(1, Math.max(0, (t - this.start) / 1.4));
    if (vis <= 0) return false;
    const tt = t * this.speedMul;
    const L = [-0.55, 0.72, 0.6];
    const range = 2.9;
    let o = 0;
    const put = (p, c, code) => {
      d[o++] = p[0];
      d[o++] = p[1];
      d[o++] = p[2];
      d[o++] = c[0];
      d[o++] = c[1];
      d[o++] = c[2];
      d[o++] = code;
    };
    for (const q of this.petals) {
      const life = (tt * q.speed + q.off) % range;
      const fade = vis * Math.min(1, life / 0.25, (range - life) / 0.35);
      const c = [
        q.x + 0.15 * Math.sin(tt * q.wob + q.ph),
        1.45 - life,
        q.z + 0.1 * Math.cos(tt * q.wob * 0.7 + q.ph),
      ];
      const a1 = tt * q.r1 + q.ph;
      const a2 = tt * q.r2;
      const U = [Math.cos(a1), Math.sin(a1) * Math.cos(a2), Math.sin(a1) * Math.sin(a2)];
      let V = [U[1] * 0.8 - U[2] * 0.5, U[2] * 0.3 - U[0] * 0.8, U[0] * 0.5 - U[1] * 0.3];
      const vl = Math.hypot(...V) || 1;
      V = V.map((x) => x / vl);
      const N = [U[1] * V[2] - U[2] * V[1], U[2] * V[0] - U[0] * V[2], U[0] * V[1] - U[1] * V[0]];
      const lit = 0.5 + 0.5 * Math.abs(N[0] * L[0] + N[1] * L[1] + N[2] * L[2]);
      const base = this.pal.mid.map((m, i) => (m + (this.pal.edge[i] - m) * q.tone * 0.6) * lit);
      const s = q.size * fade;
      const p0 = [c[0] + U[0] * s, c[1] + U[1] * s, c[2] + U[2] * s];
      const p1 = [c[0] + V[0] * s * 0.6, c[1] + V[1] * s * 0.6, c[2] + V[2] * s * 0.6];
      const p2 = [c[0] - U[0] * s, c[1] - U[1] * s, c[2] - U[2] * s];
      const p3 = [c[0] - V[0] * s * 0.6, c[1] - V[1] * s * 0.6, c[2] - V[2] * s * 0.6];
      put(p0, base, 1);
      put(p1, base, 1);
      put(p2, base, 1);
      put(p0, base, 1);
      put(p2, base, 1);
      put(p3, base, 1);
    }
    for (const sp of this.sparks) {
      const b = Math.pow(Math.max(0, Math.sin(tt * sp.rate + sp.ph)), 6) * vis;
      const code = b > 0.7 ? 0.75 : b > 0.35 ? 0.5 : 0.25;
      const k = Math.min(1, 0.3 + b);
      const p = b < 0.08 ? [0, -100, 0] : sp.p;
      put(p, [k, k * 0.9, k * 0.88], code);
    }
    return vis > 0;
  }
}

// ---------- renderer ----------
export class Renderer {
  constructor(gl, mesh, particles) {
    this.gl = gl;
    this.mesh = mesh;
    this.particles = particles;
    this.fbW = 0;
    this.fbH = 0;
    this.tile = 6;
    this.model = new Float32Array(16);
    this.init();
  }

  init() {
    const gl = this.gl;
    this.scene = program(gl, VS_SCENE, FS_SCENE);
    this.part = program(gl, VS_PART, FS_PART);
    this.screen = program(gl, VS_SCREEN, FS_SCREEN);

    // Bouquet mesh.
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.mesh.data, gl.STATIC_DRAW);
    const B = STRIDE * 4;
    const attr = (loc, size, off) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, B, off * 4);
    };
    attr(0, 3, 0);
    attr(1, 3, 3);
    attr(2, 3, 6);
    attr(3, 3, 9);
    attr(4, 4, 12);
    attr(5, 4, 16);
    attr(6, 1, 20);
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.mesh.index, gl.STATIC_DRAW);
    this.indexCount = this.mesh.index.length;
    this.indexType = this.mesh.index instanceof Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;

    // Particles (rewritten every frame).
    this.pvao = gl.createVertexArray();
    gl.bindVertexArray(this.pvao);
    this.pvbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pvbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.particles.data.byteLength, gl.DYNAMIC_DRAW);
    const PB = 7 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, PB, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, PB, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, PB, 24);

    this.svao = gl.createVertexArray();
    gl.bindVertexArray(null);

    this.atlas = this.makeAtlas();
    this.sceneTex = null;
    this.depth = null;
    this.fbo = gl.createFramebuffer();
  }

  makeAtlas() {
    const gl = this.gl;
    const chars = GEOM_GLYPHS + SPECIAL;
    const rows = Math.ceil(chars.length / ATLAS_COLS);
    const cv = document.createElement('canvas');
    cv.width = ATLAS_COLS * ATLAS_CELL;
    cv.height = rows * ATLAS_CELL;
    const g = cv.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, cv.width, cv.height);
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `bold ${Math.round(ATLAS_CELL * 0.8)}px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace`;
    for (let i = 0; i < chars.length; i++) {
      const x = (i % ATLAS_COLS) * ATLAS_CELL + ATLAS_CELL / 2;
      const y = Math.floor(i / ATLAS_COLS) * ATLAS_CELL + ATLAS_CELL / 2 + 1;
      g.fillText(chars[i], x, y);
    }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.atlasRows = rows;
    this.special = [GEOM_GLYPHS.length, GEOM_GLYPHS.length + 1, GEOM_GLYPHS.length + 2];
    return tex;
  }

  // width/height in device pixels, tile = device pixels per tile.
  resize(width, height, tile) {
    const gl = this.gl;
    this.width = width;
    this.height = height;
    this.tile = tile;
    const fw = Math.max(1, Math.ceil(width / tile));
    const fh = Math.max(1, Math.ceil(height / tile));
    if (fw === this.fbW && fh === this.fbH && this.sceneTex) return;
    this.fbW = fw;
    this.fbH = fh;
    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.depth) gl.deleteRenderbuffer(this.depth);
    this.sceneTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, fw, fh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    // Tiles are read with texelFetch (nearest); the mip chain is only used for the glow.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 4);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, fw, fh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.updateCamera();
  }

  // Fit the whole bouquet (including the sway) into the tile grid.
  updateCamera() {
    const aspect = this.fbW / this.fbH;
    const fov = (30 * Math.PI) / 180;
    const t = Math.tan(fov / 2);
    const b = this.mesh.bounds;
    // Extra vertical room: parts near the camera (ribbon tails, front heads) project larger.
    const hNeed = (b.maxY - b.minY) * 1.12;
    const wNeed = b.halfW * 2 * 1.05;
    const dist = Math.max(hNeed / (2 * t), wNeed / (2 * t * aspect)) + 0.3;
    const cy = (b.maxY + b.minY) / 2 - 0.02;
    const elev = 0.16;
    this.eye = [0, cy + Math.sin(elev) * dist, Math.cos(elev) * dist];
    this.proj = perspective(fov, aspect, 0.5, dist + 6);
    this.view = lookAt(this.eye, [0, cy, 0], [0, 1, 0]);
  }

  render(st) {
    const gl = this.gl;
    if (!this.sceneTex) return;

    // Pass 1: lit scene, one pixel per tile.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.fbW, this.fbH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    const sc = this.scene;
    gl.useProgram(sc.p);
    gl.uniformMatrix4fv(sc.u.uProj, false, this.proj);
    gl.uniformMatrix4fv(sc.u.uView, false, this.view);
    gl.uniformMatrix4fv(sc.u.uModel, false, modelMatrix(this.model, st.yaw, st.pitch));
    gl.uniform1f(sc.u.uTime, st.time);
    gl.uniform1f(sc.u.uDur, FLIGHT);
    gl.uniform3fv(sc.u.uEye, this.eye);
    gl.bindVertexArray(this.vao);
    gl.drawElements(gl.TRIANGLES, this.indexCount, this.indexType, 0);

    if (this.particles.update(st.time)) {
      const pt = this.part;
      gl.useProgram(pt.p);
      gl.uniformMatrix4fv(pt.u.uProj, false, this.proj);
      gl.uniformMatrix4fv(pt.u.uView, false, this.view);
      gl.bindVertexArray(this.pvao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.pvbo);
      // Re-specify the whole (tiny) buffer: the particle set can change size.
      gl.bufferData(gl.ARRAY_BUFFER, this.particles.data, gl.DYNAMIC_DRAW);
      gl.uniform1f(pt.u.uPoints, 0);
      gl.drawArrays(gl.TRIANGLES, 0, this.particles.petalVerts);
      gl.uniform1f(pt.u.uPoints, 1);
      gl.drawArrays(gl.POINTS, this.particles.petalVerts, this.particles.sparks.length);
    }
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);

    // Pass 2: tiles with glyphs.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    const sr = this.screen;
    gl.useProgram(sr.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(sr.u.uScene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.uniform1i(sr.u.uAtlas, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform2f(sr.u.uFb, this.fbW, this.fbH);
    gl.uniform1f(sr.u.uTile, this.tile);
    gl.uniform2f(sr.u.uAtlasGrid, ATLAS_COLS, this.atlasRows);
    gl.uniform1f(sr.u.uGeomCount, GEOM_GLYPHS.length);
    gl.uniform3f(sr.u.uSpecial, ...this.special);
    gl.uniform1f(sr.u.uTime, st.time);
    gl.uniform1f(sr.u.uBeams, st.beams);
    gl.uniform1f(sr.u.uGlyphLod, Math.max(0, Math.log2(ATLAS_CELL / this.tile)));
    gl.bindVertexArray(this.svao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }
}
