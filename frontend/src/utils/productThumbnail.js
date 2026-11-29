/** Transform only unsigned Cloudinary image uploads; other providers and signed assets stay intact. */
export const productThumbnail = (source, width = 400) => {
  if (!source) return '/assets/purple_gown.jpg';
  try {
    const url = new URL(source);
    if (url.protocol !== 'https:' || url.hostname !== 'res.cloudinary.com') return source;
    const match = url.pathname.match(/^(\/[^/]+\/image\/upload\/)(.+)$/);
    if (!match || match[2].startsWith('s--')) return source;
    const segments = match[2].split('/');
    let offset = 0;
    while (/^(?:w|h|c|f|q|ar|g|dpr|e|t|a|b|bo|r)_/.test(segments[offset] || '')) offset += 1;
    if (offset >= segments.length) return source;
    const safeWidth = width === 800 ? 800 : 400;
    segments.splice(offset, 0, `f_auto,q_auto,c_limit,w_${safeWidth}`);
    url.pathname = match[1] + segments.join('/');
    return url.toString();
  } catch {
    return source;
  }
};
