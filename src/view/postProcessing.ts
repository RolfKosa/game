import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { QualityPreset } from './api';

export const QUALITY_STORAGE_KEY = 'scarpline_quality';

export function parseQualityPreset(raw: string | null | undefined): QualityPreset | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === 'aaa' || norm === 'high' || norm === 'hoch' || norm === 'ultra') return 'AAA';
  if (norm === 'standard' || norm === 'medium' || norm === 'med') return 'STANDARD';
  if (norm === 'kompakt' || norm === 'compact' || norm === 'low' || norm === 'fast') return 'KOMPAKT';
  return null;
}

/**
 * Detects the best initial rendering quality tier:
 * 1. Explicit URL param `?quality=aaa|standard|kompakt`
 * 2. Persisted `localStorage.getItem('scarpline_quality')`
 * 3. GPU renderer probe via `WEBGL_debug_renderer_info` (auto-KOMPAKT on SwiftShader / software GL)
 */
export function detectDefaultQualityPreset(
  gl: WebGLRenderingContext | WebGL2RenderingContext | null
): QualityPreset {
  try {
    const params = new URLSearchParams(window.location.search);
    const urlPreset = parseQualityPreset(params.get('quality'));
    if (urlPreset) return urlPreset;
  } catch {
    // ignore invalid location.search in sandboxed frames
  }

  try {
    const saved = parseQualityPreset(window.localStorage.getItem(QUALITY_STORAGE_KEY));
    if (saved) return saved;
  } catch {
    // ignore storage access errors in strict CSP iframes
  }

  if (!gl) return 'KOMPAKT';

  let rendererStr = '';
  try {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      rendererStr = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
    }
    if (!rendererStr) {
      rendererStr = String(gl.getParameter(gl.RENDERER) || '');
    }
  } catch {
    rendererStr = '';
  }

  if (/swiftshader|llvmpipe|software|mesa offscreen|angle.*swiftshader|microsoft basic render/i.test(rendererStr)) {
    return 'KOMPAKT';
  }
  if (/intel/i.test(rendererStr) && !/\barc\b/i.test(rendererStr)) {
    return 'STANDARD';
  }
  return 'AAA';
}

function isTransparentNonAlphaTestMesh(obj: THREE.Object3D): boolean {
  if (!(obj instanceof THREE.Mesh)) return false;
  const mat = obj.material;
  if (!mat) return false;
  if (Array.isArray(mat)) {
    return mat.length > 0 && mat.every((m) => m.transparent && !(m.alphaTest > 0));
  }
  return mat.transparent && !(mat.alphaTest > 0);
}

/**
 * Half-resolution GTAOPass with strict non-occluder filtering:
 * Hides Sprite, Points, Line, `userData.noAO === true`, and transparent non-alphaTest meshes
 * during the internal MeshNormalMaterial GBuffer pass so smoke, fire, tracers, decals,
 * sky dome, and tactical overlays never stamp solid black AO boxes into the scene.
 */
class FilteredGTAOPass extends GTAOPass {
  private readonly resolutionScale: number;
  private readonly hiddenObjects: THREE.Object3D[] = [];

  constructor(
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
    resolutionScale = 0.5
  ) {
    const scaledW = Math.max(1, Math.floor(width * resolutionScale));
    const scaledH = Math.max(1, Math.floor(height * resolutionScale));
    super(scene, camera, scaledW, scaledH);
    this.resolutionScale = resolutionScale;
  }

  public override setSize(width: number, height: number): void {
    const scaledW = Math.max(1, Math.floor(width * this.resolutionScale));
    const scaledH = Math.max(1, Math.floor(height * this.resolutionScale));
    super.setSize(scaledW, scaledH);
  }

  private hideNonOccluders(): void {
    this.hiddenObjects.length = 0;
    const hideStack: THREE.Object3D[] = [this.scene];

    while (hideStack.length > 0) {
      const obj = hideStack.pop()!;
      if (!obj.visible) continue;

      if (
        obj.userData?.noAO === true ||
        obj instanceof THREE.Sprite ||
        obj instanceof THREE.Points ||
        obj instanceof THREE.Line ||
        isTransparentNonAlphaTestMesh(obj)
      ) {
        obj.visible = false;
        this.hiddenObjects.push(obj);
        // Subtree is skipped while parent is hidden
        continue;
      }

      const kids = obj.children;
      for (let i = 0; i < kids.length; i++) {
        hideStack.push(kids[i]);
      }
    }
  }

  private restoreNonOccluders(): void {
    for (let i = 0; i < this.hiddenObjects.length; i++) {
      this.hiddenObjects[i].visible = true;
    }
    this.hiddenObjects.length = 0;
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean
  ): void {
    this.hideNonOccluders();
    try {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    } finally {
      this.restoreNonOccluders();
    }
  }
}

/**
 * Single-pass linear-HDR atmospheric finishing shader (runs right before OutputPass):
 * - Physical distance + world-height aerial haze matching sky horizon (only beyond foreground!)
 * - Subtle sun-aligned forward aerial in-scattering along far ridge/horizon
 * - Restrained micro-contrast sharpening on linear luma
 * - Tactical warm-highlight / cool-shadow split-tone
 * - Optical vignette
 */
const CinematicGradeShader = {
  name: 'CinematicGradeShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    uHasDepth: { value: 0.0 },
    uIsFpv: { value: 0.0 },
    uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    uCameraProjectionInverse: { value: new THREE.Matrix4() },
    uCameraWorldMatrix: { value: new THREE.Matrix4() },
    uCameraPos: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0.75, 0.44, 0.49) },
    uHorizonColor: { value: new THREE.Color(0x96a8b6) },
    uSunHazeColor: { value: new THREE.Color(0xffdeb0) },
    uSharpenAmount: { value: 0.11 },
    uVignetteAmount: { value: 0.17 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform float uHasDepth;
    uniform float uIsFpv;
    uniform vec2 uTexelSize;
    uniform mat4 uCameraProjectionInverse;
    uniform mat4 uCameraWorldMatrix;
    uniform vec3 uCameraPos;
    uniform vec3 uSunDir;
    uniform vec3 uHorizonColor;
    uniform vec3 uSunHazeColor;
    uniform float uSharpenAmount;
    uniform float uVignetteAmount;
    varying vec2 vUv;

    float calcLuma(vec3 c) {
      return dot(c, vec3(0.2126, 0.7152, 0.0722));
    }

    void main() {
      vec4 baseSample = texture2D(tDiffuse, vUv);
      vec3 col = max(baseSample.rgb, vec3(0.0));

      // 1. Subtle 4-tap luma micro-contrast sharpening (keeps architectural masonry & armor crisp)
      if (uSharpenAmount > 0.001) {
        vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, uTexelSize.y)).rgb;
        vec3 s = texture2D(tDiffuse, vUv - vec2(0.0, uTexelSize.y)).rgb;
        vec3 e = texture2D(tDiffuse, vUv + vec2(uTexelSize.x, 0.0)).rgb;
        vec3 w = texture2D(tDiffuse, vUv - vec2(uTexelSize.x, 0.0)).rgb;
        vec3 avg = (n + s + e + w) * 0.25;
        float detail = clamp(calcLuma(col - avg), -0.14, 0.14);
        col = max(col + col * (detail * uSharpenAmount * 2.2), vec3(0.0));
      }

      // 2. Depth + world-height atmospheric aerial perspective (starts BEYOND foreground units)
      if (uHasDepth > 0.5) {
        float depth = texture2D(tDepth, vUv).r;
        if (depth < 0.9998) {
          vec4 ndc = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
          vec4 viewPos = uCameraProjectionInverse * ndc;
          viewPos /= max(abs(viewPos.w), 0.0001);
          vec3 worldPos = (uCameraWorldMatrix * viewPos).xyz;
          vec3 toFrag = worldPos - uCameraPos;
          float dist = length(toFrag);
          vec3 viewDir = toFrag / max(dist, 0.001);

          // Keep entire default tactical viewport (incl. upper corners) 100% crisp; subtle haze only on distant horizons
          float distFactor = smoothstep(205.0, 475.0, dist);
          float heightAtten = exp(-max(0.0, worldPos.y - 1.5) * 0.036);
          float haze = clamp(distFactor * (0.55 + 0.45 * heightAtten) * 0.26, 0.0, 0.28);

          float sunScatter = pow(max(dot(viewDir, normalize(uSunDir)), 0.0), 5.0);
          vec3 hazeCol = mix(uHorizonColor, uSunHazeColor, sunScatter * 0.38);
          col = mix(col, hazeCol, haze);
        }
      } else if (uIsFpv < 0.5) {
        // Lightweight top-horizon atmospheric mist cue when GTAO depth is unavailable (STANDARD)
        float topMist = smoothstep(0.78, 1.0, vUv.y) * 0.045;
        col = mix(col, uHorizonColor, topMist);
      }

      // 3. Restrained tactical filmic split-tone (cool slate shadows, subtle golden sunlit peaks)
      float luma = calcLuma(col);
      float shadowW = 1.0 - smoothstep(0.02, 0.28, luma);
      float hiW = smoothstep(0.32, 1.05, luma);
      vec3 shadowTint = vec3(0.93, 0.97, 1.05);
      vec3 hiTint = vec3(1.035, 1.005, 0.955);
      col *= mix(vec3(1.0), shadowTint, shadowW * 0.32);
      col *= mix(vec3(1.0), hiTint, hiW * 0.28);

      // Gentle midtone contrast S-curve in linear HDR without crushing shadow detail
      float midBoost = mix(0.985, 1.03, smoothstep(0.08, 0.65, luma));
      col *= midBoost;

      // 4. Subtle optical vignette framing the battlefield
      vec2 centered = (vUv - 0.5) * vec2(1.18, 1.0);
      float vig = smoothstep(0.46, 1.18, length(centered));
      col *= (1.0 - vig * uVignetteAmount);

      gl_FragColor = vec4(col, baseSample.a);
    }
  `,
};

export class PostProcessingPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private camera: THREE.Camera;
  private preset: QualityPreset;

  private width: number;
  private height: number;
  private baseDpr: number;

  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private gtaoPass: FilteredGTAOPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private gradePass: ShaderPass | null = null;
  private outputPass: OutputPass | null = null;

  private readonly sunDir = new THREE.Vector3(0.75, 0.44, 0.49);
  private readonly horizonColor = new THREE.Color(0x96a8b6);

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
    preset: QualityPreset
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.baseDpr = Math.max(1, window.devicePixelRatio || 1);
    this.preset = preset;

    this.rebuild();
  }

  public getPreset(): QualityPreset {
    return this.preset;
  }

  public getEffectivePixelRatio(): number {
    if (this.preset === 'KOMPAKT') return 1;
    if (this.preset === 'STANDARD') return Math.min(this.baseDpr, 1.5);
    return Math.min(this.baseDpr, 1.75);
  }

  public setAtmosphere(sunDir: THREE.Vector3, horizonColor: THREE.Color): void {
    this.sunDir.copy(sunDir).normalize();
    this.horizonColor.copy(horizonColor);
    if (this.gradePass) {
      (this.gradePass.uniforms.uSunDir.value as THREE.Vector3).copy(this.sunDir);
      (this.gradePass.uniforms.uHorizonColor.value as THREE.Color).copy(this.horizonColor);
    }
  }

  public setPreset(preset: QualityPreset): void {
    if (this.preset === preset && (preset === 'KOMPAKT' || this.composer !== null)) {
      return;
    }
    this.preset = preset;
    this.rebuild();
  }

  public resize(width: number, height: number, dpr = window.devicePixelRatio || 1): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.baseDpr = Math.max(1, dpr);

    const effDpr = this.getEffectivePixelRatio();
    this.renderer.setPixelRatio(effDpr);
    this.renderer.setSize(this.width, this.height, false);

    if (this.composer) {
      this.composer.setPixelRatio(effDpr);
      this.composer.setSize(this.width, this.height);
    }
    if (this.gradePass) {
      const pw = Math.max(1, this.width * effDpr);
      const ph = Math.max(1, this.height * effDpr);
      (this.gradePass.uniforms.uTexelSize.value as THREE.Vector2).set(1 / pw, 1 / ph);
    }
  }

  private disposeComposer(): void {
    this.gtaoPass?.dispose();
    this.bloomPass?.dispose();
    this.gradePass?.dispose();
    this.outputPass?.dispose();
    this.composer?.dispose();

    this.gtaoPass = null;
    this.bloomPass = null;
    this.gradePass = null;
    this.outputPass = null;
    this.renderPass = null;
    this.composer = null;
  }

  private rebuild(): void {
    this.disposeComposer();

    const effDpr = this.getEffectivePixelRatio();
    this.renderer.setPixelRatio(effDpr);
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = this.preset === 'KOMPAKT' ? 1.08 : 1.06;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    if (this.preset === 'KOMPAKT') {
      // Direct single-pass hardware/SwiftShader render (zero composer overhead for headless E2E)
      return;
    }

    const pw = Math.max(1, Math.floor(this.width * effDpr));
    const ph = Math.max(1, Math.floor(this.height * effDpr));
    const isWebGL2 = this.renderer.capabilities.isWebGL2;
    const samples = this.preset === 'AAA' && isWebGL2 ? 2 : 0;

    const rt = new THREE.WebGLRenderTarget(pw, ph, {
      type: THREE.HalfFloatType,
      samples,
    });
    rt.texture.name = 'ScarplineComposer.hdr';

    const composer = new EffectComposer(this.renderer, rt);
    // Normalize composer logical width/height & dpr before adding passes
    composer.setPixelRatio(effDpr);
    composer.setSize(this.width, this.height);

    const renderPass = new RenderPass(this.scene, this.camera);
    composer.addPass(renderPass);
    this.renderPass = renderPass;

    if (this.preset === 'AAA') {
      const gtaoPass = new FilteredGTAOPass(this.scene, this.camera, pw, ph, 0.5);
      gtaoPass.output = GTAOPass.OUTPUT.Default;
      gtaoPass.blendIntensity = 0.78;
      gtaoPass.updateGtaoMaterial({
        radius: 1.6,
        distanceExponent: 1.8,
        thickness: 1.2,
        scale: 1.05,
        samples: 10,
      });
      gtaoPass.updatePdMaterial({
        lumaPhi: 10,
        depthPhi: 2,
        normalPhi: 3,
        radius: 6,
        samples: 8,
      });
      composer.addPass(gtaoPass);
      this.gtaoPass = gtaoPass;
    }

    const bloomStrength = this.preset === 'AAA' ? 0.3 : 0.24;
    const bloomRadius = this.preset === 'AAA' ? 0.45 : 0.4;
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(pw, ph), bloomStrength, bloomRadius, 1.05);
    composer.addPass(bloomPass);
    this.bloomPass = bloomPass;

    const gradePass = new ShaderPass(CinematicGradeShader);
    (gradePass.uniforms.uTexelSize.value as THREE.Vector2).set(1 / pw, 1 / ph);
    (gradePass.uniforms.uSunDir.value as THREE.Vector3).copy(this.sunDir);
    (gradePass.uniforms.uHorizonColor.value as THREE.Color).copy(this.horizonColor);
    gradePass.uniforms.uSharpenAmount.value = this.preset === 'AAA' ? 0.11 : 0.08;
    gradePass.uniforms.uVignetteAmount.value = this.preset === 'AAA' ? 0.17 : 0.14;
    composer.addPass(gradePass);
    this.gradePass = gradePass;

    const outputPass = new OutputPass();
    composer.addPass(outputPass);
    this.outputPass = outputPass;

    this.composer = composer;
  }

  public render(camera: THREE.Camera, fpvActive: boolean): void {
    this.camera = camera;

    if (!this.composer || this.preset === 'KOMPAKT') {
      this.renderer.render(this.scene, camera);
      return;
    }

    if (this.renderPass) {
      this.renderPass.camera = camera;
    }
    if (this.gtaoPass) {
      this.gtaoPass.camera = camera;
      // Disable GTAO during fast FPV flight to avoid camera-matrix/near-plane artifacts & maximize frame rate
      this.gtaoPass.enabled = !fpvActive;
    }
    if (this.gradePass) {
      const useDepth = Boolean(this.gtaoPass && this.gtaoPass.enabled && this.gtaoPass.depthTexture);
      this.gradePass.uniforms.uHasDepth.value = useDepth ? 1.0 : 0.0;
      this.gradePass.uniforms.uIsFpv.value = fpvActive ? 1.0 : 0.0;
      if (useDepth && this.gtaoPass) {
        this.gradePass.uniforms.tDepth.value = this.gtaoPass.depthTexture;
        (this.gradePass.uniforms.uCameraProjectionInverse.value as THREE.Matrix4).copy(
          camera.projectionMatrixInverse
        );
        (this.gradePass.uniforms.uCameraWorldMatrix.value as THREE.Matrix4).copy(camera.matrixWorld);
        (this.gradePass.uniforms.uCameraPos.value as THREE.Vector3).copy(camera.position);
      }
    }

    this.composer.render();
  }

  public dispose(): void {
    this.disposeComposer();
  }
}
