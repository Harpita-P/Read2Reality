// Pure checks for downloaded files before they enter the cache.
export const MAX_GLB_BYTES = 50 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const DURATION_TOLERANCE_SECONDS = 1.5;

export type ArtifactCheck = { ok: true; info: Record<string, unknown> } | { ok: false; reason: string };

/** glTF 2.0 binary, consistent length, >=1 mesh, embedded buffers/images, no required extensions. */
export function validateGlb(buf: Uint8Array, maxBytes = MAX_GLB_BYTES): ArtifactCheck {
  if (buf.length < 20) return { ok: false, reason: 'file too small for a GLB' };
  if (buf.length > maxBytes) return { ok: false, reason: `file larger than ${maxBytes} bytes` };
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return { ok: false, reason: 'missing glTF magic' };
  if (dv.getUint32(4, true) !== 2) return { ok: false, reason: 'not glTF version 2' };
  if (dv.getUint32(8, true) !== buf.length) return { ok: false, reason: 'declared length does not match file size' };
  const jsonLen = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== 0x4e4f534a || 20 + jsonLen > buf.length) return { ok: false, reason: 'first chunk is not a valid JSON chunk' };
  let json: Record<string, any>;
  try {
    json = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + jsonLen)));
  } catch {
    return { ok: false, reason: 'JSON chunk does not parse' };
  }
  const meshes = Array.isArray(json.meshes) ? json.meshes.length : 0;
  if (meshes < 1) return { ok: false, reason: 'no meshes' };
  if ((json.extensionsRequired ?? []).length > 0) return { ok: false, reason: `requires extensions: ${json.extensionsRequired.join(', ')}` };
  if ((json.buffers ?? []).some((b: any) => b.uri !== undefined)) return { ok: false, reason: 'references an external buffer' };
  if ((json.images ?? []).some((i: any) => i.uri !== undefined)) return { ok: false, reason: 'references an external image' };
  return { ok: true, info: { meshes, images: (json.images ?? []).length, materials: (json.materials ?? []).length } };
}

/** MP3 (ID3 tag or MPEG frame sync) or RIFF/WAVE, within size; WAV duration checked when readable. */
export function validateAudio(buf: Uint8Array, expectedSeconds: number, maxBytes = MAX_AUDIO_BYTES): ArtifactCheck {
  if (buf.length < 128) return { ok: false, reason: 'file too small for audio' };
  if (buf.length > maxBytes) return { ok: false, reason: `file larger than ${maxBytes} bytes` };
  const ascii = (a: number, b: number) => String.fromCharCode(...buf.subarray(a, b));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const byteRate = buf.length >= 32 ? dv.getUint32(28, true) : 0;
    const seconds = byteRate > 0 ? (buf.length - 44) / byteRate : undefined;
    if (seconds !== undefined && Math.abs(seconds - expectedSeconds) > DURATION_TOLERANCE_SECONDS) {
      return { ok: false, reason: `duration ${seconds.toFixed(2)}s differs from ${expectedSeconds}s` };
    }
    return { ok: true, info: { format: 'wav', seconds } };
  }
  const id3 = ascii(0, 3) === 'ID3';
  const frameSync = buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0;
  if (id3 || frameSync) return { ok: true, info: { format: 'mp3' } };
  return { ok: false, reason: 'not an MP3 or WAV file' };
}
