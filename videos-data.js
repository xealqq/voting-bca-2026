(() => {
  const DRIVE_ID_REGEX = /^[a-zA-Z0-9_-]{10,80}$/;

  function extractDriveId(input) {
    const raw = String(input || '').trim();
    if (!raw) return '';
    if (DRIVE_ID_REGEX.test(raw)) return raw;

    const patterns = [
      /\/file\/d\/([a-zA-Z0-9_-]+)/i,
      /\/d\/([a-zA-Z0-9_-]+)/i,
      /[?&]id=([a-zA-Z0-9_-]+)/i,
    ];
    for (const pattern of patterns) {
      const match = raw.match(pattern);
      if (match && match[1] && DRIVE_ID_REGEX.test(match[1])) {
        return match[1];
      }
    }
    return '';
  }

  function isValidDriveId(id) {
    return DRIVE_ID_REGEX.test(String(id || '').trim());
  }

  function toDrivePreviewUrl(driveId) {
    return isValidDriveId(driveId)
      ? `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/preview`
      : '';
  }

  function toDriveViewUrl(driveId, fallbackUrl = '') {
    if (isValidDriveId(driveId)) {
      return `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/view`;
    }
    return /^https?:\/\//i.test(String(fallbackUrl || '').trim())
      ? String(fallbackUrl).trim()
      : '';
  }

  /**
   * Format per baris:
   * Judul Video | Link Google Drive atau File ID | Nama Tim/Unit (opsional)
   */
  function parseVideoBulkText(text) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));

    return lines.map((line, index) => {
      const parts = line.split('|').map((p) => p.trim());
      const title = parts[0] || `Video ${index + 1}`;
      const rawUrl = parts[1] || '';
      const team = parts[2] || '';
      const driveId = extractDriveId(rawUrl);
      const driveUrl = rawUrl || (driveId ? toDriveViewUrl(driveId) : '');

      return {
        id: `vid-${index + 1}`,
        title,
        team,
        driveUrl,
        driveId,
        votes: 0,
      };
    });
  }

  function formatVideosToBulkText(videos) {
    if (!Array.isArray(videos)) return '';
    return videos
      .map((v) => {
        const title = String(v.title || '').trim();
        const url = String(v.driveUrl || v.url || v.driveId || '').trim();
        const team = String(v.team || '').trim();
        return team ? `${title} | ${url} | ${team}` : `${title} | ${url}`;
      })
      .join('\n');
  }

  window.VideoHelpers = {
    extractDriveId,
    isValidDriveId,
    toDrivePreviewUrl,
    toDriveViewUrl,
    parseVideoBulkText,
    formatVideosToBulkText,
  };
})();
