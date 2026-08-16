const fetch = require('node-fetch');
const archiver = require('archiver');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ detail: 'Method Not Allowed' });
  }

  const { post_code = 'threads_media', files = [] } = req.body || {};
  if (!files.length) {
    return res.status(400).json({ detail: '다운로드할 파일 목록이 없습니다.' });
  }

  const zipFilename = `threads_${post_code}_media.zip`;
  const encodedFilename = encodeURIComponent(zipFilename);

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`);

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.pipe(res);

  for (let i = 0; i < files.length; i++) {
    const item = files[i];
    const cleanUrl = decodeURIComponent(item.url);
    const fname = item.filename || `threads_media_${i + 1}`;

    try {
      const response = await fetch(cleanUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Referer': 'https://www.threads.net/',
        },
      });
      if (response.ok) {
        const buffer = await response.buffer();
        archive.append(buffer, { name: fname });
      }
    } catch (e) {
      console.error(`Error adding ${cleanUrl} to ZIP:`, e);
    }
  }

  await archive.finalize();
};
