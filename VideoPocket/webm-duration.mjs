// Chromium's streaming WebM muxer emits this Segment Info without a duration.
// Its explicit 1ms timestamp scale is also the Matroska default. The two
// elements occupy exactly seven bytes, so cluster and cue offsets stay valid.
const chromeInfo = Uint8Array.of(
  0x15, 0x49, 0xa9, 0x66, 0x99,
  0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40,
  0x4d, 0x80, 0x86, 0x43, 0x68, 0x72, 0x6f, 0x6d, 0x65,
  0x57, 0x41, 0x86, 0x43, 0x68, 0x72, 0x6f, 0x6d, 0x65
);

export async function stampDuration(blob, elapsedMs) {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return blob;
  const bytes = new Uint8Array(await blob.slice(0, 256).arrayBuffer());
  // Only modify the first child of the standard, unknown-size Segment. Other
  // encoders may already provide duration or use another scale.
  const segment = [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  const start = bytes.findIndex((b, i) => b === 0x18 && segment.every((v, j) => bytes[i+j] === v));
  if (start < 0) return blob;
  const infoStart = start + segment.length;
  if (!chromeInfo.every((b, i) => bytes[infoStart+i] === b)) return blob;
  const offset = infoStart + 5;
  const duration = Uint8Array.of(0x44, 0x89, 0x84, 0, 0, 0, 0);
  new DataView(duration.buffer).setFloat32(3, elapsedMs, false);
  return new Blob([blob.slice(0, offset), duration, blob.slice(offset+duration.length)], {type: 'video/webm'});
}
