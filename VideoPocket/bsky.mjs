// Each public player cover and playlist names the repository DID and original blob CID.
// The post's own URI can differ from the owner (e.g. a repost).
const didPattern = /^did:plc:[a-z2-7]{24}$/;
// Lowercase base32, CIDv1 raw binary, 32-byte SHA-256. Reject noncanonical padding bits.
const cidPattern = /^bafkrei[a-h][a-z2-7]{50}[aeimquy4]$/;
const pdsHost = /^[a-z0-9-]+\.[a-z0-9-]+\.host\.bsky\.network$/;

function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function asset(value, poster) {
  const url = httpsUrl(value);
  if (url?.origin !== 'https://video.bsky.app' || url.hash) return null;
  const match = /^\/watch\/([^/]+)\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (!match || !cidPattern.test(match[2])) return null;
  if (poster ? match[3] !== 'thumbnail.jpg' : !/^(?:playlist\.m3u8|\d{2,4}p\/video\.m3u8)$/.test(match[3])) return null;
  let did;
  try { did = decodeURIComponent(match[1]); } catch { return null; }
  return didPattern.test(did) ? {did, cid:match[2]} : null;
}

export function bindBlueskyVideo(frameUrl, poster, playlistUrl) {
  if (httpsUrl(frameUrl)?.origin !== 'https://bsky.app') return null;
  const cover = asset(poster, true), playlist = asset(playlistUrl, false);
  if (!cover || !playlist || cover.did !== playlist.did || cover.cid !== playlist.cid) return null;
  return {...cover, poster, playlist:playlistUrl};
}

async function readIdentity(response) {
  if (response.status !== 200 || !response.body || response.redirected ||
      !/^application\/(?:json|did\+ld\+json|did\+json)(?:;|$)/i.test(response.headers.get('content-type') || '')) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0, text = '';
  for (;;) {
    const {done, value} = await reader.read();
    if (done) return JSON.parse(text + decoder.decode());
    length += value.byteLength;
    if (length > 65536) { await reader.cancel(); return null; }
    text += decoder.decode(value, {stream:true});
  }
}

export async function resolveBlueskyFile(frameUrl, poster, playlistUrl) {
  const item = bindBlueskyVideo(frameUrl, poster, playlistUrl);
  if (!item) return null;
  const options = {credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', signal:AbortSignal.timeout(12000)};
  try {
    const doc = await readIdentity(await fetch('https://plc.directory/' + item.did, options));
    if (doc?.id !== item.did || !Array.isArray(doc.service)) return null;
    const services = doc.service.filter(s => s?.type === 'AtprotoPersonalDataServer' &&
      (s.id === '#atproto_pds' || s.id === item.did + '#atproto_pds'));
    if (services.length !== 1) return null;
    const endpoint = httpsUrl(services[0].serviceEndpoint);
    if (!endpoint || !pdsHost.test(endpoint.hostname) || endpoint.port || endpoint.pathname !== '/' ||
        endpoint.search || endpoint.hash) return null;
    const url = new URL('/xrpc/com.atproto.sync.getBlob', endpoint.origin);
    url.searchParams.set('did', item.did);
    url.searchParams.set('cid', item.cid);
    const head = await fetch(url.href, {...options, method:'HEAD'});
    const size = Number(head.headers.get('content-length'));
    if (head.status !== 200 || head.redirected || !/^video\/mp4(?:;|$)/i.test(head.headers.get('content-type') || '') ||
        !Number.isSafeInteger(size) || size < 8) return null;
    return {...item, url:url.href, size};
  } catch { return null; }
}
