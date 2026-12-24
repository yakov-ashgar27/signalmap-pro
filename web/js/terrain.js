/** מפת הקליטה כתבליט תלת־ממדי (WebGL2, ללא ספריות). גובה = עוצמה. גרירה מסובבת. */
import { LUT } from './heatmap.js';

const VS = `#version 300 es
in vec3 p; in vec3 n; in float t; uniform mat4 m; uniform float rise; out float vt; out vec3 vn; out float vy;
void main(){ vt=t; vn=normalize(vec3(n.x*rise,n.y,n.z*rise)); vy=p.y; gl_Position=m*vec4(p.x,p.y*rise,p.z,1.); }`;
const FS = `#version 300 es
precision highp float; in float vt; in vec3 vn; in float vy; uniform sampler2D lut; uniform vec4 flatColor; uniform float lines; out vec4 o;
void main(){
  if(flatColor.a>0.){ o=flatColor; return; }
  vec3 c=texture(lut,vec2(clamp(vt,0.,1.)*.999+.0005,.5)).rgb;
  float light=.62+.5*max(0.,dot(normalize(vn),normalize(vec3(-.45,.8,.35))));
  c*=light;
  if(lines>0.){ float g=vt*10.; float w=fwidth(g); float d=abs(fract(g-.5)-.5); c=mix(c*.45,c,smoothstep(w*.6,w*1.7,d)); }
  o=vec4(c,1.);
}`;

const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };

export class Terrain {
  yaw = -0.6;
  pitch = 0.75;
  touched = false;

  constructor(canvas, label) {
    this.canvas = canvas;
    this.label = label;
    const gl = (this.gl = canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true }));
    if (!gl) return;
    const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const pr = (this.program = gl.createProgram());
    gl.attachShader(pr, shader(gl.VERTEX_SHADER, VS));
    gl.attachShader(pr, shader(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(pr);
    gl.useProgram(pr);
    this.u = Object.fromEntries(['m', 'rise', 'flatColor', 'lines', 'lut'].map((k) => [k, gl.getUniformLocation(pr, k)]));
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1024, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(LUT));
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.enable(gl.DEPTH_TEST);
    this.buffer = gl.createBuffer();
    this.index = gl.createBuffer();

    const drag = new Map();
    canvas.addEventListener('pointerdown', (e) => { drag.set(e.pointerId, [e.clientX, e.clientY]); canvas.setPointerCapture(e.pointerId); this.touched = true; });
    canvas.addEventListener('pointermove', (e) => {
      const last = drag.get(e.pointerId);
      if (!last) return;
      this.turn((e.clientX - last[0]) * 0.008, (e.clientY - last[1]) * 0.006);
      drag.set(e.pointerId, [e.clientX, e.clientY]);
    });
    for (const k of ['pointerup', 'pointercancel']) canvas.addEventListener(k, (e) => drag.delete(e.pointerId));
    canvas.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }[e.key];
      if (d) { e.preventDefault(); this.touched = true; this.turn(...d); }
    });
  }

  get ok() { return !!this.gl; }

  turn(yaw, pitch) {
    this.yaw += yaw;
    this.pitch = Math.min(1.45, Math.max(0.2, this.pitch + pitch));
    this.request();
  }

  /** field: שדה IDW; range: טווח הערכים; samples ו-best לסימונים. */
  setData(field, range, samples, best) {
    const { gl } = this;
    const { nx, ny, w, h, v } = field;
    const S = Math.max(w, h) / 2;
    const T = (value) => Math.min(1, Math.max(0, (value - range[0]) / (range[1] - range[0])));
    const H = (t) => 0.06 + 0.72 * t;
    const X = (x) => (x - w / 2) / S;
    const Z = (y) => (y - h / 2) / S;
    const data = [];
    const idx = [];
    const add = (x, y, z, a, b, c, t) => data.push(x, y, z, a, b, c, t) / 7 - 1;
    const at = (i, j) => H(T(v[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))]));
    const dx = (2 * w) / S / (nx - 1);
    const dz = (2 * h) / S / (ny - 1);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      add(X((i / (nx - 1)) * w), at(i, j), Z((j / (ny - 1)) * h), (at(i - 1, j) - at(i + 1, j)) / dx, 1, (at(i, j - 1) - at(i, j + 1)) / dz, T(v[j * nx + i]));
    }
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) { const k = j * nx + i; idx.push(k, k + 1, k + nx, k + 1, k + nx + 1, k + nx); }
    // דפנות, כדי שהתבליט ייראה כגוש
    const edge = [];
    for (let i = 0; i < nx; i++) edge.push([i, 0, 0, -1]);
    for (let j = 0; j < ny; j++) edge.push([nx - 1, j, 1, 0]);
    for (let i = nx - 1; i >= 0; i--) edge.push([i, ny - 1, 0, 1]);
    for (let j = ny - 1; j >= 0; j--) edge.push([0, j, -1, 0]);
    let prev = -1;
    for (const [i, j, nX, nZ] of edge) {
      const t = T(v[j * nx + i]);
      const x = X((i / (nx - 1)) * w), z = Z((j / (ny - 1)) * h);
      const a = add(x, at(i, j), z, nX * 9, 0.01, nZ * 9, t);
      add(x, 0, z, nX * 9, 0.01, nZ * 9, t);
      if (prev >= 0) idx.push(prev, a, prev + 1, a, a + 1, prev + 1);
      prev = a;
    }
    this.solid = idx.length;
    const box = (x, z, y0, y1, r) => {
      const b = data.length / 7;
      for (const y of [y0, y1]) for (const [a, c] of [[-r, -r], [r, -r], [r, r], [-r, r]]) add(x + a, y, z + c, 0, 1, 0, 0);
      for (let k = 0; k < 4; k++) { const n = (k + 1) % 4; idx.push(b + k, b + n, b + 4 + k, b + n, b + 4 + n, b + 4 + k); }
      idx.push(b + 4, b + 5, b + 6, b + 4, b + 6, b + 7);
    };
    const surf = (p) => at(Math.round((p.x / w) * (nx - 1)), Math.round((p.y / h) * (ny - 1)));
    for (const s of samples) box(X(s.x), Z(s.y), surf(s), surf(s) + 0.05, 0.011);
    this.pins = idx.length;
    this.best = null;
    if (best) {
      const y = surf(best) + 0.42;
      box(X(best.x), Z(best.y), surf(best), y, 0.014);
      this.best = [X(best.x), y + 0.05, Z(best.y)];
    }
    this.count = idx.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    [['p', 3, 0], ['n', 3, 12], ['t', 1, 24]].forEach(([name, size, off]) => {
      const loc = gl.getAttribLocation(this.program, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 28, off);
    });
    this.request();
  }

  start() {
    this.active = true;
    this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.touched = this.calm;
    this.born = performance.now();
    this.request();
  }

  stop() { this.active = false; this.label.hidden = true; }

  request() {
    if (!this.active || this.pending) return;
    this.pending = requestAnimationFrame((now) => { this.pending = 0; this.frame(now); });
  }

  frame(now) {
    if (!this.active || !this.count) return;
    const age = (now - this.born) / 1000;
    const k = this.calm ? 1 : Math.min(1, age / 0.9);
    const rise = 1 - (1 - k) ** 3;
    if (!this.touched) this.yaw += 0.0035;
    this.draw(rise);
    if (k < 1 || !this.touched) this.request();
  }

  draw(rise) {
    const { gl, canvas, u } = this;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) { canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr); }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.078, 0.09, 0.106, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const aspect = cw / ch;
    const f = 1 / Math.tan(0.33);
    const dist = 4.1 * Math.max(1, 1.12 / aspect);
    const proj = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, -1.02, -1, 0, 0, -0.202, 0];
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const view = [cy, sy * sp, -sy * cp, 0, 0, cp, sp, 0, sy, -cy * sp, cy * cp, 0, 0, -0.28 * cp, -dist - 0.28 * sp, 1];
    // הסיבוב סביב Y ואז הטיה: העמודות בסדר column-major
    view[2] = -sy * cp; view[10] = cy * cp;
    const m = mul(proj, view);
    gl.uniformMatrix4fv(u.m, false, m);
    gl.uniform1f(u.rise, Math.max(0.001, rise));
    gl.uniform1f(u.lines, this.contours === false ? 0 : 1);
    const part = (from, to, color) => { if (to > from) { gl.uniform4f(u.flatColor, ...color); gl.drawElements(gl.TRIANGLES, to - from, gl.UNSIGNED_INT, from * 4); } };
    part(0, this.solid, [0, 0, 0, 0]);
    part(this.solid, this.pins, [1, 1, 1, 1]);
    part(this.pins, this.count, [0.49, 0.77, 1, 1]);
    this.label.hidden = !this.best;
    if (this.best) {
      const [x, y0, z] = this.best, y = y0 * rise;
      const q = [0, 1, 3].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
      this.label.style.left = `${canvas.offsetLeft + ((q[0] / q[2] + 1) / 2) * cw}px`;
      this.label.style.top = `${canvas.offsetTop + ((1 - q[1] / q[2]) / 2) * ch}px`;
    }
  }
}
