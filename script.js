// Venom Button — full fluid + multi-touch (smooth WebGL2 SDF)
const canvas = document.getElementById("gl");
const btn = document.getElementById("venom");
const label = document.getElementById("label");
const root = document.documentElement;
const cursorEl = document.getElementById("cursor");
const hintText = document.getElementById("hintText");
const ring1 = document.getElementById("ring1");
const ring2 = document.getElementById("ring2");
const ring3 = document.getElementById("ring3");
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const COARSE = matchMedia("(pointer: coarse)").matches;
const HINT_IDLE = COARSE ? "Touch near it — it senses you" : "Move closer — it senses you";
hintText.textContent = HINT_IDLE;
document.body.dataset.state = "idle";

let gl = canvas.getContext("webgl2", { antialias: false, powerPreference: "high-performance" });
if (!gl) root.classList.add("no-gl");
// If the GPU drops the context (tab pressure, driver reset), fall back to
// the CSS pill instead of leaving a transparent, invisible button.
canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); gl = null; root.classList.add("no-gl"); });

const NS = 30;     // strand pool shared by all pointers (see grab)
const NP = 14;     // points per strand
const NX = 256;    // extra fluid capsules (reach limbs, branchlets, bulges, droplets, trail)
const DATA_W = 1024; // width of the data texture carrying strand/capsule data
const PER = 10;    // max strands per pointer — fewer each as the crowd grows past 3
const SENSE = 520;   // tendrils follow from far away
const ATTRACT = 340; // inside this edge distance, the body itself is pulled toward the cursor
const GRAB = 150;    // strands latch on inside this distance
const SNAP = 580;   // backstop only: strands snap one by one well before this
// Grip points spread around the cursor/fingertip, ordered along the anchor
// fan so neighbouring tendrils wrap side by side instead of all landing on
// one spot.
const GRIP = [[-15, 2], [-12, -6], [-8, 9], [-5, -10], [0, 0],
              [3, 14], [7, -9], [10, 8], [13, -4], [15, 5]];

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const hash01 = (n) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };
// Layered breathing: a normal breath, a slower swell under it, and an
// occasional deep breath — never the metronome of a single sine.
const breathAt = (t) => REDUCED ? 0
  : (Math.sin(t * 1.32) + 0.38 * Math.sin(t * 0.51 + 1.2)
     + 0.55 * Math.pow(Math.max(Math.sin(t * 0.21 + 0.6), 0), 6)) / 1.45;

const VERT = `#version 300 es
in vec2 pos;
void main(){ gl_Position = vec4(pos, 0., 1.); }`;

const FRAG = `#version 300 es
precision highp float;
#define NS ${NS}
#define NP ${NP}
#define NX ${NX}
uniform vec2 uRes, uC, uHalf, uLight, uAxis, uBurstPos;
uniform float uDpr, uTime, uWob, uBreath, uPress, uGlow, uFirm, uTension, uIdle, uFlow;
uniform float uBurstT, uBurstAmp; // seconds since the click splash, and its strength
// Strand/capsule data rides in a texture, not uniforms: as uniforms it
// needed ~700 vec4 slots, past the 256 many phone GPUs allow, so the
// program failed to link there and the button never appeared.
uniform sampler2D uData;
#define SB_OFF ${NS * NP}
#define X_OFF ${NS * NP + NS}
#define XR_OFF ${NS * NP + NS + NX}
uniform int uXN;
uniform vec4 uBox;
out vec4 outColor;
vec4 fetch(int i){ return texelFetch(uData, ivec2(i, 0), 0); }

float smin(float a, float b, float k){
  if (!(b < 1e4) || !(k > 0. && k < 1e4)) return a; // far/NaN strand data must not poison the body
  float h = max(k - abs(a - b), 0.) / k;
  return min(a, b) - h * h * k * .25;
}
float sdCap(vec2 p, vec2 a, vec2 b, float ra, float rb){
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0., 1.);
  return length(pa - ba * h) - mix(ra, rb, h);
}
float sdPill(vec2 q, float hx, float r){
  q.x = max(abs(q.x) - hx, 0.);
  return length(q) - r;
}
vec4 map(vec2 p){
  vec2 q = p - uC;
  // Opposite multi-touch pulls stretch the body along the axis between
  // the fingers (with a faint tremor) instead of cancelling into a dead,
  // stuck-looking pill. uTension is 0 for one finger / same-direction
  // pulls, so the approved single-touch shape is untouched.
  float te = uTension * (.11 + .014 * sin(uTime * 26.));
  vec2 proj = dot(q, uAxis) * uAxis;
  q = q - te * proj + te * .45 * (q - proj);
  // Idle fluid warp: the whole silhouette slowly sloshes, waves running
  // through the body instead of it sitting as a perfect pill. Scaled by
  // uIdle, so it settles the moment the cursor nears or a finger grabs.
  q.x += uIdle * (sin(q.y * .045 + uTime * 1.15) * 1.7
                + sin(q.y * .11 - uTime * .7) * .6);
  q.y += uIdle * (sin(q.x * .028 - uTime * .9) * 1.35
                + sin(q.x * .07 + uTime * .55) * .5);
  // Idle breathing swells the body a breath at a time; a press squashes it
  // flat and wide like real goo under a fingertip. uFirm (multi-touch)
  // makes the body resist that squash and surface ripple, so several
  // fingers feel like they are holding something solid, not jelly.
  // Idle flow squash: wider-and-flatter trades with narrower-and-taller
  // on a slow cycle, like fluid shifting its weight inside the skin.
  float flowSquash = uIdle * sin(uTime * .85 + .7);
  float hx = uHalf.x * (1. + .07 * uWob + .01 * uBreath + .045 * uPress * (1. - .4 * uFirm)
                        + .018 * flowSquash);
  float r = uHalf.y * (1. - .06 * uWob + .02 * uBreath - .075 * uPress * (1. - .4 * uFirm)
                       - .028 * flowSquash);
  float body = sdPill(q, hx, r);
  body += sin(q.x * .05 + uTime * 1.3) * sin(q.y * .11 - uTime * .9)
        * (.55 + .3 * uGlow) * (1. - .5 * uFirm);
  // Idle peristalsis: a swell of fluid travels along the body and the two
  // ends breathe out of phase, so the silhouette is never a perfect pill.
  // It fades out as the cursor nears and the goo turns its attention there.
  float idle = uIdle;
  float swell = sin(q.x * .026 - uTime * 1.7 + sin(q.y * .045 + uTime * .35) * 1.4);
  float swell2 = sin((q.x * .7 + q.y) * .035 + uTime * 1.1);
  body -= idle * (1.55 * pow(max(swell, 0.), 3.) + .8 * pow(max(swell2, 0.), 2.));
  body += idle * .4 * sin(q.x * .09 + uTime * .9) * sin(q.y * .13 - uTime * .7);
  // Click ripple: a wave rings out through the body from the exact tap
  // point, so the splash is felt in the goo itself and not just around
  // it. Fast attack, quick decay, fading with distance from the tap.
  if (uBurstAmp > .001 && uBurstT < 1.1) {
    float bd = length(p - uBurstPos);
    body += sin(bd * .16 - uBurstT * 30.) * 2.4 * uBurstAmp
          * exp(-uBurstT * 5.5) * exp(-bd * .006) * smoothstep(0., .06, uBurstT);
  }
  float d = body;
  float line = 1e5;
  float lineR = 3.;
  for (int s = 0; s < NS; s++){
    vec4 b = fetch(SB_OFF + s);
    vec2 bd = p - b.xy;
    float br = b.z + 26.;
    if (b.z <= 0. || dot(bd, bd) > br * br) continue; // capsule >26px away: no visible blend
    vec3 a = fetch(s * NP).xyz;
    for (int j = 0; j < NP - 1; j++){
      vec3 c = fetch(s * NP + j + 1).xyz;
      float sc = sdCap(p, a.xy, c.xy, a.z, c.z);
      if (j < 2) d = smin(d, sc, (10. + 12. * max(b.w - 1., 0.)) * (1. - .45 * uFirm));
      else if (sc < line){ line = sc; lineR = (a.z + c.z) * .5; }
      a = c;
    }
  }
  // Tight blends keep each tendril reading as its own strand instead of
  // melting the whole fistful into one blob.
  float xBest = 1e5;
  float xR = 3.;
  for (int i = 0; i < NX; i++){
    if (i >= uXN) break;
    vec4 cap = fetch(X_OFF + i);
    // Skip capsules too far away to blend or shade (32 = max radius 20 +
    // blend margin), before fetching their radii: keeps the loop cheap
    // when the goo area is large.
    vec2 mid = (cap.xy + cap.zw) * .5;
    float rad = length(cap.zw - cap.xy) * .5 + 32.;
    vec2 md = p - mid;
    if (dot(md, md) > rad * rad) continue;
    vec2 rr = fetch(XR_OFF + i).xy;
    float sc = sdCap(p, cap.xy, cap.zw, rr.x, rr.y);
    if (sc < xBest){ xBest = sc; xR = (rr.x + rr.y) * .5; }
  }
  // Multi-touch tightens every blend: wide smin radii are what melt a
  // bundle of strands into one liquid blob, so crowded strands keep
  // their own solid outlines instead of flowing into each other.
  float dAll = smin(smin(d, line, 2.2 * (1. - .45 * uFirm)), xBest, 3.8 * (1. - .5 * uFirm));
  // Living surface: a faint slow ripple so edges are never a perfect
  // mathematical curve.
  dAll += sin(p.x * .33 + uTime * 1.6) * sin(p.y * .29 - uTime * 1.25) * .2
        * (1. - .65 * uFirm) * (1. - smoothstep(0., 6., abs(dAll)));
  // Local thickness of whatever surface won: the shader shades a thin
  // feeler as a thin cylinder and a thick root as a thick one, instead of
  // flattening every tendril with one fixed height.
  float thick = 9.;
  if (line < d && line < xBest) thick = clamp(lineR, 1.5, 8.);
  else if (xBest < d) thick = clamp(xR, 1.5, 8.);
  // Distance to the nearest tendril centreline, for the raised-ridge
  // shading where a strand crosses over the body itself.
  float ridgeD = line < xBest ? line + lineR : xBest + xR;
  return vec4(dAll, body, thick, ridgeD);
}
vec3 shade(float d, float T){
  if (!(T > 0.)) T = 9.;
  float h = clamp(-d / T, 0., 1.);
  h = sqrt(1. - (1. - h) * (1. - h));
  vec3 n = normalize(vec3(-dFdx(h) * uDpr * T, -dFdy(h) * uDpr * T, 1.));
  // The key light leans toward the nearest pointer, so the highlight
  // crawls across the body as you circle it — it is watching you.
  // Renormalised here: a collapsed light vector would point the key
  // light straight at the viewer and blow the body out to white.
  float ll = length(uLight);
  vec2 ld = ll > .001 ? uLight / ll : vec2(-.59, .81);
  vec3 L = normalize(vec3(ld * .58, .72));
  vec3 Rf = reflect(-L, n);
  float spec = (pow(max(Rf.z, 0.), 110.) * 1.25 + pow(max(Rf.z, 0.), 16.) * .16)
             * smoothstep(.25, 1.4, -d);
  float slope = smoothstep(.02, .25, 1. - n.z);
  float env = smoothstep(.45, .95, dot(n, normalize(vec3(ld * .4, .8)))) * slope;
  float fres = pow(1. - n.z, 3.);
  vec3 col = vec3(.013, .013, .016);
  float gloss = smoothstep(.25, min(T, 3.), -d);
  // Grazing angles pick up a faint indigo sheen that deepens as you near.
  vec3 rim = mix(vec3(.6, .62, .68), vec3(.36, .42, .66), uGlow);
  // The rim sheen breathes slowly while idle, like light on wet skin.
  float rimPulse = .3 + .34 * uGlow
                 + .09 * (1. - uGlow) * (.5 + .5 * sin(uTime * 1.32));
  return col + (vec3(.95) * spec * (.9 + .4 * uGlow)
              + vec3(.78) * env * .34
              + rim * fres * rimPulse) * gloss;
}
vec4 over(vec4 top, vec4 under){ return top + under * (1. - top.a); }
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;
  if (p.x < uBox.x || p.y < uBox.y || p.x > uBox.z || p.y > uBox.w){ outColor = vec4(0.); return; }
  vec4 m = map(p);
  float d = m.x;
  if (isnan(d)) d = m.y; // fall back to the plain body distance
  float fw = clamp(fwidth(d), 1e-4, 1.5);
  float a = clamp(.5 - d / fw, 0., 1.);
  vec3 col = shade(d, m.z);
  // Organic mottling and faint veins drifting under the surface, so the
  // black reads as living tissue rather than flat plastic.
  float inShape = smoothstep(.5, 3.5, -d);
  vec2 q = p - uC;
  // Fluid streaming under the skin while idle: uFlow is an accumulated
  // distance (advanced only while idle), so the mottling and veins drift
  // steadily across the body and pause in place — never jump — when the
  // cursor comes near.
  vec2 fp = vec2(p.x - uFlow, p.y + sin(p.x * .02 - uFlow * .02) * 3. * uIdle);
  float mot = sin(fp.x * .075 + sin(fp.y * .105 + uTime * .32) * 2.3)
            * sin(fp.y * .088 - uTime * .21 + sin(fp.x * .066) * 2.);
  float mot2 = sin(fp.x * .21 - uTime * .17 + sin(fp.y * .19) * 1.6)
             * sin(fp.y * .24 + uTime * .13 + sin(fp.x * .17) * 1.6);
  col += vec3(.010, .013, .030) * smoothstep(.15, .95, mot) * inShape
       * (1. + .9 * uIdle);
  col += vec3(.006, .008, .018) * smoothstep(.3, .95, mot2) * inShape
       * (1. + .9 * uIdle);
  // Veins pulse outward from the centre like a slow heartbeat, strongest
  // while idle — the black reads as tissue, not plastic.
  float pulse = .68 + .32 * sin(uTime * 2.1 - length(q) * .045);
  float vein = pow(1. - abs(sin(fp.x * .11 + fp.y * .045 + sin(fp.y * .07 - uTime * .26) * 2.6)), 9.);
  col += vec3(.020, .026, .055) * vein * inShape
       * (.4 + .35 * pulse + .45 * uGlow + .35 * uIdle);
  // Faint indigo glow in the thin skin at the silhouette edge, breathing.
  col += vec3(.016, .020, .048) * (1. - smoothstep(0., 5., -d)) * inShape
       * (.45 + .55 * (.5 + .5 * sin(uTime * 1.32))) * (1. - .5 * uGlow);
  // The click wavefront also catches the light as it crosses the body: a
  // faint indigo sheen racing outward from the tap point, gone in ~0.5s.
  if (uBurstAmp > .001 && uBurstT < .8) {
    float bd = length(p - uBurstPos);
    float front = exp(-pow((bd - uBurstT * 300.) / 30., 2.));
    col += vec3(.10, .11, .16) * front * exp(-uBurstT * 4.5) * uBurstAmp * inShape;
  }
  col *= .84 + .16 * smoothstep(0., 6., -d); // darker at the silhouette edge
  float r = uHalf.y, hx = uHalf.x;
  float inBody = 1. - smoothstep(-.5, .5, m.y);
  float topZone = smoothstep(4., 13., -d) * inBody;
  // Tendrils crossing the body (cursor caught in the middle) read as wet
  // raised ridges instead of vanishing into the black: a glossy core
  // along the centreline, a fainter shoulder, and a dark groove where
  // the strand meets the body, like a tube of goo lying on the surface.
  // Guarded: exp() of a huge negative, or a NaN centreline distance,
  // must not blank the body interior on some GPUs.
  float ridge = (m.w >= 0. && m.w < 24.) ? exp(-m.w * m.w / 16.) : 0.;
  float shoulder = (m.w >= 0. && m.w < 24.) ? exp(-m.w * m.w / 72.) : 0.;
  float gw = m.w - 7.5;
  float groove = (m.w >= 0. && m.w < 24.) ? exp(-gw * gw / 9.) : 0.;
  col *= 1. - .45 * groove * inBody * uGlow;
  col += (vec3(.11, .12, .16) * ridge + vec3(.030, .034, .052) * shoulder)
       * inBody * (.2 + .8 * uGlow);
  float band = smoothstep(-r * .92, -r * .62, q.y) * (1. - smoothstep(-r * .52, -r * .12, q.y))
             * (1. - smoothstep(hx + r * .05, hx + r * .55, abs(q.x)));
  col += vec3(.85, .86, .9) * band * topZone * (.16 + .09 * uGlow);
  float sweep = exp(-pow((q.x + q.y * .7
    - (sin(uTime * .38) + .35 * sin(uTime * .131 + 1.7)) * hx * 1.15) / 24., 2.));
  col += vec3(.7, .72, .8) * sweep * topZone
       * (.07 + .05 * uGlow + .04 * (1. - uGlow) * (.5 + .5 * sin(uTime * .9)));
  // Last line of defence: a NaN from any term above renders as the
  // plain black body, never a white hole.
  col = vec3(isnan(col.r) ? .013 : col.r,
             isnan(col.g) ? .013 : col.g,
             isnan(col.b) ? .016 : col.b);
  float dsh = sdPill(p - vec2(9., 13. + 5. * uPress) - uC, hx, r);
  float sh = (1. - smoothstep(-8., 34., min(dsh, d + 16.))) * (.26 + .1 * uPress);
  outColor = over(vec4(col * a, a), vec4(vec3(0.), sh));
}`;

const U = {};
let dataTex = null;
const dataBuf = new Float32Array(DATA_W * 4);
function initGL() {
  if (!gl) return;
  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "pos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  ["uRes", "uC", "uHalf", "uLight", "uDpr", "uTime", "uWob", "uBreath", "uPress", "uGlow", "uFirm", "uTension", "uIdle", "uFlow", "uAxis", "uXN", "uBox", "uData", "uBurstPos", "uBurstT", "uBurstAmp"]
    .forEach((n) => (U[n] = gl.getUniformLocation(prog, n)));
  dataTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, dataTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, DATA_W, 1, 0, gl.RGBA, gl.FLOAT, null);
  gl.uniform1i(U.uData, 0);
}
try { initGL(); } catch (err) {
  // Shader/link failure must not kill the page: CSS pill fallback, and
  // the DOM lean/hint/cursor below still run.
  gl = null;
  root.classList.add("no-gl");
}

let H = 0;
const MAX_DPR = Math.min(devicePixelRatio || 1, 1.15);
let DPR = MAX_DPR;
const pill = { x: 0, y: 0, homeX: 0, homeY: 0, half: 0, r: 0 };
const lean = { x: 0, y: 0 }; // magnetic offset of the whole button toward the cursor
const leanVel = { x: 0, y: 0 }; // spring velocity: gives the lean a living overshoot
let tilt = 0;                   // slight rotation into the lean, degrees
let press = 0, pressTarget = 0, pressVel = 0; // fingertip squash, spring-eased
// Press is tracked per pointer: lifting one finger must not un-squash
// the body while another finger is still pressing it.
const pressedIds = new Set();
let keyPress = false;
function syncPress() { pressTarget = (pressedIds.size || keyPress) ? 1 : 0; }
let tensionAmt = 0;                    // opposite-pull stretch, eased
const tensionAxis = { x: 1, y: 0 };    // axis between opposing fingers
let glow = 0;                   // 0 far .. 1 grabbed: sheen + shadow intensity
let eyeOpen = 0;                // 0 shut .. 1 open: idle eyes, eased per frame
let eyeState = "wait";          // wait -> show (a few seconds) -> wait ...
let eyeTimer = 1.15;            // first appearance comes soon after load
let eyeHold = 0;                // time since the eyes started opening
let grinOpen = 0;               // 0 shut .. 1 wide: idle grin, eased per frame
const light = { x: -0.42, y: 0.58 }; // key-light direction, leans toward the pointer
let hintState = "idle", hintHoldUntil = 0;
function setHint(state, text) {
  if (state === hintState) return;
  hintState = state;
  document.body.dataset.state = state;
  hintText.textContent = text;
}
function applySize() {
  H = innerHeight;
  canvas.width = Math.round(innerWidth * DPR);
  canvas.height = Math.round(H * DPR);
  if (gl) gl.viewport(0, 0, canvas.width, canvas.height);
}
// Resting centre is measured only on resize. In the frame loop the pill
// position is pure arithmetic (home + lean): reading getBoundingClientRect
// after writing the translate forced a layout reflow every frame, which is
// what made the goo and cursor stutter together on approach.
function measureHome() {
  const prevT = btn.style.transform;
  btn.style.transform = "none";
  const b = btn.getBoundingClientRect();
  pill.homeX = b.left + b.width / 2;
  pill.homeY = b.top + b.height / 2;
  pill.r = b.height / 2;
  pill.half = b.width / 2 - pill.r;
  btn.style.transform = prevT;
  syncPill();
}
function syncPill() { pill.x = pill.homeX + lean.x; pill.y = pill.homeY + lean.y; }
function resize() { applySize(); measureHome(); }
addEventListener("resize", resize);
resize();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(measureHome);
function pillDist(x, y) {
  const qx = Math.max(Math.abs(x - pill.x) - pill.half, 0);
  return Math.hypot(qx, y - pill.y) - pill.r;
}
function pillEdge(x, y, inset = 3) {
  const cx = pill.x + clamp(x - pill.x, -pill.half, pill.half);
  let dx = x - cx, dy = y - pill.y;
  const d = Math.hypot(dx, dy) || 1;
  dx /= d; dy /= d;
  return { x: cx + dx * (pill.r - inset), y: pill.y + dy * (pill.r - inset), nx: dx, ny: dy };
}
// How deep inside the body a point is: 0 at/outside the surface, 1 well
// inside. Drives the anchor wrap below.
const insideAmtFor = (x, y) => smooth(6, -22, pillDist(x, y));
// Where a strand roots on the body. Outside, anchors fan across the edge
// facing the cursor. Deep inside, that facing edge stops meaning
// anything — at the exact centre pillEdge's normal collapses to (0,0)
// and every anchor lands on the same point, so the grab vanished into
// the black. Instead the anchors migrate around the whole perimeter
// (spread either side of the direction the cursor came from, which is
// frozen while inside), so the tendrils wrap the body and cross it to
// reach the cursor, visible as raised ridges. Blended by depth, so
// entering and leaving slide the roots around the surface.
function strandAnchor(p, off, inset = 4) {
  const e = pillEdge(p.x, p.y, inset);
  const raw = pillEdge(e.x - e.ny * off, e.y + e.nx * off, inset);
  const inside = insideAmtFor(p.x, p.y);
  if (inside <= 0.001) return raw;
  const ang = (p.dirA !== undefined ? p.dirA : -Math.PI / 2)
            + clamp(off / 108, -1, 1) * 2.72;
  const wrap = pillEdge(pill.x + Math.cos(ang) * 400,
                        pill.y + Math.sin(ang) * 400, inset);
  return { x: lerp(raw.x, wrap.x, inside), y: lerp(raw.y, wrap.y, inside),
           nx: wrap.nx, ny: wrap.ny };
}

// ---- multi-touch pointers ----
const pointers = new Map(); // id -> {id,x,y,px,py,type,down,grabbed,reach}
const drops = [];           // fluid droplets + trail blobs
const splats = [];          // flat goo splatters left by a click burst
let burstT = 10, burstSpikes = []; // click splash crown, timed from the click
let burstX = 0, burstY = 0;         // tap point the ripple rings out from
let burstAmp = 0, burstOffX = 0;    // splash strength, and how far right the tap landed
let burstCombo = 0, lastBurstAt = -10; // rapid clicks splash harder, up to a cap
let wob = 0, wobKick = 0, wobT = 10;

const strands = Array.from({ length: NS }, (_, i) => ({
  i, active: false, pinned: false, pid: null, rest: 0, base: 5, tip: 1.6, L0: 100, tension: 0,
  slack: 1.16, wriggle: 0.06, sag: 0.22, phase: 0, grow: 1, growE: 1, delay: 0, off: 0,
  curl: 0, waveAmp: 0.1, waveSpeed: 5, breakAt: 3, gripA: 0, gripR: 10, seed: 0,
  anchor: { x: 0, y: 0, nx: 0, ny: 1 }, grip: GRIP[0],
  pts: Array.from({ length: NP }, () => ({ x: 0, y: 0, px: 0, py: 0 })),
}));

// Crowd sharing: one finger gets the full show (10 strands rooted across
// the whole facing edge, branchlets, webbing). Extra fingers must share
// the same goo budget instead of each spawning a full set — otherwise
// 20-30 thin, widely-rooted strands cross into a tangled spiky crown.
// As grabCrowd rises the roots gather into a narrower bundle under each
// fingertip, strands get thicker and calmer, and the branchlets/webbing
// withdraw, so multi-touch reads as a few thick goo columns.
// crowdFirm (0 for one finger, 1 for two or more) is the other half:
// crowded strands also go taut and muscular — little slack, sag, wave,
// grip-crawling or radius pumping, stiffer bending, less inertia, and
// tighter shader blends — so multi-touch holds firm instead of flowing
// like liquid. Every firm term is scaled by crowdFirm, so single-touch
// and idle keep their exact previous feel.
let grabCrowd = 1, grabbedNow = 0;
let crowdFan = 1, crowdGrip = 1, crowdDamp = 1, crowdThick = 1, crowdBranch = 1;
let crowdFirm = 0;

function grab(p) {
  const others = [...pointers.values()].filter((q) => q.grabbed && q.id !== p.id);
  const joining = others.length + 1;
  // The pool is shared, not 10-per-finger-or-nothing: one to three
  // fingers get the full 10 strands each, a 4th gets 7, a 5th 6, and so
  // on — every finger grabs instead of a 4th+ finger getting nothing and
  // feeling stuck. Retracting strands are reused at once (waiting for
  // them to fully retract left a joining finger with no grab), and if
  // the pool is still short, the thinnest excess strands are handed over
  // from fingers holding more than their share.
  const per = Math.max(3, Math.min(PER, Math.floor(NS / joining)));
  let pool = strands.filter((s) => !s.active)
    .concat(strands.filter((s) => s.active && !s.pinned));
  if (pool.length < per) {
    const excess = [];
    others.forEach((q) => {
      const mine = strands.filter((s) => s.pid === q.id && s.pinned)
        .sort((a, b) => Math.abs(b.slot - (PER - 1) / 2) - Math.abs(a.slot - (PER - 1) / 2));
      excess.push(...mine.slice(0, Math.max(0, mine.length - per)));
    });
    excess.sort((a, b) => a.base - b.base); // thinnest first: least missed
    pool = pool.concat(excess);
  }
  if (pool.length < 3) return; // no goo free at all; retried next frame
  const take = pool.slice(0, per);
  // Root this grab at the fan width for the crowd it is joining, so a
  // second finger does not start wide and visibly slide inward.
  const fan0 = 1 / Math.pow(joining, 1.35);
  const spacing = take.length > 1 ? 24 * (PER - 1) / (take.length - 1) : 0;
  take.forEach((s, i) => {
    // Grip points and root fan spread across the full range however many
    // strands this finger got, so a smaller share still wraps the tip.
    const gi = take.length > 1 ? Math.round(i * (PER - 1) / (take.length - 1)) : 4;
    const off = (i - (take.length - 1) / 2) * spacing + (Math.random() - 0.5) * 9;
    s.off = off;
    s.anchor = strandAnchor(p, off * fan0, 4);
    // Grow out from the body instead of appearing at full length: centre
    // strands first, outer ones a beat later, each extending over ~0.34s.
    s.grow = 0; s.growE = 0;
    s.delay = Math.abs(i - (take.length - 1) / 2) * 0.028 + Math.random() * 0.03;
    s.active = s.pinned = true;
    s.pid = p.id;
    s.slot = gi;
    s.grip = GRIP[gi];
    // Mixed gauges like a real symbiote: a few thick main tendrils, medium
    // ones between them, and thin feelers filling the gaps.
    if (i % 3 === 1)      { s.base = 7.4 + Math.random() * 2.1; s.tip = 0.85 + Math.random() * 0.4; }
    else if (i % 3 === 0) { s.base = 4.9 + Math.random() * 1.7; s.tip = 0.65 + Math.random() * 0.35; }
    else                  { s.base = 2.9 + Math.random() * 1.4; s.tip = 0.45 + Math.random() * 0.3; }
    // Each strand gets its own slack, sag and wriggle so they never move
    // in lockstep — some hang loose and curl, some pull taut.
    s.slack = 1.02 + Math.pow(Math.random(), 1.6) * 0.3; // some taut, a few hang loose
    s.sag = 0.05 + Math.random() * 0.3;
    s.wriggle = 0.03 + Math.random() * 0.07;
    s.phase = Math.random() * Math.PI * 2;
    // Each tendril has its own temperament: a natural curl direction, a
    // muscle-wave travelling root-to-tip, and a breaking point where it
    // alone lets go instead of the whole fist releasing at once.
    s.curl = (Math.random() - 0.5) * 0.16;
    s.waveAmp = 0.05 + Math.random() * 0.11;
    s.waveSpeed = 3.6 + Math.random() * 3.4;
    s.breakAt = 2.55 + Math.random() * 1.15;
    s.seed = Math.random() * 100;
    s.gripA = Math.atan2(s.grip[1], s.grip[0]);
    s.gripR = Math.hypot(s.grip[0], s.grip[1]);
    const gx = p.x + s.grip[0], gy = p.y + s.grip[1];
    const len = Math.hypot(gx - s.anchor.x, gy - s.anchor.y) || 1;
    const ux = (gx - s.anchor.x) / len, uy = (gy - s.anchor.y) / len;
    s.pts.forEach((pt, j) => { // start as a short stub on the body
      pt.x = pt.px = s.anchor.x + ux * j * 0.7;
      pt.y = pt.py = s.anchor.y + uy * j * 0.7;
    });
    s.rest = 0.7;
    s.L0 = Math.max(70, len);
  });
  p.grabbed = true;
  p.grabT = 0;
}

function release(p, kick, allowRegrab = false) {
  strands.forEach((s) => {
    if (s.pid !== p.id) return;
    if (allowRegrab && s.pinned && s.active) {
      // A click flicks the strands outward before they whip back into
      // the body — the splash throws the grip off, it does not just fade.
      // (allowRegrab is only passed by the click handler.)
      const tip = s.pts[NP - 1];
      const dx = tip.x - s.anchor.x, dy = tip.y - s.anchor.y;
      const dl = Math.hypot(dx, dy) || 1;
      const flick = 3.4 * clamp(s.grow, 0, 1);
      s.pts.forEach((pt, j) => {
        const k = j / (NP - 1);
        pt.px -= (dx / dl) * flick * k * k;
        pt.py -= (dy / dl) * flick * k * k + 0.7 * k * k;
      });
    }
    if (s.pinned && s.active && s.grow > 0.5) {
      // Fewer specks when a crowd lets go at once (was 2 per strand x 30).
      (grabCrowd > 1.4 ? (s.slot % 2 ? [] : [0.65]) : [0.5, 0.8]).forEach((k) => {
        const pt = s.pts[Math.floor(k * (NP - 1))];
        drops.push({
          x: pt.x, y: pt.y,
          vx: (pt.x - pt.px) * 0.8 + (Math.random() - 0.5) * 2,
          vy: (pt.y - pt.py) * 0.8 - 1.5 - Math.random() * 2,
          r: 2 + Math.random() * 2.2, life: 1, grav: 0.35,
        });
      });
    }
    s.pinned = false;
    s.pid = null;
  });
  while (drops.length > 70) drops.shift();
  p.grabbed = false;
  // Normally it must leave and come back before grabbing again; a click
  // splash passes allowRegrab so it can take hold again after its short
  // cooldown even if the cursor never moved away.
  p.needExit = !allowRegrab;
  wobKick = Math.max(wobKick, kick);
  wobT = 0;
}

function showCursor(e, down) {
  cursorEl.style.transform =
    `translate3d(${(e.clientX - 3).toFixed(1)}px, ${(e.clientY - 1.5).toFixed(1)}px, 0) scale(${down ? 0.88 : 1})`;
  cursorEl.classList.add("on");
  root.classList.add("custom-cursor"); // hide native only now ours is visible
}
function hideCursor() {
  cursorEl.classList.remove("on");
  root.classList.remove("custom-cursor");
}
function upsertPointer(e, down) {
  let p = pointers.get(e.pointerId);
  if (!p) {
    p = { id: e.pointerId, x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY,
          type: e.pointerType, down: false, grabbed: false, reach: 0, grabT: 0, cooldown: 0, needExit: false,
          dirA: -Math.PI / 2, dirSet: false, act: 0 };
    pointers.set(e.pointerId, p);
  }
  p.px = p.x; p.py = p.y;
  p.x = e.clientX; p.y = e.clientY;
  p.type = e.pointerType;
  if (down !== undefined) p.down = down;
  if (p.type === "mouse") showCursor(e, p.down);
  // fluid trail while moving fast near the button
  const sp = Math.hypot(p.x - p.px, p.y - p.py);
  p.act = Math.min(1.2, (p.act || 0) + sp / 55); // recent movement, for lean weighting
  if (sp > 14 && pillDist(p.x, p.y) < 260 && drops.length < 28) {
    drops.push({ x: p.x, y: p.y, vx: (p.px - p.x) * 0.04, vy: (p.py - p.y) * 0.04,
                 r: 2.4 + Math.random() * 2, life: 0.7, grav: 0.05 });
  }
  return p;
}
addEventListener("pointermove", (e) => {
  const existing = pointers.get(e.pointerId);
  // A touch/pen move with no buttons after being down means the lift was
  // missed (system gesture, iframe edge): end it instead of leaving
  // strands stuck to a phantom finger.
  if (existing && e.pointerType !== "mouse" && e.buttons === 0 && existing.down) {
    endPointer(existing);
    return;
  }
  upsertPointer(e, e.pointerType !== "mouse" && e.buttons > 0 ? true : undefined);
});
addEventListener("pointerdown", (e) => upsertPointer(e, true));
function endPointer(p) {
  if (!p) return;
  if (p.grabbed) release(p, 0.9);
  pressedIds.delete(p.id);
  syncPress();
  pointers.delete(p.id);
  if (p.type === "mouse") hideCursor();
}
addEventListener("pointerup", (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  if (p.type === "mouse") { p.down = false; showCursor(e, false); } // mouse stays tracked
  else endPointer(p);
});
addEventListener("pointercancel", (e) => endPointer(pointers.get(e.pointerId)));
addEventListener("lostpointercapture", (e) => {
  if (e.pointerType !== "mouse") endPointer(pointers.get(e.pointerId));
});
// Long-press callouts and pinch gestures must not steal a multi-touch
// drag mid-grab and leave the goo stuck.
addEventListener("contextmenu", (e) => e.preventDefault());
addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
// Leaving the window fast used to leave strands stuck grabbed: catch every
// exit path, not just pointerleave.
document.documentElement.addEventListener("pointerleave", (e) => {
  if (e.pointerType === "mouse") endPointer(pointers.get(e.pointerId));
});
addEventListener("mouseout", (e) => {
  if (!e.relatedTarget) pointers.forEach((p) => { if (p.type === "mouse") endPointer(p); });
});
function releaseAll(kick) {
  pressedIds.clear();
  keyPress = false;
  syncPress();
  pointers.forEach((p) => { if (p.grabbed) release(p, kick); });
  pointers.clear();
  hideCursor();
}
addEventListener("blur", () => releaseAll(0.6));
document.addEventListener("visibilitychange", () => { if (document.hidden) releaseAll(0.6); });
btn.addEventListener("pointerdown", (e) => { pressedIds.add(e.pointerId); syncPress(); });
addEventListener("pointerup", (e) => { pressedIds.delete(e.pointerId); syncPress(); });
addEventListener("pointercancel", (e) => { pressedIds.delete(e.pointerId); syncPress(); });
btn.addEventListener("focus", () => setHint("focus", "Press Enter — watch it react"));
btn.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) { keyPress = true; syncPress(); } });
btn.addEventListener("keyup", (e) => { if (e.key === "Enter" || e.key === " ") { keyPress = false; syncPress(); } });
btn.addEventListener("blur", () => { keyPress = false; syncPress(); if (hintState === "focus") setHint("idle", HINT_IDLE); });
btn.addEventListener("click", (e) => {
  // Press-drag-release far away is not a tap (implicit pointer capture
  // still delivers the click here), so no splash for it.
  if (e.detail > 0 && pillDist(e.clientX || pill.x, e.clientY || pill.y) > 70) return;
  pointers.forEach((p) => {
    // Splash lets go of the tapping pointer only — never another finger
    // still holding on. Keyboard activation (detail 0) releases the
    // hovering mouse. After the cooldown it grabs again if still near.
    if (p.grabbed && (p.id === e.pointerId || (e.detail === 0 && p.type === "mouse"))) {
      release(p, 1, true);
      p.cooldown = performance.now() / 1000 + 0.75;
    }
  });
  // Click burst: the symbiote splashes, in sequence rather than all in
  // one frame — a ripple rings through the body from the tap point, a
  // crown of spikes erupts (longest on the side you tapped), a smaller
  // second crown follows between them, droplets fly in two waves,
  // splatters land around it, and pill-shaped shockwaves roll out.
  // Clicking again quickly splashes harder, up to a cap.
  const cx = e.clientX || pill.x, cy = e.clientY || pill.y;
  const nowS = performance.now() / 1000;
  burstCombo = nowS - lastBurstAt < 1.25 ? Math.min(1.65, burstCombo + 0.22) : 1;
  lastBurstAt = nowS;
  burstAmp = REDUCED ? 0 : burstCombo;
  burstX = cx; burstY = cy;
  burstOffX = clamp((cx - pill.x) / (pill.half + pill.r), -1, 1);
  const offY = clamp((cy - pill.y) / pill.r, -1, 1);
  const tapAng = Math.atan2(cy - pill.y, cx - pill.x);
  burstT = 0;
  burstSpikes = REDUCED ? [] : Array.from({ length: 26 }, (_, i) => {
    const second = i >= 16; // delayed, shorter crown between the main spikes
    const ang = ((second ? i - 16 : i) / (second ? 10 : 16)) * Math.PI * 2
              + (second ? 0.31 : 0) + (Math.random() - 0.5) * 0.3;
    // Directional: the eruption is strongest toward the tap, weakest
    // opposite it, so where you click visibly shapes the splash.
    const bias = 0.72 + 0.55 * Math.max(Math.cos(ang - tapAng), 0);
    return {
      ang,
      len: (second ? 26 + Math.random() * 38 : 46 + Math.random() * 78)
         * bias * (0.85 + 0.3 * burstAmp),
      r: (second ? 2.2 + Math.random() * 2 : 3.6 + Math.random() * 3.6)
       * (0.8 + 0.35 * bias),
      curl: (Math.random() - 0.5) * 1.7,
      phase: Math.random() * 6.28,
      delay: second ? 0.11 + Math.random() * 0.07 : Math.random() * 0.045,
      dur: second ? 0.42 + Math.random() * 0.14 : 0.52 + Math.random() * 0.18,
    };
  });
  const nDrops = REDUCED ? 14 : Math.round(54 * burstAmp);
  for (let i = 0; i < nDrops; i++) {
    const a = Math.random() * Math.PI * 2;
    const edge = pillEdge(pill.x + Math.cos(a) * 400, pill.y + Math.sin(a) * 400, -2);
    const secondWave = i % 3 === 2; // a later, slower spray behind the first
    const speed = (2 + Math.random() * 5.4) * (secondWave ? 0.55 : 1)
                * (0.8 + 0.35 * burstAmp);
    drops.push({
      x: edge.x, y: edge.y,
      vx: Math.cos(a) * speed + burstOffX * 1.3,
      vy: Math.sin(a) * speed - 1.5 + offY * 0.9,
      r: 1.1 + Math.random() * 3 + (i % 9 === 0 ? 2 : 0),
      life: 0.9 + Math.random() * 0.6, grav: 0.3,
      delay: secondWave ? 0.09 + Math.random() * 0.08 : 0,
    });
  }
  while (drops.length > 110) drops.shift();
  for (let i = 0; i < (REDUCED ? 0 : 14); i++) {
    const a = Math.random() * Math.PI * 2;
    const dist = (95 + Math.random() * 145) * (0.85 + 0.25 * burstAmp);
    splats.push({
      x: pill.x + Math.cos(a) * dist * 1.28,
      y: pill.y + Math.sin(a) * dist * 0.74,
      r: 2.5 + Math.random() * 6.5,
      ang: a, // stretched along the direction it flew, not flat
      // Further splatters land later, like the droplets that made them.
      t: -(0.05 + dist / 1100 + Math.random() * 0.08), life: 1.4 + Math.random() * 0.7,
    });
  }
  while (splats.length > 30) splats.shift();
  if (!REDUCED && ring1.animate) {
    [ring1, ring2, ring3].forEach((ring, i) => {
      ring.style.left = pill.x + "px";
      ring.style.top = pill.y + "px";
      const grow = 0.85 + 0.3 * burstAmp;
      ring.animate([
        { opacity: 0.8 - i * 0.22, transform: "translate(-50%, -50%) scale(0.94, 0.9)" },
        { opacity: 0, transform: `translate(-50%, -50%) scale(${(1.5 + i * 0.36) * grow}, ${(2.05 + i * 0.8) * grow})` },
      ], { duration: 620 + i * 170, delay: i * 85, easing: "cubic-bezier(.16,1,.3,1)" });
    });
  }
  wobKick = Math.max(wobKick, REDUCED ? 1.1 : 1.5 * burstAmp);
  wobT = 0;
  leanVel.x += clamp((pill.x - cx) * 0.55, -85, 85) * (REDUCED ? 1 : burstAmp); // recoil away from the click
  leanVel.y += (clamp((pill.y - cy) * 0.55, -70, 70) - 28) * (REDUCED ? 1 : burstAmp);
  hintHoldUntil = performance.now() / 1000 + 0.85;
  setHint("letgo", "Splash! It let go for a moment");
});

function stepRopes(t) {
  strands.forEach((s) => {
    if (!s.active) return;
    const p = s.pid !== null ? pointers.get(s.pid) : null;
    const end = s.pts[NP - 1];
    // Tip travels from the anchor out to the grip point as the strand grows,
    // then keeps crawling slowly around it — fingers adjusting their hold,
    // never frozen in place. In a crowd the crawl mostly stops: tips stay
    // planted on their fingertip instead of wandering like liquid.
    const crawl = 1 - 0.78 * crowdFirm;
    const ga = s.gripA + (Math.sin(t * 0.85 + s.phase) * 0.38 + Math.sin(t * 2.2 + s.phase * 2.1) * 0.09) * crawl;
    const gr = s.gripR * crowdGrip * (1 + 0.13 * crawl * Math.sin(t * 1.6 + s.phase));
    const gx = p ? lerp(s.anchor.x, p.x + Math.cos(ga) * gr, s.growE) : end.x;
    const gy = p ? lerp(s.anchor.y, p.y + Math.sin(ga) * gr, s.growE) : end.y;
    const D = Math.hypot(gx - s.anchor.x, gy - s.anchor.y);
    if (s.pinned && p) {
      // Crowded strands pull taut: slack (the extra rope length that lets
      // a strand sag and swing) is mostly taken up, and the rest length
      // tracks the fingertip faster so there is no stretchy lag.
      const effSlack = lerp(s.slack, 1.01, crowdFirm * 0.85);
      s.rest = lerp(s.rest, (D / (NP - 1)) * effSlack, 0.2 + 0.35 * crowdFirm);
    } else s.rest *= 0.82; // whip back into the body
    // Axis anchor->tip and its perpendicular: the muscle wave and the
    // natural curl push sideways from this axis, strongest mid-strand.
    let axx = gx - s.anchor.x, axy = gy - s.anchor.y;
    const axLen = Math.hypot(axx, axy) || 1;
    axx /= axLen; axy /= axLen;
    const live = REDUCED ? 0.3 : 1;
    // Less inertia in a crowd: points settle onto their curve instead of
    // swinging past it and sloshing back like a fluid.
    const inertia = 0.955 - 0.135 * crowdFirm;
    for (let j = 1; j < NP; j++) {
      const pt = s.pts[j];
      const k = j / (NP - 1);
      const vx = (pt.x - pt.px) * inertia, vy = (pt.y - pt.py) * inertia;
      pt.px = pt.x; pt.py = pt.y;
      // Peristalsis: a wave travelling from root to tip, so the strand
      // undulates like muscle instead of vibrating as one string.
      // Crowded strands move calmer: full wave/curl/sag on 20-30 strands
      // is what hooks them into tangled loops.
      const wave = Math.sin(t * s.waveSpeed - j * 0.85 + s.phase)
                 * s.waveAmp * Math.sin(Math.PI * Math.min(k * 1.12, 1)) * live * crowdDamp;
      const curlF = s.curl * k * k * live * crowdDamp;
      const wr = Math.sin(t * 3.4 + j * 0.7 + s.phase) * s.wriggle * live * crowdDamp;
      pt.x += vx - axy * (wave + curlF) + wr;
      pt.y += vy + axx * (wave + curlF)
            + s.sag * (0.35 + 0.65 * k) * (0.18 + 0.82 * crowdDamp) + wr;
    }
    // More constraint passes in a crowd, so strands hold their length
    // instead of stretching and recovering like elastic liquid.
    for (let it = 0; it < 7 + Math.round(4 * crowdFirm); it++) {
      s.pts[0].x = s.anchor.x;
      s.pts[0].y = s.anchor.y;
      if (s.pinned && p) { end.x = gx; end.y = gy; }
      if (it === 3 || (crowdFirm > 0.35 && it === 6)) {
        // Bending stiffness, firmer near the root: curves stay smooth and
        // muscular instead of kinking like a loose rope. Crowded strands
        // get a second, stronger pass so they hold a firm arc.
        for (let j = 1; j < NP - 1; j++) {
          const pt = s.pts[j], a = s.pts[j - 1], b = s.pts[j + 1];
          const stiff = (0.2 * (1 - j / (NP - 1)) + 0.045) * (1 + 0.9 * crowdFirm);
          pt.x += ((a.x + b.x) / 2 - pt.x) * stiff;
          pt.y += ((a.y + b.y) / 2 - pt.y) * stiff;
        }
      }
      for (let j = 0; j < NP - 1; j++) {
        const a = s.pts[j], b = s.pts[j + 1];
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1e-4;
        const diff = (d - s.rest) / d;
        const wa = j === 0 ? 0 : 0.5, wb = j === 0 ? 1 : 0.5;
        a.x += dx * diff * wa; a.y += dy * diff * wa;
        b.x -= dx * diff * wb; b.y -= dy * diff * wb;
      }
    }
    if (!s.pinned && s.rest < 0.25) s.active = false;
  });
}

// extra fluid capsules
const X = new Float32Array(NX * 4), XR = new Float32Array(NX * 2);
let xn = 0;
function cap(ax, ay, bx, by, ra, rb) {
  if (xn >= NX || ra < 0.25) return;
  X.set([ax, ay, bx, by], xn * 4);
  XR.set([ra, rb], xn * 2);
  xn++;
}
function limb(bx, by, ang, len, r0, r1, t, phase, segs, curl = 0.3) {
  let px = bx, py = by, r = r0, a = ang;
  for (let k = 0; k < segs; k++) {
    const u = (k + 1) / segs;
    // The tip hooks over as it extends (curl grows with u^2) while a wave
    // travels along it — a searching finger, not a straight spike. In a
    // crowd both mostly stop, so reaching limbs stay firm and direct.
    a = ang + curl * (1 - 0.45 * crowdFirm) * u * u
      + Math.sin(t * 2.9 + phase + u * 5.2) * 0.2 * (1 - 0.65 * crowdFirm) * u;
    const nx = px + Math.cos(a) * len / segs, ny = py + Math.sin(a) * len / segs;
    // Organic taper to a point, with a bulge of fluid travelling outward
    // (barely at all in a crowd — no pumping liquid through the limb).
    const pump = 1 + 0.24 * (1 - 0.7 * crowdFirm) * Math.sin(t * 6.5 - u * 8.5 + phase) * Math.sin(Math.PI * u);
    const nr = Math.max(0.3, (r1 + (r0 - r1) * Math.pow(1 - u, 0.72)) * pump);
    cap(px, py, nx, ny, r, nr);
    px = nx; py = ny; r = nr;
  }
  return { x: px, y: py, ang: a };
}
function reachOut(p, t, amount, share = 1) {
  const e = pillEdge(p.x, p.y, 6);
  const base = Math.atan2(e.ny, e.nx);
  const toM = Math.atan2(p.y - e.y, p.x - e.x);
  const ang = base + Math.atan2(Math.sin(toM - base), Math.cos(toM - base)) * 0.78;
  const dist = Math.hypot(p.x - e.x, p.y - e.y);
  // share < 1 when several fingers approach at once: each fan gets fewer,
  // shorter, thicker tendrils so the total stays like one finger's fan
  // instead of stacking into a crown before anyone even grabs.
  const len = Math.min(dist - 10, 152 * (0.55 + 0.45 * share)) * amount
            * (0.92 + 0.08 * Math.sin(t * 3 + p.id));
  if (len < 4) return;
  const tx = -e.ny, ty = e.nx;
  // A fan of reaching tendrils sprouting along the facing edge: one
  // thick lead in the middle, shorter and thinner ones splaying out to the
  // sides, each curling on its own phase.
  const FAN = Math.max(5, Math.round(13 * share));
  for (let i = 0; i < FAN; i++) {
    const u = (i - (FAN - 1) / 2) / ((FAN - 1) / 2); // -1 .. 1 across the fan
    const a = pillEdge(e.x + tx * u * 58 * (0.45 + 0.55 * share),
                       e.y + ty * u * 58 * (0.45 + 0.55 * share), 6);
    const angI = ang + u * 0.5 * (0.5 + 0.5 * share) + Math.sin(t * 2.2 + i * 1.7) * 0.05;
    // Deliberately uneven: a couple of long leaders, short stubs between
    // them, nothing the same length as its neighbour.
    const uneven = 0.42 + 0.58 * Math.abs(Math.sin(i * 12.9898) * 0.5 + Math.sin(i * 4.7 + 1.3) * 0.5);
    const lenI = len * (1 - Math.abs(u) * 0.34) * uneven;
    const r0 = ((1 - Math.abs(u)) * 8.2 + 2.4) * amount * (1.3 - 0.3 * share) + 1;
    const curlI = Math.sin(i * 2.63 + 0.7) * 0.95 * (0.4 + 0.6 * share); // tips hook left or right
    limb(a.x, a.y, angI, lenI, r0, 0.42, t, i * 1.37 + p.id, 5, curlI);
  }
}
// ---- idle life ----
// At rest the symbiote is never still: small feelers form and retract all
// around the edge, bulges of fluid crawl under the skin, now and then one
// long tendril reaches out to probe the air, and a drip gathers on the
// belly, stretches, and falls. Everything scales with idleAmt, so it all
// withdraws smoothly as the cursor nears and the goo turns to face it.
let idleAmt = 1, breath = 0, flowPhase = 0, nextTwitch = 6 + Math.random() * 4;
// Emerge, hold, retract, then rest — one feeler's duty cycle.
const pulseEnv = (x) => x > 0.62 ? 0
  : smooth(0, 0.32, x / 0.62) * (1 - smooth(0.66, 1, x / 0.62));
const idleFeelers = Array.from({ length: 14 }, (_, i) => ({
  ang: (i / 14) * Math.PI * 2 + (Math.random() - 0.5) * 0.36,
  period: 3.2 + Math.random() * 3.8,
  phase: Math.random() * 10,
  len: 13 + Math.random() * 21 + (i % 5 === 0 ? 15 : 0),
  r: 0.9 + Math.random() * 1.5,
  curl: (Math.random() - 0.5) * 2.2,
}));
const idleBulges = Array.from({ length: 5 }, (_, i) => ({
  phase: (i / 5) * Math.PI * 2 + Math.random(),
  speed: (0.05 + Math.random() * 0.07) * (i % 2 ? -1 : 1),
  r: 5.5 + Math.random() * 3,
}));
// Lobes of fluid circulating around the edge while idle, all travelling
// the same way at slightly different speeds so they bunch, merge and
// pass each other like a slow current under the skin.
const idleFlow = Array.from({ length: 7 }, (_, i) => ({
  phase: (i / 7) * Math.PI * 2 + Math.random() * 0.5,
  speed: 0.010 + Math.random() * 0.005, // radians per px of flowPhase
  halfLen: 11 + Math.random() * 7,
  r: 4.6 + Math.random() * 2.2,
}));
function idleLife(t, amt) {
  if (amt < 0.02) return;
  // Bulges crawling under the skin, travelling slowly around the body.
  idleBulges.forEach((b) => {
    const env = Math.pow(0.5 + 0.5 * Math.sin(t * 0.45 + b.phase * 3), 2);
    if (env < 0.05) return;
    const ang = b.phase + t * b.speed;
    const e = pillEdge(pill.x + Math.cos(ang) * 400, pill.y + Math.sin(ang) * 400, 8);
    const r = b.r * env * Math.min(1, amt * 1.5);
    cap(e.x + e.ny * 11, e.y - e.nx * 11, e.x - e.ny * 11, e.y + e.nx * 11, r, r);
  });
  // Circulating flow lobes: elongated bulges crawling around the whole
  // perimeter, swelling and thinning as they travel. Driven by flowPhase,
  // so they pause in place when the cursor nears and resume from there.
  idleFlow.forEach((f) => {
    const ang = f.phase + flowPhase * f.speed;
    const env = 0.62 + 0.38 * Math.sin(flowPhase * 0.045 + f.phase * 2.7);
    const e = pillEdge(pill.x + Math.cos(ang) * 400, pill.y + Math.sin(ang) * 400, 3);
    const tx = -e.ny, ty = e.nx; // direction of travel around the body
    const halfLen = f.halfLen * (0.65 + 0.35 * env) * Math.min(1, amt * 1.4);
    const r = f.r * env * Math.min(1, amt * 1.6);
    if (r < 0.8) return;
    // Tapered tail, thicker head: a lobe pushing its way through the goo.
    cap(e.x - tx * halfLen, e.y - ty * halfLen,
        e.x + tx * halfLen, e.y + ty * halfLen, r * 0.62, r);
  });
  // Feelers forming and retracting around the whole edge; only a handful
  // are out at any moment, each on its own cycle, anchors slowly migrating.
  idleFeelers.forEach((f, i) => {
    const env = pulseEnv(((t + f.phase) % f.period) / f.period);
    if (env < 0.03) return;
    const ang = f.ang + Math.sin(t * 0.35 + f.phase) * 0.14;
    const e = pillEdge(pill.x + Math.cos(ang) * 400, pill.y + Math.sin(ang) * 400, 5);
    const out = Math.atan2(e.ny, e.nx) + Math.sin(t * 1.1 + f.phase * 2) * 0.16 * env;
    const len = f.len * env * amt * (0.9 + 0.1 * Math.sin(t * 2.3 + f.phase));
    if (len < 3) return;
    const r0 = f.r * (0.35 + 0.65 * env) * Math.min(1, amt * 1.6);
    if (f.r > 1.7) // thicker feelers rise out of a root mound
      cap(e.x - e.nx * 7, e.y - e.ny * 7, e.x + e.nx * 3, e.y + e.ny * 3, r0 * 1.5, r0 * 1.05);
    const tip = limb(e.x, e.y, out, len, r0, 0.32, t, f.phase, 4, f.curl);
    if (env > 0.72 && f.len > 24) // the long ones fork at the tip
      limb(tip.x, tip.y, tip.ang + (i % 2 ? 0.6 : -0.6), len * 0.32, 0.65, 0.25,
           t, f.phase + 2, 2, f.curl * 1.2);
  });
  // Every ~11s one long explorer tendril reaches out, probes with a
  // curling, forking tip, then withdraws back into the body.
  const tt = t + 4.5, cyc = Math.floor(tt / 11), ph = tt % 11;
  if (ph < 4.4) {
    const env = smooth(0, 1.15, ph) * (1 - smooth(3.1, 4.4, ph));
    if (env > 0.02) {
      const ang = -Math.PI / 2 + (hash01(cyc * 3 + 1) - 0.5) * 2.5;
      const e = pillEdge(pill.x + Math.cos(ang) * 400, pill.y + Math.sin(ang) * 400, 5);
      const out = Math.atan2(e.ny, e.nx) + Math.sin(t * 1.4 + cyc * 2) * 0.18 * env;
      const len = (74 + hash01(cyc * 3 + 2) * 44) * env * amt;
      if (len > 4) {
        const swell = Math.min(1, env * 1.5) * Math.min(1, amt * 1.6);
        cap(e.x - e.nx * 8, e.y - e.ny * 8, e.x + e.nx * 6, e.y + e.ny * 6,
            7 * swell, 4.5 * swell);
        const tip = limb(e.x, e.y, out, len, 4.6 * swell, 0.38, t, cyc * 1.7, 7,
                         (hash01(cyc * 3 + 3) - 0.5) * 2.4);
        if (env > 0.5) {
          limb(tip.x, tip.y, tip.ang + 0.55, len * 0.22, 0.8, 0.26, t, cyc + 1, 2, 1.3);
          limb(tip.x, tip.y, tip.ang - 0.55, len * 0.18, 0.7, 0.24, t, cyc + 2, 2, -1.3);
        }
      }
    }
  }
}
// A drip gathers on the belly: it swells, hangs on a thinning neck,
// wobbles, then detaches and falls. If the cursor comes near mid-gather
// it is reabsorbed instead.
const drip = { next: 3.2, gather: 0, xOff: 0, active: false };
function updateDrip(dt, anyGrabbed) {
  if (REDUCED) return;
  const calm = !anyGrabbed && glow < 0.35;
  if (calm && !drip.active && time > drip.next) {
    drip.active = true;
    drip.gather = 0;
    drip.xOff = (Math.random() - 0.5) * pill.half * 1.25;
  }
  if (!drip.active) return;
  drip.gather += (calm ? dt / 2.3 : -dt * 2.5);
  if (drip.gather <= 0) { drip.active = false; drip.next = time + 3; return; }
  const g = clamp(drip.gather);
  const ease = g * g * (3 - 2 * g);
  const ax = pill.x + drip.xOff, ay = pill.y + pill.r - 3;
  const r = 0.8 + 2.6 * ease;
  const dx = ax + Math.sin(time * 7) * 0.45 * ease; // hanging wobble
  const dy = ay + ease * ease * 10 + r * 0.6;
  cap(ax, ay - 5, dx, dy - r * 0.4, 2.4 - 1.7 * ease, r * 0.55); // thinning neck
  cap(dx, dy - r * 0.45, dx, dy + r * 0.5, r * 0.72, r);        // teardrop body
  if (drip.gather >= 1) {
    drops.push({ x: dx, y: dy + 2, vx: 0, vy: 0.6, r: r * 0.95, life: 1.15, grav: 0.22 });
    drip.active = false;
    drip.next = time + 4.5 + Math.random() * 3.5;
    wobKick = Math.max(wobKick, 0.12); // tiny recoil as the neck snaps
    wobT = 0;
  }
}

const S = new Float32Array(NS * NP * 3), SB = new Float32Array(NS * 4);
let time = 0, last = performance.now(), ropeAcc = 0;

let wasGrabbed = false;
function update(dt) {
  time += dt;
  const f = dt * 60;
  const now = performance.now() / 1000;
  syncPill();
  // A touch pointer that is not down is a phantom (its lift was missed);
  // drop it so it cannot hold a grab forever. Pen hover is left alone.
  pointers.forEach((p) => { if (p.type === "touch" && !p.down) endPointer(p); });

  let anyGrabbed = false, grabbedCount = 0, leanX = 0, leanY = 0, leanW = 0;
  const pulls = [];
  let nearest = 1e9, nearP = null;
  pointers.forEach((p) => {
    p.act = (p.act || 0) * Math.exp(-dt * 2.6);
    const edge = pillDist(p.x, p.y);
    if (edge < nearest) { nearest = edge; nearP = p; }
    // Remember which side the cursor approached from. Only updated at or
    // outside the surface, so it stays frozen while the cursor is inside
    // the body — strandAnchor wraps the anchors around that direction
    // instead of chasing a normal that flips at the centre.
    const cdx = p.x - pill.x, cdy = p.y - pill.y;
    if (edge > -4 && Math.hypot(cdx, cdy) > 18) {
      const target = Math.atan2(cdy, cdx);
      if (!p.dirSet) { p.dirA = target; p.dirSet = true; }
      else {
        const diff = Math.atan2(Math.sin(target - p.dirA), Math.cos(target - p.dirA));
        p.dirA += diff * (1 - Math.exp(-dt * 9));
      }
    }
    if (edge > GRAB + 40) p.needExit = false;
    if (!p.grabbed && !p.needExit && edge < GRAB && now > p.cooldown) grab(p);
    p.grabT = p.grabbed ? p.grabT + dt : 0;
    if (p.grabbed && edge > SNAP) release(p, 0.8);
    if (p.grabbed) {
      // Real goo fails strand by strand: the most stretched tendril tears
      // loose with a spray of droplets and whips back, the rest hold on.
      let holding = 0;
      strands.forEach((s) => {
        if (s.pid !== p.id || !s.pinned) return;
        const span = Math.hypot(s.pts[NP - 1].x - s.anchor.x, s.pts[NP - 1].y - s.anchor.y);
        if (s.grow >= 1 && span / s.L0 > s.breakAt) {
          [0.45, 0.65, 0.85].forEach((kk) => {
            const pt = s.pts[Math.floor(kk * (NP - 1))];
            drops.push({ x: pt.x, y: pt.y,
              vx: (pt.x - pt.px) * 0.7 + (Math.random() - 0.5) * 2.4,
              vy: (pt.y - pt.py) * 0.7 - 1 - Math.random() * 2,
              r: 1.4 + Math.random() * 2.2, life: 1, grav: 0.35 });
          });
          for (let j = Math.floor(NP / 2); j < NP; j++) { // whip toward the body
            s.pts[j].px += (s.pts[j].x - s.anchor.x) * 0.055;
            s.pts[j].py += (s.pts[j].y - s.anchor.y) * 0.055;
          }
          s.pinned = false;
          s.pid = null;
          wobKick = Math.max(wobKick, 0.5);
          wobT = 0;
        } else holding++;
      });
      while (drops.length > 80) drops.shift();
      if (!holding) {
        p.grabbed = false;
        p.needExit = true;
        p.cooldown = now + 0.55;
        hintHoldUntil = now + 1.4;
        setHint("letgo", "It tore loose — come closer again");
      }
    }
    p.reach = lerp(p.reach, p.grabbed ? 1 : smooth(SENSE, GRAB, edge), 0.16 * f);
    if (p.grabbed) { anyGrabbed = true; grabbedCount++; }
    // Magnetic attraction: measured from the resting centre so the pull
    // can't feed back on itself. It starts faint at ATTRACT px from the
    // edge and grows as the cursor nears, easing off again once the
    // cursor is over the middle so the button settles under it.
    const dx = p.x - pill.homeX, dy = p.y - pill.homeY;
    const homeEdge = Math.hypot(Math.max(Math.abs(dx) - pill.half, 0), dy) - pill.r;
    const pull = smooth(ATTRACT, 0, homeEdge);
    if (pull > 0.01) {
      let tx = dx * 0.22 * pull, ty = dy * 0.22 * pull;
      const mag = Math.hypot(tx, ty), cap = 44; // soft cap: strong, never a jump
      if (mag > 0.001) {
        const capped = cap * Math.tanh(mag / cap);
        tx *= capped / mag;
        ty *= capped / mag;
      }
      // Weight by recent movement: the finger being dragged leads the
      // lean, so opposite pulls no longer average into a stuck centre.
      // One pointer (or two equally still) behaves exactly as before.
      const w = 0.4 + Math.min(p.act || 0, 1.2);
      leanX += tx * w;
      leanY += ty * w;
      leanW += w;
      pulls.push({ x: tx, y: ty });
    }
  });
  if (anyGrabbed !== wasGrabbed) { document.body.classList.toggle("grabbed", anyGrabbed); wasGrabbed = anyGrabbed; }
  // Opposing pulls: how much of the total pull cancels out drives the
  // body stretch in the shader, along the axis between the two
  // strongest fingers.
  let tensionTarget = 0;
  if (pulls.length >= 2) {
    pulls.sort((a, b) => Math.hypot(b.x, b.y) - Math.hypot(a.x, a.y));
    const sumMag = pulls.reduce((a, q) => a + Math.hypot(q.x, q.y), 0);
    const vecMag = Math.hypot(pulls.reduce((a, q) => a + q.x, 0),
                              pulls.reduce((a, q) => a + q.y, 0));
    tensionTarget = clamp((sumMag - vecMag) / 62) * clamp(sumMag / 52);
    let ax = pulls[0].x - pulls[1].x, ay = pulls[0].y - pulls[1].y;
    const am = Math.hypot(ax, ay);
    if (am > 1) {
      ax /= am; ay /= am;
      if (ax * tensionAxis.x + ay * tensionAxis.y < 0) { ax = -ax; ay = -ay; }
      const k = 1 - Math.exp(-dt * 7);
      tensionAxis.x = lerp(tensionAxis.x, ax, k);
      tensionAxis.y = lerp(tensionAxis.y, ay, k);
      const m = Math.hypot(tensionAxis.x, tensionAxis.y) || 1;
      tensionAxis.x /= m; tensionAxis.y /= m;
    }
  }
  tensionAmt = lerp(tensionAmt, tensionTarget, 1 - Math.exp(-dt * 6));
  if (tensionAmt < 0.001) tensionAmt = 0;
  // Ease the crowd sharing in/out so roots gather and branches withdraw
  // smoothly as fingers join or leave, never with a pop.
  grabbedNow = grabbedCount;
  grabCrowd = lerp(grabCrowd, Math.max(1, grabbedCount), 1 - Math.exp(-dt * 6));
  crowdFirm = clamp(grabCrowd - 1, 0, 1); // 0 = one finger, 1 = two or more
  crowdFan = 1 / Math.pow(grabCrowd, 1.35);   // 2 fingers: roots at ±41px, 3: ±24px
  crowdGrip = 1 / Math.sqrt(grabCrowd);
  crowdDamp = 1 / Math.pow(grabCrowd, 1.6);   // wave/curl/wriggle/sag: 2 fingers ~1/3, 3 ~1/6
  crowdThick = Math.min(1.6, 1 + 0.35 * (grabCrowd - 1));
  crowdBranch = clamp(2 - grabCrowd, 0, 1);   // branchlets/webbing: single finger only

  // How idle it is: full at rest, withdrawing as the cursor nears (glow is
  // last frame's, which is plenty smooth for this).
  const idleTarget = (!anyGrabbed && !REDUCED) ? clamp(1 - glow * 1.45) : 0;
  idleAmt = lerp(idleAmt, idleTarget, 1 - Math.exp(-dt * 2.8));
  // Accumulated idle-flow distance: drives the streaming skin pattern and
  // the circulating lobes. Wraps on the common period of the shader's
  // flow frequencies, so the wrap is invisible however long it idles.
  flowPhase = (flowPhase + dt * idleAmt * 24) % 6283.185307179586;
  breath = breathAt(time);

  // Spring, not a plain lerp: the body accelerates toward the cursor and
  // overshoots a touch when released, like muscle under skin.
  let targetX = leanW ? leanX / leanW : 0, targetY = leanW ? leanY / leanW : 0;
  // Idle fluid drift: the body slowly wanders a slow Lissajous path and
  // settles, instead of sitting frozen at its resting spot. A few pixels
  // each way — clearly moving, never hard to tap — and it eases back to
  // centre as the cursor nears and idleAmt falls.
  if (idleAmt > 0.01) {
    targetX += (Math.sin(time * 0.42) + 0.55 * Math.sin(time * 0.23 + 1.7)) * 5.2 * idleAmt;
    targetY += (Math.sin(time * 0.33 + 0.8) + 0.5 * Math.sin(time * 0.61 + 2.1)) * 3.4 * idleAmt;
  }
  const steps = 2, h = dt / steps;
  // Multi-touch firms the spring up too: stiffer and much better damped,
  // so the body tracks the fingers without jelly overshoot.
  const springK = 105 + 50 * crowdFirm, springD = 13.5 + 11 * crowdFirm;
  for (let i = 0; i < steps; i++) {
    leanVel.x += ((targetX - lean.x) * springK - leanVel.x * springD) * h;
    leanVel.y += ((targetY - lean.y) * springK - leanVel.y * springD) * h;
    lean.x += leanVel.x * h;
    lean.y += leanVel.y * h;
  }
  // An off-centre tap also rocks the body: a decaying tilt oscillation
  // whose direction follows which side was tapped.
  const burstTilt = burstT < 0.9 && !REDUCED
    ? Math.sin(burstT * 17) * Math.exp(-burstT * 5) * burstOffX * 2.4 : 0;
  tilt = lerp(tilt, clamp(lean.x * 0.045 + leanVel.x * 0.004, -3.2, 3.2) * (1 - 0.4 * crowdFirm)
                    + Math.sin(time * 0.48 + 0.6) * 0.55 * idleAmt + burstTilt,
              1 - Math.exp(-dt * 8));
  btn.style.transform = `translate(${lean.x.toFixed(2)}px, ${lean.y.toFixed(2)}px) rotate(${tilt.toFixed(3)}deg)`;
  syncPill();

  // Proximity drives the sheen, the shadow and the crawling highlight.
  const glowTarget = anyGrabbed ? 1 : nearP ? smooth(430, 40, nearest) : 0;
  glow = lerp(glow, glowTarget, 1 - Math.exp(-dt * 5));
  if (nearP && nearest < 560) {
    const dx = nearP.x - pill.x, dy = nearP.y - pill.y, d = Math.hypot(dx, dy);
    // Only steer the light when the pointer is far enough from the centre
    // for its direction to mean something. At the centre the lean spring
    // flips the direction every frame and the light vector collapses to
    // zero, which used to blow the body out to white.
    if (d > 36) {
      const k = 1 - Math.exp(-dt * 4);
      light.x = lerp(light.x, dx / d, k);
      light.y = lerp(light.y, -dy / d, k); // shader light space is y-up
      const m = Math.hypot(light.x, light.y) || 1;
      light.x /= m;
      light.y /= m;
    }
  } else if (!REDUCED) {
    // Idle: the key light drifts slowly overhead so the highlight crawls
    // across the wet surface even with nobody near.
    const k = 1 - Math.exp(-dt * 1.2);
    light.x = lerp(light.x, Math.sin(time * 0.23) * 0.55, k);
    light.y = lerp(light.y, 0.84, k);
    const m = Math.hypot(light.x, light.y) || 1;
    light.x /= m;
    light.y /= m;
  }
  // Press is a spring, not a lerp: releasing overshoots past rest into a
  // brief tall stretch before settling, so a click rebounds like jelly
  // instead of just un-squashing. Negative press is that stretch; the
  // shader's squash terms read it symmetrically.
  if (REDUCED) { press = lerp(press, pressTarget, 1 - Math.exp(-dt * 16)); pressVel = 0; }
  else {
    const ph = dt / 2;
    for (let i = 0; i < 2; i++) {
      pressVel += ((pressTarget - press) * 300 - pressVel * 16.5) * ph;
      press += pressVel * ph;
    }
    press = clamp(press, -0.38, 1.15);
  }

  // Idle face: left alone for a moment, the symbiote opens its eyes for
  // a few seconds — blinking, gaze wandering — and a beat later grins,
  // the toothy smile slowly widening while it holds. Then the face sinks
  // away and rests before showing again. Coming near, grabbing or
  // pressing shuts it at once, and it stays shut for a beat after you leave.
  const eyeIdle = !REDUCED && !anyGrabbed && idleAmt > 0.72 && press < 0.2;
  if (!eyeIdle) {
    eyeState = "wait";
    eyeTimer = Math.max(eyeTimer, 2.4);
    eyeHold = 0;
  } else {
    eyeTimer -= dt;
    if (eyeState === "wait" && eyeTimer <= 0) {
      eyeState = "show";
      eyeTimer = 3.4; // open for a few seconds
      eyeHold = 0;
    } else if (eyeState === "show") {
      eyeHold += dt;
      if (eyeTimer <= 0) {
        eyeState = "wait";
        eyeTimer = 5.5 + Math.random() * 3; // rest before the next look
      }
    }
  }
  let eyeTarget = 0;
  if (eyeIdle && eyeState === "show") {
    const blink = Math.exp(-Math.pow((eyeHold - 1.55) / 0.13, 2))
                + 0.85 * Math.exp(-Math.pow((eyeHold - 2.75) / 0.12, 2));
    eyeTarget = clamp(1 - blink, 0.04, 1);
  }
  eyeOpen = lerp(eyeOpen, eyeTarget,
                 1 - Math.exp(-dt * (eyeTarget > eyeOpen ? 5.5 : 8)));
  if (eyeOpen < 0.001) eyeOpen = 0;
  // The grin follows the eyes in, widening as it holds, and closes just
  // before they do. It does not blink with them.
  let grinTarget = 0;
  if (eyeIdle && eyeState === "show" && eyeHold > 0.25 && eyeHold < 3.05) {
    grinTarget = clamp((eyeHold - 0.25) / 0.4)
               * (0.9 + 0.1 * smooth(0.9, 2.3, eyeHold));
  }
  grinOpen = lerp(grinOpen, grinTarget,
                  1 - Math.exp(-dt * (grinTarget > grinOpen ? 6 : 7)));
  if (grinOpen < 0.001) grinOpen = 0;

  root.style.setProperty("--lean-x", `${lean.x.toFixed(1)}px`);
  root.style.setProperty("--lean-y", `${lean.y.toFixed(1)}px`);
  const burstFlash = burstT < 0.6 && !REDUCED ? Math.exp(-burstT * 5.5) * 0.4 * burstAmp : 0;
  root.style.setProperty("--glow", Math.min(1, glow + burstFlash).toFixed(3));
  root.style.setProperty("--breath", breath.toFixed(3));
  root.style.setProperty("--eye", eyeOpen.toFixed(3));
  root.style.setProperty("--grin", grinOpen.toFixed(3));
  root.style.setProperty("--eye-x",
    `${((Math.sin(time * 0.83) + 0.45 * Math.sin(time * 0.31 + 1.4)) * 3.2 * eyeOpen).toFixed(2)}px`);

  // Hint narration follows the interaction state (click message holds).
  if (now > hintHoldUntil) {
    if (anyGrabbed) setHint("grabbed", COARSE ? "It has you — drag slowly" : "It has you — pull away slowly");
    else if (document.activeElement === btn && pointers.size === 0) setHint("focus", "Press Enter — watch it react");
    else if (nearP && nearest < GRAB + 130) setHint("sensing", "Closer… it's reaching for you");
    else setHint("idle", HINT_IDLE);
  }

  burstT += dt;

  // Anchors ride the body as it leans (they used to stay frozen where the
  // grab started, so strands could detach from the pill), and each strand
  // grows out on its own delay. A pinned strand whose pointer vanished
  // unpins itself instead of hanging stuck.
  // Crowded roots plant faster instead of sliding fluidly around the edge.
  const aEase = 1 - Math.exp(-dt * (14 + 10 * crowdFirm));
  strands.forEach((s) => {
    if (!s.active) return;
    const p = s.pid !== null ? pointers.get(s.pid) : null;
    if (s.pinned && !p) { s.pinned = false; s.pid = null; }
    if (s.pinned && p) {
      const t = strandAnchor(p, s.off * crowdFan, 4);
      s.anchor.x = lerp(s.anchor.x, t.x, aEase);
      s.anchor.y = lerp(s.anchor.y, t.y, aEase);
      if (s.delay > 0) s.delay -= dt;
      else s.grow = Math.min(1, s.grow + dt / 0.42);
      // Ease-out-back: the tip overshoots the grip point a hair, then
      // settles onto it — a latch, not a fade-in. In a crowd it blends
      // toward a plain ease-out, so tips land firm without the bounce.
      const g = s.grow - 1;
      const back = 1 + 2.2 * g * g * g + 1.2 * g * g;
      s.growE = lerp(back, 1 - Math.pow(1 - s.grow, 3), crowdFirm * 0.8);
    } else {
      const t = pillEdge(s.anchor.x, s.anchor.y, 4);
      s.anchor.x = lerp(s.anchor.x, t.x, aEase);
      s.anchor.y = lerp(s.anchor.y, t.y, aEase);
    }
  });

  // Fixed 60Hz rope steps: per-step forces (sag, wriggle) used to run
  // twice as fast on 120Hz screens and half speed at 30fps.
  ropeAcc = Math.min(ropeAcc + dt, 1 / 20);
  while (ropeAcc >= 1 / 60) { stepRopes(time); ropeAcc -= 1 / 60; }

  // Every so often the idle body twitches — a small shiver through the goo.
  if (time > nextTwitch) {
    if (!REDUCED && idleAmt > 0.55) {
      nextTwitch = time + 6.5 + Math.random() * 5;
      wobKick = Math.max(wobKick, 0.2);
      wobT = 0;
    } else nextTwitch = time + 2; // postpone while interacting
  }
  wobT += dt;
  wob = wobKick * Math.sin(wobT * 22) * Math.exp(-wobT * 4.2) * (1 - 0.45 * crowdFirm);
  if (wobT > 1.8) wobKick = 0;
  // Label parallax: text drifts against the lean and squashes with the
  // press, so it feels printed on the goo rather than floating over it.
  const ls = 1 - press * 0.035;
  // The label punches with the splash: a quick scale bounce and lift,
  // decaying over the same beat as the crown.
  const punch = burstT < 0.7 && !REDUCED
    ? Math.sin(burstT * 20) * Math.exp(-burstT * 6) * 0.05 * burstAmp : 0;
  const lift = burstT < 0.45 && !REDUCED
    ? Math.sin((burstT / 0.45) * Math.PI) * 3 * burstAmp : 0;
  label.style.transform =
    `translate(${(-lean.x * 0.07).toFixed(2)}px, ${(-lean.y * 0.07 - breath * 0.5 - lift).toFixed(2)}px) ` +
    `scale(${((1 + 0.05 * wob + punch) * ls).toFixed(3)}, ${((1 - 0.05 * wob - punch * 0.7) * ls).toFixed(3)})`;

  strands.forEach((s, i) => {
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    const fade = s.pinned ? (s.grow <= 0 ? 0 : 0.3 + 0.7 * s.growE) : clamp(s.rest / 5, 0.15, 1);
    const span = Math.hypot(s.pts[NP - 1].x - s.anchor.x, s.pts[NP - 1].y - s.anchor.y);
    const stretch = s.pinned ? span / s.L0 : 1;
    // Crowded strands thin far less under stretch: with several fingers
    // pulling, full thinning turned every strand into a spiky string.
    const thickFloor = lerp(0.42, 0.74, clamp(grabCrowd - 1, 0, 1));
    const thick = clamp(1 / Math.sqrt(Math.max(stretch, 0.05)), thickFloor, 1.65);
    s.tension = s.pinned ? clamp((stretch - 1) / 2.2, 0, 1) : 0;
    s.pts.forEach((pt, j) => {
      const k = j / (NP - 1);
      const mid = Math.sin(Math.PI * k);
      // Muscular root swelling just outside the body, then a long taper
      // to a point — never the uniform tube of a drawn string.
      const rootBulge = 1 + 0.3 * (1 - 0.35 * crowdFirm) * Math.exp(-Math.pow((k - 0.13) / 0.11, 2));
      // A bulge of fluid pumps root-to-tip along the strand — barely in a
      // crowd, where a steady gauge reads as solid muscle, not liquid.
      const pump = 1 + (REDUCED ? 0.06 : 0.2 * (1 - 0.75 * crowdFirm)) * Math.sin(time * s.waveSpeed * 1.35 - k * 9 + s.phase * 3)
                 * Math.sin(Math.PI * Math.min(k * 1.15, 1));
      // Under tension the middle necks thin while both ends stay thick,
      // the way real goo strands do before they tear.
      const neck = 1 - 0.4 * crowdDamp * s.tension * Math.pow(mid, 1.5);
      const lumps = 1 + 0.07 * (1 - 0.6 * crowdFirm) * Math.sin(s.seed + j * 2.7);
      let r = (s.tip + (s.base - s.tip) * Math.pow(1 - k, 0.68))
            * rootBulge * pump * neck * lumps;
      r *= lerp(1, thick, 0.3 + 0.7 * mid) * crowdThick;
      if (j === NP - 1) r *= 0.55;       // pointed tip
      else if (j === NP - 2) r *= 0.82;
      r = Math.max(r, s.pinned ? 0.5 * crowdThick : 0) * fade;
      const o = (i * NP + j) * 3;
      S[o] = pt.x; S[o + 1] = pt.y; S[o + 2] = s.active ? r : 0;
      minX = Math.min(minX, pt.x - r); maxX = Math.max(maxX, pt.x + r);
      minY = Math.min(minY, pt.y - r); maxY = Math.max(maxY, pt.y + r);
    });
    if (s.active) SB.set([(minX + maxX) / 2, (minY + maxY) / 2, Math.hypot(maxX - minX, maxY - minY) / 2 + 2, s.pinned ? 1 + s.tension : 0], i * 4);
    else SB.set([-1e5, -1e5, 0, 0], i * 4);
  });

  xn = 0;
  const reachShare = 1 / Math.max(1, pointers.size);
  pointers.forEach((p) => {
    // An extra finger beyond the grabbed crowd adds no reaching fan on
    // top of the goo already holding the others.
    if (!p.grabbed && p.reach > 0.06 && grabbedNow < 2)
      reachOut(p, time, p.reach, reachShare);
    if (p.grabbed) {
      // Reach limbs shrink away while the real strands grow in, so the
      // hand-off has no pop.
      if (p.grabT < 0.28) reachOut(p, time, (1 - p.grabT / 0.28) * 0.9, reachShare);
      const swell = clamp(p.grabT / 0.3);
      // Fluid bulge where this pointer pulls the body. Deep inside, the
      // nearest-edge point collapses to the centre, so blend toward the
      // approach-side edge and shrink it — the wrapped roots carry the
      // look there instead.
      const e = pillEdge(p.x, p.y, 0);
      const inside = insideAmtFor(p.x, p.y);
      const be = pillEdge(pill.x + Math.cos(p.dirA) * 400,
                          pill.y + Math.sin(p.dirA) * 400, 0);
      const bx = lerp(e.x, be.x, inside), by = lerp(e.y, be.y, inside);
      const bnx = lerp(e.nx, be.nx, inside), bny = lerp(e.ny, be.ny, inside);
      const bSwell = swell * (1 - inside * 0.75) / Math.sqrt(grabCrowd) * (1 - 0.25 * crowdFirm);
      cap(bx - bnx * 6, by - bny * 6, bx + bnx * 16, by + bny * 16, 16 * bSwell, 7 * bSwell);
      // gooey blob around the fingertip / cursor (smaller in a crowd, so
      // fingertips hold firm strands instead of pooling liquid)
      cap(p.x, p.y, p.x, p.y + 1, 7 * swell * (1 - 0.35 * crowdFirm), 6 * swell * (1 - 0.35 * crowdFirm));
      const mine = strands.filter((s) => s.pid === p.id && s.pinned).sort((a, b) => a.slot - b.slot);
      // Root mounds: each tendril rises out of a swelling of the body
      // instead of plugging into a flat surface.
      mine.forEach((s) => {
        if (s.grow < 0.15) return;
        cap(s.pts[0].x, s.pts[0].y, s.pts[2].x, s.pts[2].y,
            s.base * 1.3 * s.growE * crowdThick * (1 - 0.25 * crowdFirm),
            s.base * 0.95 * s.growE * crowdThick * (1 - 0.25 * crowdFirm));
      });
      // Web membrane between neighbouring strands: it thins as they spread
      // apart and tears away entirely past a stretch, like real slime film.
      // Single finger only — between several fingers' bundles the film
      // read as tangled netting.
      for (let i = 0; crowdBranch > 0.25 && i < mine.length - 1; i += 2) {
        if (mine[i].grow < 0.7 || mine[i + 1].grow < 0.7) continue;
        [4, 9].forEach((j) => {
          const a = mine[i].pts[j], b = mine[i + 1].pts[j];
          const dist = Math.hypot(b.x - a.x, b.y - a.y);
          if (dist > 95) return;
          const mr = clamp(30 / Math.max(dist, 1), 0.22, 0.85);
          cap(a.x, a.y, b.x, b.y, mr, mr);
        });
      }
      // Branching offshoots that fork again at their tips and hook as they
      // grow — the detail that sells living goo over drawn lines. They
      // shrink away as a second finger joins: ~15 hooked branchlets per
      // finger was the main source of the tangled crown.
      mine.forEach((s, i) => {
        if (s.grow < 0.55 || crowdBranch < 0.2) return;
        const span = Math.hypot(s.pts[NP - 1].x - s.anchor.x, s.pts[NP - 1].y - s.anchor.y);
        const scale = clamp(span / 190, 0.4, 1.15) * crowdBranch;
        (i % 2 === 0 ? [3, 8] : [6]).forEach((j, b) => {
          const pt = s.pts[j], nxt = s.pts[j + 1];
          const dir = Math.atan2(nxt.y - pt.y, nxt.x - pt.x);
          const side = (i + b) % 2 === 0 ? 1 : -1;
          const blen = (17 + ((i * 7 + b * 11) % 19)) * scale;
          const tipEnd = limb(pt.x, pt.y, dir + side * 0.8, blen, 1.9, 0.35,
                              time, i * 1.9 + b * 2.4, 3, side * 1.15);
          if ((i + b) % 3 !== 2) // forked fingertip on most branches
            limb(tipEnd.x, tipEnd.y, tipEnd.ang + side * 0.55, blen * 0.45,
                 0.8, 0.28, time, i * 2.7 + b, 2, side * 1.3);
        });
        // A small finger curls past the grip point, wrapping the cursor.
        if (i % 2 === 1 && s.grow > 0.85) {
          const a = s.pts[NP - 3], e2 = s.pts[NP - 1];
          const dir = Math.atan2(e2.y - a.y, e2.x - a.x);
          const side = i % 4 === 1 ? 1 : -1;
          limb(e2.x, e2.y, dir + side * 0.35, 15, 1.05, 0.3, time, i * 1.3, 2, side * 1.7);
        }
      });
      // slime bands holding the arrow cursor, like the reel
      if (p.type === "mouse") {
        const w1 = Math.sin(time * 5) * 0.8, w2 = Math.sin(time * 4.3 + 1) * 0.8;
        cap(p.x - 2.5, p.y + 10 + w1 * 0.6, p.x + 9, p.y + 13 - w1 * 0.6, 1.3, 1.0);
        cap(p.x + 7.5, p.y + 21.5, p.x + 13.5, p.y + 23.5 + w2 * 0.5, 1.15, 0.9);
      }
    }
  });

  // Click splash crown: each spike erupts fast with a slight overshoot,
  // then retracts more slowly, hooking over as it withdraws — not the
  // symmetric open-close of a flower. The flat splatters it threw land,
  // hold a beat, then shrink away.
  if (burstT < 0.95 && burstSpikes.length) {
    burstSpikes.forEach((sp) => {
      const local = (burstT - sp.delay) / sp.dur;
      if (local <= 0 || local >= 1) return;
      let env;
      if (local < 0.22) { // ease-out-back attack
        const g = local / 0.22 - 1;
        env = 1 + 2.4 * g * g * g + 1.4 * g * g;
      } else env = Math.pow(1 - (local - 0.22) / 0.78, 1.35);
      if (env <= 0.02) return;
      const e = pillEdge(pill.x + Math.cos(sp.ang) * 400, pill.y + Math.sin(sp.ang) * 400, -2);
      limb(e.x, e.y, sp.ang, sp.len * env, sp.r * (0.3 + 0.7 * Math.min(env, 1)), 0.35,
           time, sp.phase, 3, sp.curl * (0.55 + local * 1.15));
    });
  }
  for (let i = splats.length - 1; i >= 0; i--) {
    const sp = splats[i];
    sp.t += dt;
    if (sp.t > sp.life) { splats.splice(i, 1); continue; }
    if (sp.t <= 0) continue;
    const sc = clamp(sp.t / 0.07) * (1 - smooth(sp.life * 0.62, sp.life, sp.t));
    if (sc > 0.02) {
      const sx = Math.cos(sp.ang || 0) * sp.r * sc, sy = Math.sin(sp.ang || 0) * sp.r * sc;
      cap(sp.x - sx, sp.y - sy, sp.x + sx, sp.y + sy, sp.r * 0.52 * sc, sp.r * 0.52 * sc);
    }
  }

  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i];
    if (d.delay > 0) { d.delay -= dt; continue; } // second-wave spray, not yet thrown
    d.vy += d.grav * f;
    d.x += d.vx * f;
    d.y += d.vy * f;
    d.life -= dt * 1.15;
    if (d.life <= 0 || d.y > H + 20) { drops.splice(i, 1); continue; }
    // Streak along its velocity, so burst droplets stretch like flying goo.
    const lf = Math.min(1, d.life);
    cap(d.x - d.vx * 1.5, d.y - d.vy * 1.5, d.x, d.y, d.r * 0.45 * lf, d.r * lf);
  }

  // Idle life: feelers, skin bulges and the explorer tendril, plus the
  // drip gathering on the belly. All of it withdraws as idleAmt falls.
  idleLife(time, idleAmt);
  updateDrip(dt, anyGrabbed);
}

const fin = (v, f = 0) => (Number.isFinite(v) ? v : f);
function render() {
  if (!gl) return;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform2f(U.uRes, canvas.width, canvas.height);
  gl.uniform2f(U.uC, fin(pill.x, pill.homeX), fin(pill.y, pill.homeY));
  gl.uniform2f(U.uHalf, fin(pill.half, 108), fin(pill.r, 44));
  gl.uniform2f(U.uLight, fin(light.x, -0.42), fin(light.y, 0.58));
  gl.uniform1f(U.uDpr, fin(DPR, 1));
  gl.uniform1f(U.uTime, fin(time));
  gl.uniform1f(U.uWob, fin(wob));
  gl.uniform1f(U.uBreath, fin(breath));
  gl.uniform1f(U.uPress, fin(press));
  gl.uniform1f(U.uGlow, fin(Math.min(1, glow
    + (burstT < 0.6 && !REDUCED ? Math.exp(-burstT * 5.5) * 0.4 * burstAmp : 0))));
  gl.uniform1f(U.uFirm, fin(crowdFirm));
  gl.uniform1f(U.uTension, fin(tensionAmt));
  gl.uniform1f(U.uIdle, fin(idleAmt));
  gl.uniform1f(U.uFlow, fin(flowPhase));
  gl.uniform2f(U.uAxis, fin(tensionAxis.x, 1), fin(tensionAxis.y, 0));
  gl.uniform2f(U.uBurstPos, fin(burstX, pill.x), fin(burstY, pill.y));
  gl.uniform1f(U.uBurstT, fin(burstT, 10));
  gl.uniform1f(U.uBurstAmp, fin(burstAmp));
  // Pack strand points, bounds, capsules and radii into the data texture.
  for (let i = 0; i < NS * NP; i++) {
    dataBuf[i * 4] = S[i * 3]; dataBuf[i * 4 + 1] = S[i * 3 + 1];
    dataBuf[i * 4 + 2] = S[i * 3 + 2]; dataBuf[i * 4 + 3] = 0;
  }
  dataBuf.set(SB, NS * NP * 4);
  dataBuf.set(X, (NS * NP + NS) * 4);
  for (let i = 0; i < NX; i++) {
    const o = (NS * NP + NS + NX + i) * 4;
    dataBuf[o] = XR[i * 2]; dataBuf[o + 1] = XR[i * 2 + 1];
    dataBuf[o + 2] = 0; dataBuf[o + 3] = 0;
  }
  gl.bindTexture(gl.TEXTURE_2D, dataTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, DATA_W, 1, gl.RGBA, gl.FLOAT, dataBuf);
  gl.uniform1i(U.uXN, xn);
  let x0 = pill.x - pill.half - pill.r, x1 = pill.x + pill.half + pill.r, y0 = pill.y - pill.r, y1 = pill.y + pill.r;
  for (let i = 0; i < NS; i++) if (SB[i * 4 + 2] > 0) {
    x0 = Math.min(x0, SB[i * 4] - SB[i * 4 + 2]); x1 = Math.max(x1, SB[i * 4] + SB[i * 4 + 2]);
    y0 = Math.min(y0, SB[i * 4 + 1] - SB[i * 4 + 2]); y1 = Math.max(y1, SB[i * 4 + 1] + SB[i * 4 + 2]);
  }
  for (let i = 0; i < xn; i++) {
    const r = XR[i * 2];
    x0 = Math.min(x0, X[i * 4] - r, X[i * 4 + 2] - r); x1 = Math.max(x1, X[i * 4] + r, X[i * 4 + 2] + r);
    y0 = Math.min(y0, X[i * 4 + 1] - r, X[i * 4 + 3] - r); y1 = Math.max(y1, X[i * 4 + 1] + r, X[i * 4 + 3] + r);
  }
  const boxM = 30;
  gl.uniform4f(U.uBox, fin(x0 - boxM, -1e4), fin(y0 - boxM, -1e4),
               fin(x1 + 46, 1e4), fin(y1 + 48, 1e4));
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

let frameEMA = 16, adaptT = 0;
function loop(now) {
  const raw = now - last;
  const dt = Math.min(raw / 1000, 1 / 20);
  last = now;
  // Adaptive resolution: if frames run long (big goo area, weak GPU), drop
  // the render scale a step instead of stuttering; recover when fast.
  frameEMA = lerp(frameEMA, Math.min(raw, 100), 0.05);
  adaptT += dt;
  // A crowd widens the goo bounding box, so cap resolution as soon as a
  // second finger grabs instead of stuttering for seconds while the
  // frame-time adapter catches up. The goo is soft; the drop is invisible
  // next to the lag it prevents, and it recovers when back to one finger.
  const effMax = Math.min(MAX_DPR, grabbedNow >= 3 ? 0.75 : grabbedNow >= 2 ? 0.9 : MAX_DPR);
  if (adaptT > (DPR > effMax ? 0.35 : 0.75)) {
    adaptT = 0;
    if (DPR > effMax) { DPR = Math.max(effMax, DPR - 0.15); applySize(); }
    else if (frameEMA > 20 && DPR > 0.7) { DPR = Math.max(0.7, DPR - 0.15); applySize(); }
    else if (frameEMA < 12.5 && DPR < effMax) { DPR = Math.min(effMax, DPR + 0.1); applySize(); }
  }
  update(dt);
  render();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
