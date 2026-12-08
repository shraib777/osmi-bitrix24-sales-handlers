import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const marker = 'osmi-gzip-json-v1';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const transcriptKeys = ['transcriptionV2', 'transcription'];
const encoded = value => value && value.storageEncoding === marker;

// Keep native protocols and participant metadata queryable. Only the bulky
// transcript cache is encoded; callers still receive the original JSON value.
export function encodeSource(value) {
  if (value?.source !== 'kontur_tolk' || !value.data?.artifacts) return value;
  const artifacts = { ...value.data.artifacts };
  for (const key of transcriptKeys) {
    const raw = artifacts[key];
    if (raw === undefined || encoded(raw)) continue;
    const bytes = Buffer.from(JSON.stringify(raw));
    if (bytes.length < 4096 || bytes.length > 64 * 1024 * 1024) continue;
    const payload = gzipSync(bytes).toString('base64');
    const packed = { storageEncoding: marker, bytes: bytes.length, sha256: hash(bytes), payload };
    if (Buffer.byteLength(JSON.stringify(packed)) < bytes.length) artifacts[key] = packed;
  }
  return { ...value, data: { ...value.data, artifacts } };
}

export function decodeSource(value) {
  if (value?.source !== 'kontur_tolk' || !value.data?.artifacts) return value;
  const artifacts = { ...value.data.artifacts };
  for (const key of transcriptKeys) {
    const packed = artifacts[key];
    if (!encoded(packed)) continue;
    try {
      if (!Number.isSafeInteger(packed.bytes) || packed.bytes < 0 || packed.bytes > 64 * 1024 * 1024) throw Error();
      const bytes = gunzipSync(Buffer.from(packed.payload, 'base64'), { maxOutputLength: packed.bytes });
      if (bytes.length !== packed.bytes || hash(bytes) !== packed.sha256) throw Error();
      artifacts[key] = JSON.parse(bytes.toString('utf8'));
    } catch { throw Error('SOURCE_STORAGE_INTEGRITY_FAILED'); }
  }
  return { ...value, data: { ...value.data, artifacts } };
}
