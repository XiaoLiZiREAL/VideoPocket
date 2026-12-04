// Opt into bounded checks only on sources whose native-decoder failure was
// independently reproduced. The domain by itself never rejects a file.
const liveCdn = 'ldncctvwbcdks.v.kcdnvip.com';
export function isKnownHlsProbeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === liveCdn || /(^|\.)v\.cntv\.cn$/i.test(url.hostname));
  } catch { return false; }
}

function accessUnits(ts) {
  const found = [];
  let pid = -1, parts = [], size = 0;
  const limit = Math.min(ts.length, 192 * 1024);
  for (let p = 0; p + 188 <= limit && found.length < 4; p += 188) {
    if (ts[p] !== 0x47) return [];
    if (!(ts[p+3] & 0x10)) continue;
    const id = (ts[p+1] & 31) << 8 | ts[p+2];
    let offset = ts[p+3] & 0x20 ? 5 + ts[p+4] : 4;
    if (offset >= 188) continue;
    if (ts[p+1] & 0x40) {
      if (id === pid && size) {
        const unit = new Uint8Array(size);
        let at = 0;
        for (const part of parts) { unit.set(part, at); at += part.length; }
        found.push(unit);
        parts = [];
        size = 0;
      }
      const s = p + offset;
      const video = offset + 9 <= 188 && ts[s] === 0 && ts[s+1] === 0 && ts[s+2] === 1 && (ts[s+3] & 0xf0) === 0xe0;
      if (!video) {
        if (id === pid) pid = -1;
        continue;
      }
      if (pid !== -1 && pid !== id) return [];
      pid = id;
      offset += 9 + ts[s+8];
    }
    if (id !== pid || offset >= 188) continue;
    const part = ts.subarray(p+offset, p+188);
    parts.push(part);
    size += part.length;
  }
  // The last PES may be truncated by the probe byte limit.
  return found;
}

function headerInfo(data) {
  let codec, reserved = 0, pps = false, idr = false, privateNAL = false, aud = false, delta = false;
  for (let i = 2; i + 4 < data.length; i++) {
    if (data[i] !== 1 || data[i-1] || data[i-2] || (data[i+1] & 0x80)) continue;
    switch (data[i+1] & 31) {
      case 7:
        codec = 'avc1.' + Array.from(data.subarray(i+2,i+5), n => n.toString(16).padStart(2,'0')).join('');
        reserved = data[i+3] & 3; // AVC sequence_parameter_set_data reserved_zero_2bits.
        break;
      case 8: pps = true; break;
      case 5: idr = true; break;
      case 1: delta = true; break;
      case 9: aud = true; break;
      case 25: privateNAL = true; break;
    }
  }
  return {codec,reserved,pps,idr,privateNAL,aud,delta};
}

export async function rejectsStandaloneAvc(ts, url, cctvPlayer = false) {
  if (typeof VideoDecoder !== 'function' || typeof EncodedVideoChunk !== 'function') return false;
  const units = accessUnits(ts);
  if (units.length < 2) return false;
  const info = units.map(headerInfo);
  if (cctvPlayer || (url && isKnownHlsProbeUrl(url) && new URL(url).hostname === liveCdn)) {
    const key = info.findIndex(h => h.aud && h.codec && h.pps && h.idr && h.reserved);
    if (key >= 0 && info[key+1]?.aud && info[key+1].delta) {
      // This live sample declares a malformed AVC config. Verify that this
      // browser supports ordinary AVC and explicitly rejects the supplied one.
      try {
        const [ordinary, advertised] = await Promise.all(['avc1.42e01e',info[key].codec].map(codec =>
          VideoDecoder.isConfigSupported({codec, hardwareAcceleration:'prefer-software'})));
        if (ordinary.supported && !advertised.supported) return true;
      } catch { /* An unavailable capability probe does not establish incompatibility. */ }
    }
  }
  // Some VOD samples carry nonstandard in-band NAL type 25. Require native
  // decoder rejection of a key sample before declaring these incompatible.
  const key = info.findIndex(h => h.codec && h.pps && h.idr && h.privateNAL);
  if (key < 0 || !info[key+1]?.privateNAL) return false;
  const config = {codec:info[key].codec, hardwareAcceleration:'prefer-software'};
  let decoder, timer;
  try {
    if (!(await VideoDecoder.isConfigSupported(config)).supported) return false;
    let nativeError = '';
    decoder = new VideoDecoder({output:frame => frame.close(), error:e => {nativeError=e.name;}});
    decoder.configure(config);
    decoder.decode(new EncodedVideoChunk({type:'key', timestamp:0, data:units[key]}));
    decoder.decode(new EncodedVideoChunk({type:info[key+1].idr ? 'key' : 'delta', timestamp:40000, data:units[key+1]}));
    await Promise.race([
      decoder.flush(),
      new Promise((_,reject) => { timer=setTimeout(() => reject(new DOMException('Probe timed out','TimeoutError')),1500); })
    ]);
    return ['EncodingError','DataError'].includes(nativeError);
  } catch (error) {
    return ['EncodingError','DataError'].includes(error?.name);
  } finally {
    clearTimeout(timer);
    if (decoder && decoder.state !== 'closed') decoder.close();
  }
}
