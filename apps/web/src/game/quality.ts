import type { QualityTier } from './art/common';

function gpuString(): string {
  try {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return 'none';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const s = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return s;
  } catch {
    return 'unknown';
  }
}

export function isMobileDevice(): boolean {
  return matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

/** Initial guess; the engine then adapts resolution to the measured frame time. */
export function detectTier(): QualityTier {
  const gpu = gpuString();
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  const cores = navigator.hardwareConcurrency ?? 4;
  if (gpu === 'none' || /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu)) return 'low';
  if (isMobileDevice()) {
    if (/Apple/i.test(gpu) && cores >= 6) return 'medium';
    if (/Adreno \(TM\) (7[3-9]\d|8\d\d)|Immortalis|Mali-G7[1-9]|Mali-G[7-9]\d\d|Xclipse/i.test(gpu) && mem >= 6) return 'medium';
    return 'low';
  }
  if (/Intel/i.test(gpu) && !/Arc|Iris\(R\) Xe|Iris Xe/i.test(gpu)) return 'medium';
  if (mem <= 4 && cores <= 4) return 'medium';
  return 'high';
}
