import * as THREE from 'three';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { denoise } from 'three/examples/jsm/tsl/display/DenoiseNode.js';
import { smaa } from 'three/examples/jsm/tsl/display/SMAANode.js';
import {
  float,
  luminance,
  max,
  mix,
  mrt,
  normalView,
  output,
  pass,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  type ShaderNodeObject,
} from 'three/tsl';
import { PostProcessing, type Node, type TextureNode, type WebGPURenderer } from 'three/webgpu';
import type { QualityPreset } from './api';

export const QUALITY_STORAGE_KEY = 'scarpline_quality';

// Unified late-afternoon aerial haze constants shared with scene.ts
export const HAZE_COLOR_HEX = 0xaeb9be;
export const HAZE_FOG_NEAR = 230;
export const HAZE_FOG_FAR = 880;
export const HAZE_FOG_DENSITY = 0.00058;
export const HAZE_START = 230;
export const HAZE_END = 880;
export const HAZE_HEIGHT_FALLOFF = 0.032;

const MAX_DPR_BY_PRESET: Record<QualityPreset, number> = {
  AAA: 1.5,
  STANDARD: 1.25,
  KOMPAKT: 1.0,
};

const MAX_PIXELS_BY_PRESET: Record<QualityPreset, number> = {
  AAA: 2_800_000,
  STANDARD: 2_000_000,
  KOMPAKT: 1_200_000,
};

export function parseQualityPreset(raw: string | null | undefined): QualityPreset | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === 'aaa' || norm === 'high' || norm === 'hoch' || norm === 'ultra') return 'AAA';
  if (norm === 'standard' || norm === 'medium' || norm === 'med') return 'STANDARD';
  if (norm === 'kompakt' || norm === 'compact' || norm === 'low' || norm === 'fast') return 'KOMPAKT';
  return null;
}

/**
 * Computes capped DPR keeping total rendered pixels within preset budget on Retina/5K displays.
 */
export function computeCappedPixelRatio(
  width: number,
  height: number,
  baseDpr: number,
  preset: QualityPreset
): number {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const maxDpr = MAX_DPR_BY_PRESET[preset];
  const maxPixels = MAX_PIXELS_BY_PRESET[preset];
  const dprCapped = Math.min(Math.max(1, baseDpr), maxDpr);
  const pixelBudgetDpr = Math.sqrt(maxPixels / (safeW * safeH));
  return Math.max(0.5, Math.min(dprCapped, pixelBudgetDpr));
}

function isSoftwareGpuName(name: string): boolean {
  return /swiftshader|llvmpipe|software|mesa offscreen|angle.*swiftshader|microsoft basic render/i.test(name);
}

function extractRendererLabel(probe: WebGLRenderingContext | WebGL2RenderingContext | WebGPURenderer | null): string {
  if (!probe) return '';

  // WebGPURenderer path (inspect WebGPU adapterInfo or underlying WebGL2 fallback context)
  if ('backend' in probe && probe.backend && typeof probe.backend === 'object') {
    const backend = probe.backend as {
      isWebGPUBackend?: boolean;
      device?: { adapterInfo?: { description?: string; vendor?: string; architecture?: string } };
      gl?: WebGLRenderingContext | WebGL2RenderingContext;
    };
    const info = backend.device?.adapterInfo;
    if (info) {
      const label = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ').trim();
      if (label) return label;
    }
    if (backend.gl) {
      return extractRendererLabel(backend.gl);
    }
    if (typeof probe.getContext === 'function') {
      try {
        const ctx = probe.getContext() as unknown as WebGLRenderingContext | WebGL2RenderingContext | null;
        if (ctx && typeof ctx.getParameter === 'function') {
          return extractRendererLabel(ctx);
        }
      } catch {
        // ignore WebGPU non-GL context
      }
    }
    return '';
  }

  // WebGL / WebGL2 context path
  const gl = probe as WebGLRenderingContext | WebGL2RenderingContext;
  if (typeof gl.getParameter !== 'function') return '';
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
  return rendererStr;
}

/**
 * Detects the best initial rendering quality tier:
 * 1. Explicit URL param `?quality=aaa|standard|kompakt`
 * 2. Persisted `localStorage.getItem('scarpline_quality')`
 * 3. GPU renderer probe via WebGPU adapterInfo or WebGL2 debug renderer info
 */
export function detectDefaultQualityPreset(
  probe: WebGLRenderingContext | WebGL2RenderingContext | WebGPURenderer | null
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

  if (!probe) return 'KOMPAKT';

  const rendererStr = extractRendererLabel(probe);
  if (rendererStr && isSoftwareGpuName(rendererStr)) {
    return 'KOMPAKT';
  }
  if (/intel/i.test(rendererStr) && !/\barc\b/i.test(rendererStr)) {
    return 'STANDARD';
  }
  return 'AAA';
}

interface DisposableNode {
  dispose?: () => void;
}

/**
 * Single-pass MRT WebGPU/TSL post-processing pipeline (`PostProcessing` in three@0.180.0):
 * - AAA: MRT (color + normal + depth in 1 geometry pass) -> half-res GTAO + Denoise -> subtle Bloom -> SMAA -> late-afternoon grade + vignette
 * - STANDARD: Single scenePass -> SMAA -> late-afternoon grade + vignette (NO GTAO, NO Bloom)
 * - KOMPAKT: Single scenePass -> lightweight late-afternoon grade (NO GTAO, NO Bloom, NO SMAA)
 *
 * Unified distance fog is handled via native `scene.fog = new THREE.FogExp2(...)` so terrain,
 * vegetation, vehicles, billboards, smoke, and outer vista hills always match identically.
 */
export class PostProcessingPipeline {
  private readonly renderer: WebGPURenderer;
  private readonly scene: THREE.Scene;
  private camera: THREE.Camera;
  private preset: QualityPreset;

  private width: number;
  private height: number;
  private baseDpr: number;

  private postProcessing: PostProcessing | null = null;
  private scenePass: DisposableNode | null = null;
  private aoNode: DisposableNode | null = null;
  private bloomNode: DisposableNode | null = null;
  private smaaNode: DisposableNode | null = null;

  private mrtFailed = false;
  private pipelineFailed = false;

  private readonly uHorizonColor = uniform(new THREE.Color(HAZE_COLOR_HEX));
  private readonly uSunHazeColor = uniform(new THREE.Color(0xffdfb2));
  private readonly uSunDir = uniform(new THREE.Vector3(0.75, 0.44, 0.49));
  private readonly deferredDisposals = new Set<{ timer: ReturnType<typeof setTimeout>; fn: () => void }>();

  constructor(
    renderer: WebGPURenderer,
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
    return computeCappedPixelRatio(this.width, this.height, this.baseDpr, this.preset);
  }

  public setAtmosphere(sunDir: THREE.Vector3, horizonColor: THREE.Color): void {
    this.uSunDir.value.copy(sunDir).normalize();
    this.uHorizonColor.value.copy(horizonColor);
  }

  public setPreset(preset: QualityPreset): void {
    if (this.preset === preset && this.postProcessing !== null) {
      return;
    }
    this.preset = preset;
    this.pipelineFailed = false;
    this.rebuild();
  }

  public resize(width: number, height: number, dpr = window.devicePixelRatio || 1): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.baseDpr = Math.max(1, dpr);

    const effDpr = this.getEffectivePixelRatio();
    this.renderer.setPixelRatio(effDpr);
    this.renderer.setSize(this.width, this.height, false);
  }

  private disposePipeline(immediate = false): void {
    const smaa = this.smaaNode;
    const bloom = this.bloomNode;
    const ao = this.aoNode;
    const scenePass = this.scenePass;
    const pp = this.postProcessing;

    this.smaaNode = null;
    this.bloomNode = null;
    this.aoNode = null;
    this.scenePass = null;
    this.postProcessing = null;

    if (!smaa && !bloom && !ao && !scenePass && !pp) return;

    const cleanup = (): void => {
      try { smaa?.dispose?.(); } catch { /* ignore */ }
      try { bloom?.dispose?.(); } catch { /* ignore */ }
      try { ao?.dispose?.(); } catch { /* ignore */ }
      try { scenePass?.dispose?.(); } catch { /* ignore */ }
      try { pp?.dispose(); } catch { /* ignore */ }
    };

    if (immediate) {
      cleanup();
      return;
    }

    const entry = {
      timer: setTimeout(() => {
        this.deferredDisposals.delete(entry);
        cleanup();
      }, 2000),
      fn: cleanup,
    };
    this.deferredDisposals.add(entry);
  }

  private buildCompositeGrade(
    colorNode: ShaderNodeObject<Node> | ShaderNodeObject<TextureNode> | ReturnType<typeof vec4>,
    vignetteAmount: number,
    mistAmount: number,
    contrastBoost: number
  ): ShaderNodeObject<Node> {
    const src = colorNode as ShaderNodeObject<Node>;
    const col = max(src.rgb, vec3(0.0));
    const luma = luminance(col);

    // Subtle late-afternoon AgX pre-grade: cool slate shadows, warm golden highlights
    const shadowW = float(1.0).sub(smoothstep(float(0.02), float(0.28), luma));
    const hiW = smoothstep(float(0.32), float(1.05), luma);
    const toned = col
      .mul(mix(vec3(1.0), vec3(0.94, 0.975, 1.045), shadowW.mul(float(0.28))))
      .mul(mix(vec3(1.0), vec3(1.045, 1.008, 0.945), hiW.mul(float(0.28))));

    // Gentle midtone contrast curve without crushing shadow detail
    const midScale = mix(float(0.985), float(contrastBoost), smoothstep(float(0.08), float(0.65), luma));
    let graded: ShaderNodeObject<Node> = toned.mul(midScale);

    // Subtle upper-horizon warm valley mist accent (main distance fog comes from scene.fog)
    const uvCoord = uv();
    if (mistAmount > 0.001) {
      const topBand = smoothstep(float(0.76), float(1.0), uvCoord.y).mul(float(mistAmount));
      const mistColor = mix(this.uHorizonColor, this.uSunHazeColor, float(0.28));
      graded = mix(graded, mistColor, topBand);
    }

    // Light optical vignette framing the battlefield
    if (vignetteAmount > 0.001) {
      const centered = uvCoord.sub(vec2(0.5)).mul(vec2(1.16, 1.0));
      const vig = smoothstep(float(0.48), float(1.22), centered.length());
      graded = graded.mul(float(1.0).sub(vig.mul(float(vignetteAmount))));
    }

    return vec4(max(graded, vec3(0.0)), src.a);
  }

  private rebuild(): void {
    this.disposePipeline();

    const effDpr = this.getEffectivePixelRatio();
    this.renderer.setPixelRatio(effDpr);
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = this.preset === 'KOMPAKT' ? 1.04 : 1.02;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    if (this.pipelineFailed) {
      return;
    }

    try {
      const postProcessing = new PostProcessing(this.renderer);
      postProcessing.outputColorTransform = true;

      const scenePass = pass(this.scene, this.camera);
      this.scenePass = scenePass as unknown as DisposableNode;

      if (this.preset === 'AAA' && !this.mrtFailed) {
        // Single-pass MRT: color + normal + depth in 1 geometry pass
        scenePass.setMRT(
          mrt({
            output,
            normal: normalView,
          })
        );

        const sceneColor = scenePass.getTextureNode('output');
        const sceneNormal = scenePass.getTextureNode('normal');
        const sceneDepth = scenePass.getTextureNode('depth');

        const aoPass = ao(sceneDepth, sceneNormal, this.camera);
        aoPass.resolutionScale = 0.5;
        aoPass.samples.value = 8;
        aoPass.radius.value = 1.4;
        aoPass.distanceExponent.value = 1.65;
        aoPass.distanceFallOff.value = 0.85;
        aoPass.thickness.value = 1.0;
        aoPass.scale.value = 0.9;
        this.aoNode = aoPass as unknown as DisposableNode;

        const denoisedAo = denoise(aoPass.getTextureNode(), sceneDepth, sceneNormal, this.camera);
        denoisedAo.lumaPhi.value = 8;
        denoisedAo.depthPhi.value = 2.0;
        denoisedAo.normalPhi.value = 3.0;
        denoisedAo.radius.value = 4;

        const aoFactor = mix(float(1.0), denoisedAo.r.clamp(float(0.0), float(1.0)), float(0.6));
        const aoApplied = vec4(sceneColor.rgb.mul(aoFactor), sceneColor.a);

        // Subtle selective HDR bloom (strength 0.22, radius 0.38, threshold 1.15)
        const bloomPass = bloom(sceneColor, 0.22, 0.38, 1.15);
        this.bloomNode = bloomPass as unknown as DisposableNode;
        const withBloom = vec4(aoApplied.rgb.add(bloomPass.rgb), sceneColor.a);

        const aaNode = smaa(withBloom);
        this.smaaNode = aaNode as unknown as DisposableNode;

        postProcessing.outputNode = this.buildCompositeGrade(aaNode, 0.14, 0.025, 1.035);
      } else if (this.preset === 'STANDARD' || (this.preset === 'AAA' && this.mrtFailed)) {
        const sceneColor = scenePass.getTextureNode('output');
        const aaNode = smaa(sceneColor);
        this.smaaNode = aaNode as unknown as DisposableNode;
        postProcessing.outputNode = this.buildCompositeGrade(aaNode, 0.12, 0.022, 1.03);
      } else {
        // KOMPAKT: direct scenePass + lightweight late-afternoon grade (no AO, no bloom, no SMAA)
        const sceneColor = scenePass.getTextureNode('output');
        postProcessing.outputNode = this.buildCompositeGrade(sceneColor, 0.08, 0.0, 1.02);
      }

      postProcessing.needsUpdate = true;
      this.postProcessing = postProcessing;
    } catch (err) {
      console.warn('[PostProcessingPipeline] Failed to construct TSL pipeline, falling back to direct render:', err);
      this.disposePipeline();
      if (this.preset === 'AAA' && !this.mrtFailed) {
        this.mrtFailed = true;
        this.rebuild();
      } else {
        this.pipelineFailed = true;
      }
    }
  }

  public render(camera: THREE.Camera, fpvActive: boolean): void {
    this.camera = camera;

    // Bypass tactical post-processing MRT/AO during high-speed FPV flight (zero matrix/near-plane artifacts)
    if (fpvActive || !this.postProcessing || this.pipelineFailed) {
      this.renderer.render(this.scene, camera);
      return;
    }

    try {
      this.postProcessing.render();
    } catch (err) {
      console.warn('[PostProcessingPipeline] PostProcessing render error, degrading gracefully:', err);
      if (this.preset === 'AAA' && !this.mrtFailed) {
        this.mrtFailed = true;
        this.rebuild();
      } else {
        this.pipelineFailed = true;
        this.disposePipeline();
      }
      this.renderer.render(this.scene, camera);
    }
  }

  public dispose(): void {
    this.disposePipeline(true);
    for (const entry of this.deferredDisposals) {
      clearTimeout(entry.timer);
      entry.fn();
    }
    this.deferredDisposals.clear();
  }
}
