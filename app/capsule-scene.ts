import {
  BufferAttribute,
  CircleGeometry,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Shape,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";

/* Unidades: 100 px de la imagen original = 1. El origen es la unión de la cápsula. */
const FRAME_H = 7.01; // alto de la imagen original
const CENTER_Y = -0.115;
const MIN_W = 3.35; // ancho mínimo visible, para no cortar la H en pantallas estrechas
const FOV = 20;
const BEADS = 170;

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
const outCubic = (x: number) => 1 - (1 - x) ** 3;
const inOut = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/* Muelle amortiguado: se puede interrumpir en cualquier momento sin saltos. */
class Spring {
  v = 0;
  constructor(
    public x: number,
    private k: number,
    private c: number,
  ) {}
  step(target: number, dt: number) {
    this.v += (this.k * (target - this.x) - this.c * this.v) * dt;
    this.x += this.v * dt;
    return this.x;
  }
}

const GRAIN = /* glsl */ `
float grain(vec2 p){ return fract(sin(dot(floor(p), vec2(12.9898,78.233))) * 43758.5453) - .5; }`;

/* Degradado medido en la imagen original. */
const bgMaterial = () =>
  new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uRamp: {
        value: [
          "0c121f", "111928", "1a243b", "2c3a57", "4f607f", "7e8fa9",
          "adbbcb", "cbd5de", "dae2e3", "e1e3e4", "e3e4e4",
        ].map((h) => {
          const n = parseInt(h, 16);
          return new Vector3((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
        }),
      },
      uGlow: { value: 0 },
      uAspect: { value: 1 },
      uCenter: { value: 0.516 },
      uRadius: { value: 0.2 },
    },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 1., 1.); }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform vec3 uRamp[11];
      uniform float uGlow, uAspect, uCenter, uRadius;
      ${GRAIN}
      void main(){
        float d = abs(vUv.x - .5) * 2.;
        float t = (1. - vUv.y) * (1. - .3 * d * d) * 10.;
        vec3 c = uRamp[0];
        for (int i = 0; i < 10; i++) c = mix(c, uRamp[i + 1], smoothstep(0., 1., clamp(t - float(i), 0., 1.)) * .35 + clamp(t - float(i), 0., 1.) * .65);
        vec2 q = (vUv - vec2(.5, uCenter)) * vec2(uAspect, 1.) / uRadius;
        c += vec3(.62, .74, 1.) * exp(-dot(q, q)) * uGlow * .55;
        c += grain(gl_FragCoord.xy) * .022;
        gl_FragColor = vec4(c, 1.);
      }`,
  });

/* Negro satinado con contraluz arriba, como en la imagen. */
const shellMaterial = (shared: Record<string, { value: unknown }>) =>
  new ShaderMaterial({
    uniforms: shared as never,
    vertexShader: /* glsl */ `
      varying vec3 vN, vV, vW; varying float vDome;
      void main(){
        vDome = smoothstep(.9, 1.75, position.y);
        vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz;
        vec4 mv = viewMatrix * w; vV = -mv.xyz;
        vN = normalMatrix * normal; gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vN, vV, vW; varying float vDome;
      uniform vec3 uLight, uGap; uniform float uGlow, uFlash;
      ${GRAIN}
      void main(){
        vec3 N = normalize(vN), V = normalize(vV);
        float f = 1. - max(dot(N, V), 0.);
        float up = smoothstep(.12, .85, N.y) * vDome, down = smoothstep(-.1, -.9, N.y) * vDome;
        vec3 c = vec3(.011, .012, .016);
        c += vec3(.86, .87, .93) * smoothstep(.34, .88, f) * up * .95;
        c += vec3(.50, .54, .64) * pow(f, 7.) * .85;
        c += vec3(.42, .43, .46) * smoothstep(.25, 1., f) * down * .8;
        vec3 H = normalize(uLight + V);
        c += vec3(.55, .62, .78) * pow(max(dot(N, H), 0.), 22.) * .07;
        c += vec3(.8, .88, 1.) * pow(f, 2.2) * uFlash;
        vec3 L = uGap - vW; float r2 = dot(L, L);
        float lam = max(dot(normalize(N), normalize((viewMatrix * vec4(L, 0.)).xyz)) * .85 + .15, 0.);
        c += vec3(.70, .81, 1.) * lam / (1. + r2 * 3.4) * uGlow;
        c += grain(gl_FragCoord.xy) * .012;
        gl_FragColor = vec4(c, 1.);
      }`,
  });

/* Cada gránulo es una célula: pared oscura, cuerpo azul con fibras y núcleo claro irregular. */
const beadMaterial = (shared: Record<string, { value: unknown }>) =>
  new ShaderMaterial({
    uniforms: shared as never,
    vertexShader: /* glsl */ `
      attribute vec3 tint; attribute float seed;
      varying vec3 vN, vV, vT; varying float vS;
      void main(){
        /* Contorno algo irregular, distinto en cada una. */
        vec3 p = position * (1. + .09 * sin(position.x * 2.6 + seed) * sin(position.y * 2.9 + seed * 1.7));
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(p, 1.);
        vV = -mv.xyz; vT = tint; vS = seed;
        vN = normalMatrix * mat3(instanceMatrix) * normal; gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vN, vV, vT; varying float vS;
      void main(){
        vec3 N = normalize(vN), V = normalize(vV);
        float f = 1. - max(dot(N, V), 0.);
        vec2 p = N.xy; float q = length(p), aa = fwidth(q) + .02;
        vec2 o = p - .17 * vec2(cos(vS * 3.), sin(vS * 5.)); float ro = length(o), a = atan(o.y, o.x);
        float nuc = .27 + .022 * sin(a * floor(4. + mod(vS * 1.3, 4.)) + vS * 3.) + .028 * sin(a * 2. - vS * 2.) + .035 * sin(a + vS);
        float core = 1. - smoothstep(nuc - aa, nuc + aa, ro);
        float ring = 1. - smoothstep(nuc + .05, nuc + .17 + aa, ro);
        float fibre = pow(abs(sin(a * 11. + sin(ro * 9. + vS) * 1.2)), 5.) * smoothstep(nuc, .8, ro);
        float wall = smoothstep(.84 - aa, .97, q);
        float light = mix(.80, 1.10, smoothstep(-.8, .8, dot(N, normalize(vec3(-.35, .8, .5)))));
        vec3 c = mix(vT, vec3(.10, .30, .74), fibre * .32);
        c = mix(c, vec3(.03, .14, .50), ring * .95);
        c = mix(c, vec3(.95, .985, 1.), core);
        c = mix(c, vec3(.035, .16, .54), wall * .9) * light;
        c += pow(max(dot(N, normalize(normalize(vec3(-.45, .75, .6)) + V)), 0.), 70.) * .2;
        gl_FragColor = vec4(c, 1.);
      }`,
  });

/* Perfil de media cápsula: cúpula de radio r, y borde interior redondeado. */
function halfGeometry(r: number, length: number, corner: number) {
  const pts: Vector2[] = [new Vector2(0.0001, 0)];
  for (let i = 0; i <= 20; i++) {
    const a = (i / 20) * (Math.PI / 2);
    pts.push(new Vector2(r - corner + Math.sin(a) * corner, corner - Math.cos(a) * corner));
  }
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * (Math.PI / 2);
    pts.push(new Vector2(Math.max(Math.cos(a) * r, 0.0001), length - r + Math.sin(a) * r));
  }
  return new LatheGeometry(pts, 96);
}

/* Mitad izquierda de la H, con los huecos donde encajan las cápsulas. */
function barGeometry(side: 1 | -1) {
  const s = new Shape();
  s.moveTo(-1.33, 1.24);
  s.lineTo(-0.9, 1.24);
  s.lineTo(-0.9, 0.72);
  s.bezierCurveTo(-0.9, 0.24, -0.6, 0.03, -0.355, 0.03);
  s.lineTo(-0.3, 0.03);
  s.lineTo(-0.3, -0.03);
  s.lineTo(-0.395, -0.03);
  s.bezierCurveTo(-0.66, -0.03, -0.885, -0.25, -0.885, -0.53);
  s.lineTo(-0.885, -1.31);
  s.lineTo(-1.33, -1.31);
  s.closePath();
  const g = new ExtrudeGeometry(s, { depth: 0.36, bevelEnabled: false, curveSegments: 28 });
  g.translate(0, 0, -0.18);
  if (side === 1) g.rotateY(Math.PI);
  return g;
}

export type CapsuleHandle = {
  setHover: (on: boolean) => void;
  pulse: () => void;
  replay: () => void;
  dispose: () => void;
};

export function mountCapsule(
  canvas: HTMLCanvasElement,
  opts: { still?: boolean; onFirstFrame?: () => void } = {},
): CapsuleHandle {
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr);

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 1, 80);
  const bg = new Mesh(new PlaneGeometry(2, 2), bgMaterial());
  bg.frustumCulled = false;
  bg.renderOrder = -1;
  scene.add(bg);

  const shared = {
    uLight: { value: new Vector3(0.3, 0.5, 1).normalize() },
    uGap: { value: new Vector3() },
    uGlow: { value: 0 },
    uFlash: { value: 0 },
  };
  const shell = shellMaterial(shared);

  const root = new Group();
  scene.add(root);

  const topHalf = new Group();
  topHalf.add(new Mesh(halfGeometry(0.85, 2.46, 0.5), shell));
  const bottomHalf = new Group();
  const bottomMesh = new Mesh(halfGeometry(0.895, 2.53, 0.5), shell);
  bottomMesh.rotation.x = Math.PI;
  bottomHalf.add(bottomMesh);

  /* Bocas: negras con la cápsula cerrada, encendidas al abrirse. */
  const mouth = new MeshBasicMaterial({ color: 0x030304 });
  const neck = new Mesh(new CylinderGeometry(0.375, 0.375, 0.062, 64), mouth);
  neck.position.y = 0.031;
  bottomHalf.add(neck);
  const disc = new Mesh(new CircleGeometry(0.34, 64), mouth);
  disc.rotation.x = Math.PI / 2;
  disc.position.y = -0.004;
  topHalf.add(disc);
  root.add(topHalf, bottomHalf);

  const white = new MeshBasicMaterial({ color: 0xffffff });
  const edge = new MeshBasicMaterial({ color: 0xc3cedd });
  const barL = new Mesh(barGeometry(-1), [white, edge]);
  const barR = new Mesh(barGeometry(1), [white, edge]);
  root.add(barL, barR);

  /* Gránulos: células diminutas */
  const beadGeo = new SphereGeometry(1, 18, 14);
  const tints = ["#dcebfd", "#c2dcfb", "#a3cbfa", "#7db4f8", "#569bf2", "#b5d3fa"].map((h) => {
    const n = parseInt(h.slice(1), 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  });
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  const tint = new Float32Array(BEADS * 3);
  const seeds = new Float32Array(BEADS).map((_, i) => (i * 2.39996) % 6.283);
  const data = Array.from({ length: BEADS }, (_, i) => {
    tint.set(tints[Math.floor(rnd() * tints.length)], i * 3);
    return {
      a: rnd() * Math.PI * 2,
      r: 0.12 + 1.28 * Math.sqrt(rnd()),
      y: (rnd() + rnd() - 1) * 0.46,
      far: 2.2 + rnd() * 3.2,
      farY: (rnd() - 0.5) * 6.5,
      size: 0.034 + 0.038 * rnd() ** 1.6,
      w: 0.25 + rnd() * 0.35,
      lag: rnd(),
      ph: rnd() * 6.28,
    };
  });
  beadGeo.setAttribute("tint", new InstancedBufferAttribute(tint, 3) as BufferAttribute);
  beadGeo.setAttribute("seed", new InstancedBufferAttribute(seeds, 1) as BufferAttribute);
  const beads = new InstancedMesh(beadGeo, beadMaterial(shared), BEADS);
  beads.frustumCulled = false;
  root.add(beads);

  const open = new Spring(0, 62, 11.5);
  const rx = new Spring(0, 40, 11);
  const ry = new Spring(0, 40, 11);
  const pointer = { x: 0, y: 0, seen: false };
  const INTRO = 4.1;
  let t = opts.still ? INTRO + 1 : 0;
  let hover = false;
  let pulseLeft = 0;
  let closedAt = 0;
  let raf = 0;
  let last = 0;
  let slow = 0;
  let first = true;
  const m = new Matrix4();
  const black = new Color(0x030304);
  const lit = new Color(0xf4f8ff);

  function update(dt: number) {
    t += dt;
    const bgU = (bg.material as ShaderMaterial).uniforms;
    const still = !!opts.still;

    /* Entrada: gránulos (0–2.1 s), cierre (1.7–2.5 s), bloques de la H (2.35–3.3 s) */
    const arrive = outCubic(seg(t, 0, 1.9));
    const shut = inOut(seg(t, 1.65, 2.5));
    const gapIntro = 1 - shut;
    const bars = outCubic(seg(t, 2.35, 3.35));
    const intro = t < INTRO;

    pulseLeft = Math.max(0, pulseLeft - dt);
    const want = !intro && (hover || pulseLeft > 0) ? 1 : 0;
    const o = still ? 0 : open.step(want, dt);
    const gap = Math.max(0, mix(0, 0.62, gapIntro) + o * 0.5);
    const glow = clamp(Math.max(gapIntro * seg(t, 0.15, 1.1), o), 0, 1.15);

    if (shut >= 1 && !closedAt) closedAt = t;
    const since = closedAt ? t - closedAt : 9;
    const kick = still ? 0 : Math.exp(-since * 7) * Math.sin(since * 26) * 0.045;

    const idle = still ? 0 : seg(t, 2.6, 4.4);
    const k = 1 - arrive;
    topHalf.position.set(-1.5 * k, 0.03 + gap + 3.4 * k - kick, 1.2 * k);
    topHalf.rotation.set(-0.3 * clamp(gap * 1.6) - 0.5 * k, 0, 1.15 * k + 0.1 * gapIntro);
    bottomHalf.position.set(1.5 * k, -0.03 - gap - 3.4 * k + kick, 1.2 * k);
    bottomHalf.rotation.set(0.3 * clamp(gap * 1.6) + 0.5 * k, 0, 1.15 * k + 0.1 * gapIntro);

    const spread = (1 - bars) * 3.6 + Math.max(0, o) * 0.24;
    barL.position.x = -spread;
    barR.position.x = spread;
    barL.visible = barR.visible = bars > 0.001;

    /* Balanceo propio; el cursor lo sustituye cuando existe. */
    const swayY = pointer.seen ? pointer.x * 0.34 : Math.sin(t * 0.7) * 0.17;
    const swayX = pointer.seen ? pointer.y * 0.16 : Math.sin(t * 0.53 + 1) * 0.06;
    root.rotation.y = ry.step(swayY * idle, dt);
    root.rotation.x = rx.step(swayX * idle, dt);
    root.position.y = Math.sin(t * 1.1) * 0.035 * idle;
    shared.uLight.value
      .set(pointer.seen ? pointer.x * 1.6 : still ? 1.5 : Math.sin(t * 0.6) * 1.5, pointer.seen ? -pointer.y * 1.1 + 0.3 : 0.45, 1)
      .normalize();

    shared.uGlow.value = glow * 0.95;
    shared.uFlash.value = still ? 0 : Math.exp(-since * 4.5) * (closedAt ? 0.55 : 0);
    shared.uGap.value.set(0, root.position.y, 0.35);
    bgU.uGlow.value = glow * 0.55;
    mouth.color.copy(black).lerp(lit, clamp(glow * 1.3));

    const out = Math.max(0, o);
    for (let i = 0; i < BEADS; i++) {
      const b = data[i];
      let r: number, y: number, a: number, sc: number;
      if (intro) {
        const into = inOut(seg(t, 0.35 + b.lag * 0.75, 1.35 + b.lag * 0.8));
        a = b.a + into * 3.4 + t * b.w;
        r = mix(b.far, 0.04, into);
        y = mix(b.farY, 0, into);
        sc = seg(t, 0, 0.5) * (1 - seg(into, 0.9, 1)) * 1.15;
      } else {
        const e = outCubic(clamp(out * 1.5 - b.lag * 0.5));
        a = b.a + t * b.w + (1 - e) * 1.8;
        r = b.r * e;
        y = (b.y + Math.sin(t * 0.9 + b.ph) * 0.05) * e;
        sc = clamp(e * 1.6);
      }
      const z = b.size * sc;
      m.makeScale(z, z, z).setPosition(Math.cos(a) * r, y, Math.sin(a) * r * 0.9);
      beads.setMatrixAt(i, m);
    }
    beads.instanceMatrix.needsUpdate = true;
    beads.visible = intro || out > 0.004;
  }

  function resize() {
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    renderer.setSize(w, h, false);
    const aspect = w / h;
    const viewH = Math.max(FRAME_H, MIN_W / aspect);
    camera.aspect = aspect;
    camera.position.set(0, CENTER_Y, viewH / 2 / Math.tan((FOV * Math.PI) / 360));
    camera.updateProjectionMatrix();
    const u = (bg.material as ShaderMaterial).uniforms;
    u.uAspect.value = aspect;
    u.uCenter.value = 0.5 - CENTER_Y / viewH;
    u.uRadius.value = 1.5 / viewH;
    if (opts.still) draw(0);
  }

  function draw(dt: number) {
    update(dt);
    renderer.render(scene, camera);
    if (first) {
      first = false;
      opts.onFirstFrame?.();
    }
  }

  function frame(now: number) {
    raf = requestAnimationFrame(frame);
    const real = last ? (now - last) / 1000 : 1 / 60;
    last = now;
    /* Pasos cortos para que los muelles no se disparen si un fotograma se retrasa. */
    const dt = Math.min(real, 1 / 20);
    draw(Math.min(dt, 1 / 30));
    if (dt > 1 / 30) update(dt - 1 / 30);
    /* En equipos lentos baja la resolución antes que la fluidez. */
    slow = real > 0.024 && real < 0.5 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 40 && dpr > 1) {
      dpr = Math.max(1, dpr - 0.5);
      renderer.setPixelRatio(dpr);
      resize();
      slow = 0;
    }
  }

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    pointer.seen = true;
    pointer.x = clamp((e.clientX / window.innerWidth) * 2 - 1, -1, 1);
    pointer.y = clamp((e.clientY / window.innerHeight) * 2 - 1, -1, 1);
  };
  const onLeave = () => (pointer.seen = false);

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();
  if (!opts.still) {
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    raf = requestAnimationFrame(frame);
  }

  return {
    setHover: (on) => (hover = on),
    pulse: () => (pulseLeft = pulseLeft > 0 ? 0 : 3.2),
    replay: () => {
      t = 0;
      closedAt = 0;
      pulseLeft = 0;
      hover = false;
    },
    dispose: () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      scene.traverse((n) => {
        if (n instanceof Mesh) {
          n.geometry.dispose();
          for (const x of Array.isArray(n.material) ? n.material : [n.material]) x.dispose();
        }
      });
      renderer.dispose();
    },
  };
}
