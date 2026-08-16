
function extractPostCode(urlOrCode) {
  const str = urlOrCode.split('?')[0].trim();
  const match = str.match(/(?:\/post\/|\/t\/)([A-Za-z0-9_-]{8,25})/);
  if (match) return match[1];
  const parts = str.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : str;
}

function extractMediaFromPost(post) {
  const results = [];
  const carousel = post.carousel_media || [];
  const items = carousel.length ? carousel : [post];

  for (const item of items) {
    const videoVersions = item.video_versions || [];
    if (videoVersions.length) {
      const bestVideo = videoVersions.sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
      const thumbCandidates = (item.image_versions2 && item.image_versions2.candidates) || [];
      const bestThumb = thumbCandidates.sort((a, b) => b.width - a.width)[0] || {};
      results.push({
        type: 'video',
        url: bestVideo.url,
        thumbnail: bestThumb.url || '',
      });
      continue;
    }
    const candidates = (item.image_versions2 && item.image_versions2.candidates) || [];
    if (candidates.length) {
      const bestImg = candidates.sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
      results.push({
        type: 'image',
        url: bestImg.url,
        width: bestImg.width || 0,
        height: bestImg.height || 0,
      });
    }
  }
  return results;
}

function extractFromPageJson(html, postCode) {
  const scripts = html.match(/<script[^>]*>([\s\S]*?)<\/script>/gi) || [];
  const allowedQueries = ['BarcelonaPostPageDirectQuery', 'BarcelonaPermalinkMobilePostColumn'];
  const candidates = scripts.filter(s => allowedQueries.some(q => s.includes(q)));

  for (const scriptContent of candidates) {
    const jsonStartMatch = scriptContent.match(/\{"require":\[\["ScheduledServerJS"/);
    if (!jsonStartMatch) continue;

    const rawJsonStr = scriptContent.substring(jsonStartMatch.index);
    let data;
    try {
      data = JSON.parse(rawJsonStr);
    } catch (e) {
      continue;
    }

    try {
      const innerRequire = data.require[0][3][0].__bbox.require;
      for (const item of innerRequire) {
        const bbox = item[3][1].__bbox;
        const resData = (bbox.result && bbox.result.data) || {};
        
        let threadItems = [];
        const edges = (resData.data && resData.data.edges) || [];
        if (edges.length && edges[0].node && edges[0].node.thread_items) {
          threadItems = edges[0].node.thread_items;
        } else if (resData.media) {
          threadItems = [{ post: resData.media }];
        }

        if (!threadItems.length) continue;

        let targetPost = null;
        for (const ti of threadItems) {
          const post = ti.post || {};
          if (post.code === postCode) {
            targetPost = post;
            break;
          }
        }
        if (!targetPost) {
          targetPost = threadItems[0].post || {};
        }

        const rawMedia = extractMediaFromPost(targetPost);
        if (!rawMedia.length) continue;

        const user = targetPost.user || {};
        const username = user.username ? `@${user.username.replace(/^@/, '')}` : 'Threads User';
        const name = user.full_name || username;
        const avatar = user.profile_pic_url || '';
        const captionObj = targetPost.caption || {};
        const caption = typeof captionObj === 'object' ? (captionObj.text || '') : '';

        return { username, name, avatar, caption, rawMedia };
      }
    } catch (e) {
      continue;
    }
  }
  return null;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ detail: 'Method Not Allowed' });
  }

  const { url } = req.body || {};
  if (!url || !url.trim()) {
    return res.status(400).json({ detail: '유효한 Threads 포스트 URL을 입력해주세요.' });
  }

  let postCode = extractPostCode(url);
  let targetUrl = url.trim();

  if (!url.includes('@') || !url.includes('/post/')) {
    targetUrl = `https://www.threads.net/t/${postCode}`;
  }

  try {
    let html = '';
    const gateways = [
      `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`,
      `https://corsproxy.io/?${encodeURIComponent(targetUrl)}`,
      `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`,
    ];

    for (const gw of gateways) {
      try {
        const resp = await fetch(gw, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Mobile/15E148 Safari/604.1',
          },
        });
        if (!resp.ok) continue;
        if (gw.includes('allorigins')) {
          const jsonRes = await resp.json();
          html = jsonRes.contents || '';
        } else {
          html = await resp.text();
        }

        if (html && (html.includes('thread_items') || html.includes('ScheduledServerJS') || html.includes('image_versions2'))) {
          break;
        }
      } catch (gwErr) {
        console.warn(`Gateway ${gw} failed:`, gwErr);
      }
    }

    let finalUrl = targetUrl.split('?')[0];
    let codeMatch = finalUrl.match(/@[A-Za-z0-9_.-]+\/post\/([A-Za-z0-9_-]+)/);
    if (codeMatch) postCode = codeMatch[1];

    let jsonResult = extractFromPageJson(html, postCode);

    // If mobile UA failed, retry with desktop Chrome UA
    if (!jsonResult || !jsonResult.rawMedia || !jsonResult.rawMedia.length) {
      const desktopHeaders = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
      };
      response = await fetch(targetUrl, { headers: desktopHeaders });
      html = await response.text();
      jsonResult = extractFromPageJson(html, postCode);
    }

    if (jsonResult && jsonResult.rawMedia && jsonResult.rawMedia.length) {
      const mediaList = [];
      for (const item of jsonResult.rawMedia) {
        if (item.type === 'video') {
          const vn = mediaList.filter(m => m.type === 'video').length + 1;
          mediaList.push({
            id: `video_${vn}`,
            type: 'video',
            url: item.url,
            thumbnail: item.thumbnail || '',
            label: `동영상 #${vn}`,
          });
        } else {
          const imgN = mediaList.filter(m => m.type === 'image').length + 1;
          mediaList.push({
            id: `image_${imgN}`,
            type: 'image',
            url: item.url,
            width: item.width || 0,
            height: item.height || 0,
            label: `이미지 #${imgN} (${item.width || 0}x${item.height || 0})`,
          });
        }
      }

      return res.status(200).json({
        status: 'success',
        post_code: postCode,
        post_url: targetUrl,
        author: {
          username: jsonResult.username,
          name: jsonResult.name,
          avatar: jsonResult.avatar,
        },
        caption: jsonResult.caption,
        media_count: mediaList.length,
        media: mediaList,
      });
    }

    // Fallback: og meta tags
    const ogImgMatch = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i) || html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
    const ogTitleMatch = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
    const ogDescMatch = html.match(/<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["']/i);

    if (ogImgMatch && ogImgMatch[1]) {
      const cleanImg = ogImgMatch[1].replace(/&amp;/g, '&');
      const authorName = ogTitleMatch ? ogTitleMatch[1].split('(')[0].trim() : 'Threads User';
      return res.status(200).json({
        status: 'success',
        post_code: postCode,
        post_url: targetUrl,
        author: { username: authorName, name: authorName, avatar: cleanImg },
        caption: ogDescMatch ? ogDescMatch[1] : '',
        media_count: 1,
        media: [{ id: 'image_1', type: 'image', url: cleanImg, label: '대표 이미지 #1' }],
      });
    }

    return res.status(500).json({ detail: '포스트 미디어를 추출하지 못했습니다.' });
  } catch (err) {
    return res.status(500).json({ detail: `추출 실패: ${err.message}` });
  }
};
