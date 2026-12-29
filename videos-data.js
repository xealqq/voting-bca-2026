(() => {
  const DRIVE_ID_REGEX = /^[a-zA-Z0-9_-]{10,80}$/;
  const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

  function isSafeHttpUrl(url) {
    return /^https?:\/\//i.test(String(url || '').trim());
  }

  function formatVideoPrimaryKey(num) {
    const n = Math.max(1, Number.parseInt(num, 10) || 1);
    return `V${String(n).padStart(2, '0')}`;
  }

  function normalizeVideoId(rawId, fallbackNumber = 1) {
    const clean = String(rawId || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '-');
    if (clean) return clean.slice(0, 32);
    return formatVideoPrimaryKey(fallbackNumber);
  }

  function generateNextVideoId(existingVideos = []) {
    const used = new Set(
      (Array.isArray(existingVideos) ? existingVideos : [])
        .map((v) => String(v?.id || '').trim().toUpperCase())
        .filter(Boolean)
    );
    let maxNum = 0;
    used.forEach((id) => {
      const m = id.match(/^V(\d+)$/i);
      if (m) maxNum = Math.max(maxNum, Number.parseInt(m[1], 10) || 0);
    });
    let candidateNum = maxNum + 1;
    let candidate = formatVideoPrimaryKey(candidateNum);
    while (used.has(candidate)) {
      candidateNum += 1;
      candidate = formatVideoPrimaryKey(candidateNum);
    }
    return candidate;
  }

  function extractDriveId(input) {
    const raw = String(input || '').trim();
    if (!raw) return '';
    if (/youtube\.com|youtu\.be/i.test(raw)) return '';
    if (DRIVE_ID_REGEX.test(raw) && !YOUTUBE_ID_REGEX.test(raw)) return raw;

    const patterns = [
      /\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/i,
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

  function extractYouTubeId(input) {
    const raw = String(input || '').trim();
    if (!raw) return '';
    if (!/youtube\.com|youtu\.be/i.test(raw)) return '';

    const patterns = [
      /youtu\.be\/([a-zA-Z0-9_-]{11})/i,
      /youtube\.com\/watch\?.*v=([a-zA-Z0-9_-]{11})/i,
      /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/i,
      /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/i,
    ];
    for (const pattern of patterns) {
      const match = raw.match(pattern);
      if (match && match[1] && YOUTUBE_ID_REGEX.test(match[1])) {
        return match[1];
      }
    }
    return '';
  }

  function isDirectVideoUrl(input) {
    const raw = String(input || '').trim();
    return isSafeHttpUrl(raw) && /\.(mp4|webm|ogg|mov|m4v)(\?|#|$)/i.test(raw);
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
    return isSafeHttpUrl(fallbackUrl) ? String(fallbackUrl).trim() : '';
  }

  function toDriveThumbnailUrl() {
    // Anti-spoiler: jangan memuat thumbnail Google Drive secara otomatis
    return '';
  }

  function getVideoEmbedInfo(rawUrl = '', driveIdHint = '') {
    const url = String(rawUrl || '').trim();
    const ytId = extractYouTubeId(url);
    if (ytId) {
      return {
        type: 'youtube',
        embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(ytId)}?rel=0`,
        externalUrl: isSafeHttpUrl(url) ? url : `https://youtu.be/${ytId}`,
        thumbnailUrl: '',
        buttonLabel: 'Buka YouTube',
      };
    }

    if (isDirectVideoUrl(url)) {
      return {
        type: 'mp4',
        embedUrl: url,
        externalUrl: url,
        thumbnailUrl: '',
        buttonLabel: 'Buka Video',
      };
    }

    const driveId = isValidDriveId(driveIdHint) ? String(driveIdHint).trim() : extractDriveId(url);
    if (driveId) {
      return {
        type: 'drive',
        embedUrl: toDrivePreviewUrl(driveId),
        externalUrl: toDriveViewUrl(driveId, url),
        thumbnailUrl: '',
        buttonLabel: 'Buka Drive',
      };
    }

    if (isSafeHttpUrl(url)) {
      return {
        type: 'external',
        embedUrl: '',
        externalUrl: url,
        thumbnailUrl: '',
        buttonLabel: 'Buka Link',
      };
    }

    return {
      type: 'none',
      embedUrl: '',
      externalUrl: '',
      thumbnailUrl: '',
      buttonLabel: '',
    };
  }

  /**
   * Format per baris:
   * Judul Video | Link Drive/YouTube/MP4 | Nama Tim/Unit (opsional) | Label Atas (opsional) | Deskripsi (opsional)
   */
  function parseVideoBulkText(text) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));

    return lines.map((line, index) => {
      const parts = line.split('|').map((p) => p.trim());
      const title = parts[0] ?? '';
      const rawUrl = parts[1] ?? '';
      const team = parts[2] ?? '';
      const hasLabel = parts.length >= 4;
      const label = hasLabel ? parts[3] : `VIDEO #${index + 1}`;
      const description = parts[4] ?? '';
      const driveId = extractDriveId(rawUrl);
      const driveUrl = rawUrl || (driveId ? toDriveViewUrl(driveId) : '');

      return {
        id: formatVideoPrimaryKey(index + 1),
        order: index + 1,
        title,
        team,
        driveUrl,
        driveId,
        description,
        label,
        votes: 0,
      };
    });
  }

  function formatVideosToBulkText(videos) {
    if (!Array.isArray(videos)) return '';
    return videos
      .map((v, idx) => {
        const title = String(v.title ?? '').trim();
        const url = String(v.driveUrl || v.url || v.driveId || '').trim();
        const team = String(v.team ?? '').trim();
        const hasLabel = Object.prototype.hasOwnProperty.call(v, 'label');
        const label = hasLabel ? String(v.label ?? '').trim() : `VIDEO #${idx + 1}`;
        const description = String(v.description ?? '').trim();
        if (description) return `${title} | ${url} | ${team} | ${label} | ${description}`;
        if (hasLabel) return `${title} | ${url} | ${team} | ${label}`;
        return team ? `${title} | ${url} | ${team}` : `${title} | ${url}`;
      })
      .join('\n');
  }

  window.VideoHelpers = {
    formatVideoPrimaryKey,
    normalizeVideoId,
    generateNextVideoId,
    extractDriveId,
    extractYouTubeId,
    isValidDriveId,
    isSafeHttpUrl,
    toDrivePreviewUrl,
    toDriveViewUrl,
    toDriveThumbnailUrl,
    getVideoEmbedInfo,
    parseVideoBulkText,
    formatVideosToBulkText,
  };
})();
