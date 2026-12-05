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

export function blueskyPostLink(value) {
  const url = httpsUrl(value);
  if (url?.origin !== 'https://bsky.app') return null;
  const match = /^\/profile\/([^/]+)\/post\/([234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12})\/?$/.exec(url.pathname);
  if (!match) return null;
  let account;
  try { account = decodeURIComponent(match[1]).toLowerCase(); } catch { return null; }
  const handle = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!didPattern.test(account) && !(account.length <= 253 && handle.test(account))) return null;
  return {account, key:match[2], page:'https://bsky.app/profile/'+account+'/post/'+match[2]};
}

export async function resolveBlueskyPost(value) {
  const link = blueskyPostLink(value);
  if (!link) throw Error('请输入完整的 Bluesky 帖子链接。');
  const api = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread');
  api.search = new URLSearchParams({uri:'at://'+link.account+'/app.bsky.feed.post/'+link.key,depth:'0',parentHeight:'0'});
  const request = {credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(12000)};
  let data;
  try { data = await readIdentity(await fetch(api,request)); }
  catch { throw Error('暂时无法读取 Bluesky 帖子，请稍后重试。'); }
  const post = data?.thread?.post;
  const did = post?.author?.did;
  if (!didPattern.test(did) || post.uri !== 'at://'+did+'/app.bsky.feed.post/'+link.key ||
      (link.account !== did && link.account !== post.author.handle?.toLowerCase())) throw Error('未找到这个公开的 Bluesky 帖子。');
  const embedded = post.embed?.$type === 'app.bsky.embed.recordWithMedia#view' ? post.embed.media : post.embed;
  const declared = post.record?.embed?.$type === 'app.bsky.embed.recordWithMedia' ? post.record.embed.media : post.record?.embed;
  const binding = bindBlueskyVideo(link.page,embedded?.thumbnail,embedded?.playlist);
  if (embedded?.$type !== 'app.bsky.embed.video#view' || declared?.$type !== 'app.bsky.embed.video' ||
      !binding || binding.did !== did || binding.cid !== embedded.cid || binding.cid !== declared.video?.ref?.$link ||
      declared.video.mimeType !== 'video/mp4' || !Number.isSafeInteger(declared.video.size) || declared.video.size<32)
    throw Error('这条 Bluesky 帖子没有提供可核对的视频。');
  const file = await resolveBlueskyFile(link.page,binding.poster,binding.playlist);
  const title='Bluesky '+link.account+' '+link.key;
  if(file && file.size!==declared.video.size)throw Error('原片大小与帖子不一致，请稍后重试。');
  if (!file || file.size>100_000_000)return {kind:'hls',url:binding.playlist,title:title+' 播放版'};
  return {...file,kind:'mp4',title};
}

export async function saveBlueskyWithFallback(original,playback,signal){
  try{return await original();}
  catch(error){
    signal.throwIfAborted();
    if(error?.code!=='VIDEO_FILE_NETWORK' && ![404,410,429,500,502,503,504].includes(error?.httpStatus))throw error;
    const file=await playback();
    return {...file,warning:'原片暂不可用，已保存同一帖子的播放版。'};
  }
}

export async function verifyBlueskyBlob(blob,cid,signal) {
  signal.throwIfAborted();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()));
  signal.throwIfAborted();
  // CIDv1, raw codec, SHA-256 multihash with a 32-byte digest.
  const bytes = [1,0x55,0x12,32,...hash];
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let encoded = 'b', bits = 0, value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) encoded += alphabet[(value << (5-bits)) & 31];
  if (encoded !== cid) throw Error('下载内容与帖子中的原片不一致，请重新打开帖子后再试。');
}
