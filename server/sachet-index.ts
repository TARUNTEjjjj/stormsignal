import { parseRss, type RssFeed } from './cap.ts';
import { sourceDocument } from './http.ts';

const footer = '</dl></div><div id="footer">public domain</div></body></html>';

function invalid(): never {
  throw new Error('Unrecognized SACHET regional index. Check SACHET directly.');
}

/**
 * SACHET sometimes serves its rendered index at the published state RSS URL.
 * Match only that template for this exact region. Treat it as a list of links,
 * never as warning content. All details still go through CAP validation.
 */
export function regionalIndex(name: string, url: string) {
  const header = [
    '<html><head><META http-equiv="Content-Type" content="text/html; charset=UTF-8">',
    '<link href="feed.css" rel="stylesheet" type="text/css">',
    '<style type="text/css">body { font-size:1em; }</style></head><body>',
    '<div id="logo">',
    `<a href="${url}">${name}: CAP Disaster Alert Feeds</a></div>`,
    '<div class="Snippet" style="border-width:0; background-color:#FFF; margin:1em">',
    '<div class="titleWithLine">CAP Integrated Alert System Warning Updates</div>',
    '<dl style="padding-right:1em">',
  ].join('');
  return sourceDocument<RssFeed>((raw) => {
    if (!raw.trimStart().startsWith('<html>')) return parseRss(raw);
    if (raw.length > 256_000 || new TextEncoder().encode(raw).byteLength > 256_000) invalid();
    const page = raw
      .trim()
      .replace(/>\s+</g, '><')
      .replace(
        /<style type="text\/css">\s*body\s*\{\s*font-size:1em;\s*\}\s*<\/style>/,
        '<style type="text/css">body { font-size:1em; }</style>',
      );
    if (!page.startsWith(header) || !page.endsWith(footer)) invalid();
    const entry =
      /<dd><a href="(https:\/\/sachet\.ndma\.gov\.in\/cap_public_website\/FetchXMLFile\?identifier=\d{1,32})">[^<]*<\/a><\/dd><dt><br><span class="comments">([^<]{29})<\/span><\/dt>/y;
    const items: RssFeed['items'] = [];
    entry.lastIndex = header.length;
    let updatedAt = 0;
    while (entry.lastIndex < page.length - footer.length) {
      const match = entry.exec(page);
      if (!match || items.length >= 1000) invalid();
      const publishedAt = Date.parse(match[2]);
      if (
        !Number.isFinite(publishedAt) ||
        publishedAt < Date.UTC(2000, 0, 1) ||
        publishedAt >= Date.UTC(2101, 0, 1) ||
        new Date(publishedAt).toUTCString() !== match[2]
      )
        invalid();
      items.push({ url: match[1], publishedAt, order: publishedAt });
      updatedAt = Math.max(updatedAt, publishedAt);
    }
    if (!items.length || entry.lastIndex !== page.length - footer.length) invalid();
    return { items, updatedAt, unzonedTimes: false };
  });
}
