const officialFrames = new Set([
  'https://x.com', 'https://www.x.com', 'https://mobile.x.com', 'https://platform.x.com',
  'https://twitter.com', 'https://www.twitter.com', 'https://mobile.twitter.com', 'https://platform.twitter.com'
]);

export function isXPlayerFrame(url) {
  try { return officialFrames.has(new URL(url).origin); } catch { return false; }
}

function resourceAsset(address) {
  try {
    const url = new URL(address);
    if (url.origin !== 'https://video.twimg.com' || url.username || url.password) return '';
    const match = /^\/(amplify_video|ext_tw_video)\/(\d{1,22})\//.exec(url.pathname);
    return match ? match[1] + '/' + match[2] : '';
  } catch { return ''; }
}

// A tweet ID may differ from its media ID. The player's own poster identifies
// the asset, including on feeds and on posts containing more than one video.
export function bindXPlayer(frame, current, clicked) {
  if (!clicked?.playerSrc?.startsWith('blob:') || clicked.documentId !== frame.documentId ||
      clicked.frameId !== frame.frameId || !frame.documentId || current.videos.some(v => v.protected)) return null;
  if (!isXPlayerFrame(frame.url)) return null;
  const matching = current.videos.filter(v => v.url === clicked.playerSrc);
  if (matching.length !== 1 || !matching[0].mseLike) return null;
  const video = matching[0];
  try {
    const poster = new URL(video.poster);
    if (poster.origin !== 'https://pbs.twimg.com' || poster.username || poster.password) return null;
    const match = /^\/(amplify_video|ext_tw_video)_thumb\/(\d{1,22})\//.exec(poster.pathname);
    if (!match) return null;
    const asset = match[1] + '/' + match[2];
    return {video, accepts: url => resourceAsset(url) === asset};
  } catch { return null; }
}
