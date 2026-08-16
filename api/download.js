const fetch = require('node-fetch');

module.exports = async (req, res) => {
  const { url, filename } = req.query || {};
  if (!url) {
    return res.status(400).send('Missing url parameter');
  }

  const cleanUrl = decodeURIComponent(url);
  const targetFilename = filename ? decodeURIComponent(filename) : 'threads_media.jpg';

  try {
    const response = await fetch(cleanUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://www.threads.net/',
      },
    });

    if (!response.ok) {
      return res.status(response.status).send('Failed to fetch media');
    }

    const contentType = response.headers.get('content-type') || 'application/octet-stream';
    const encodedFilename = encodeURIComponent(targetFilename);

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`);

    const buffer = await response.buffer();
    return res.status(200).send(buffer);
  } catch (err) {
    return res.status(500).send(`Download proxy error: ${err.message}`);
  }
};
