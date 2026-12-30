import type * as THREE from 'three';

const MATERIAL_TEXTURE_KEYS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'bumpMap',
  'displacementMap',
  'emissiveMap',
  'alphaMap',
  'aoMap',
  'lightMap',
  'specularMap',
  'specularColorMap',
  'specularIntensityMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
  'gradientMap',
  'matcap',
  'transmissionMap',
  'thicknessMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'iridescenceMap',
  'iridescenceThicknessMap',
] as const;

interface DisposableTextureLike {
  isTexture?: boolean;
  userData?: Record<string, unknown>;
  dispose?: () => void;
}

interface DisposableMaterialLike {
  userData?: Record<string, unknown>;
  uniforms?: Record<string, { value?: unknown }>;
  dispose?: () => void;
  [key: string]: unknown;
}

interface DisposableObjectLike extends THREE.Object3D {
  geometry?: {
    userData?: Record<string, unknown>;
    dispose?: () => void;
  };
  material?: DisposableMaterialLike | DisposableMaterialLike[];
  isMesh?: boolean;
  isInstancedMesh?: boolean;
  isPoints?: boolean;
  isLine?: boolean;
  isSprite?: boolean;
}

function disposeTextureIfOwned(
  candidate: unknown,
  sharedAssets: Set<unknown> | undefined,
  disposed: Set<unknown>
): void {
  if (!candidate || typeof candidate !== 'object') return;
  const tex = candidate as DisposableTextureLike;
  if (tex.isTexture !== true || typeof tex.dispose !== 'function') return;
  if (disposed.has(tex)) return;
  if (sharedAssets?.has(tex)) return;
  if (tex.userData?.sharedTexture === true) return;

  disposed.add(tex);
  tex.dispose();
}

function disposeMaterialIfOwned(
  mat: DisposableMaterialLike | null | undefined,
  sharedAssets: Set<unknown> | undefined,
  disposed: Set<unknown>
): void {
  if (!mat || typeof mat !== 'object') return;
  if (disposed.has(mat)) return;
  if (sharedAssets?.has(mat)) return;
  if (mat.userData?.sharedMaterial === true) return;

  for (let i = 0; i < MATERIAL_TEXTURE_KEYS.length; i++) {
    const key = MATERIAL_TEXTURE_KEYS[i];
    disposeTextureIfOwned(mat[key], sharedAssets, disposed);
  }

  if (mat.uniforms && typeof mat.uniforms === 'object') {
    const keys = Object.keys(mat.uniforms);
    for (let i = 0; i < keys.length; i++) {
      disposeTextureIfOwned(mat.uniforms[keys[i]]?.value, sharedAssets, disposed);
    }
  }

  if (typeof mat.dispose === 'function') {
    disposed.add(mat);
    mat.dispose();
  }
}

/**
 * Recursively disposes GPU geometries, materials, and non-shared textures on an Object3D subtree.
 * Skips any resource present in `sharedAssets` or tagged with `userData.sharedGeometry`,
 * `userData.sharedMaterial`, or `userData.sharedTexture`.
 */
export function disposeObject3D(obj: THREE.Object3D, sharedAssets?: Set<unknown>): void {
  if (!obj) return;
  const disposed = new Set<unknown>();
  const stack: THREE.Object3D[] = [obj];

  while (stack.length > 0) {
    const current = stack.pop() as DisposableObjectLike;

    if (
      current.isMesh ||
      current.isInstancedMesh ||
      current.isPoints ||
      current.isLine ||
      current.isSprite
    ) {
      const geo = current.geometry;
      if (
        geo &&
        typeof geo.dispose === 'function' &&
        !disposed.has(geo) &&
        !sharedAssets?.has(geo) &&
        geo.userData?.sharedGeometry !== true
      ) {
        disposed.add(geo);
        geo.dispose();
      }

      const mat = current.material;
      if (Array.isArray(mat)) {
        for (let i = 0; i < mat.length; i++) {
          disposeMaterialIfOwned(mat[i], sharedAssets, disposed);
        }
      } else if (mat) {
        disposeMaterialIfOwned(mat, sharedAssets, disposed);
      }
    }

    const children = current.children;
    for (let i = 0; i < children.length; i++) {
      stack.push(children[i]);
    }
  }
}
