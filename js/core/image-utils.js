import {CONFIG} from './config.js';
import {formatSupabaseError, getSupabaseClient} from './supabase-client.js';

const MAX_DIMENSION = 1200;

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode image file.'));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export async function validateAndCompressImage(file) {
  if (!file) {
    return {blob: null, error: 'No image selected.'};
  }
  if (!CONFIG.ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return {blob: null, error: 'Unsupported format. Please choose a JPEG, PNG, or WebP image.'};
  }
  if (file.size > 10 * 1024 * 1024) {
    return {blob: null, error: 'Source image is larger than 10 MB. Please choose a smaller file.'};
  }

  let img;
  try {
    img = await loadImageFromFile(file);
  } catch {
    return {blob: null, error: 'Invalid or corrupted image file.'};
  }

  const scale = Math.min(1, MAX_DIMENSION / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {blob: null, error: 'Browser canvas is unavailable for image compression.'};
  }
  ctx.drawImage(img, 0, 0, width, height);

  // Prefer WebP for smaller free-tier storage footprint; fall back to JPEG if unsupported.
  const targetMimes = ['image/webp', 'image/jpeg'];
  for (const mime of targetMimes) {
    for (const quality of [0.82, 0.7, 0.58, 0.45]) {
      const blob = await canvasToBlob(canvas, mime, quality);
      if (blob && blob.size <= CONFIG.MAX_IMAGE_BYTES) {
        return {
          blob,
          mimeType: blob.type || mime,
          extension: (blob.type || mime) === 'image/webp' ? 'webp' : 'jpg',
          sizeBytes: blob.size,
          error: null,
        };
      }
    }
  }

  return {
    blob: null,
    error: 'Image could not be compressed under the 300 KB free-tier limit. Please choose a simpler or smaller image.',
  };
}

export async function uploadQuizImage(file, userId, folder = 'covers') {
  const client = getSupabaseClient();
  if (!client) {
    return {url: null, error: 'Supabase Storage is not configured yet.'};
  }

  const compressed = await validateAndCompressImage(file);
  if (compressed.error || !compressed.blob) {
    return {url: null, error: compressed.error};
  }

  const fileId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const safeFolder = folder === 'questions' ? 'questions' : 'covers';
  const storagePath = `${userId}/${safeFolder}/${fileId}.${compressed.extension}`;

  const {error: uploadErr} = await client.storage.from('quiz-media').upload(storagePath, compressed.blob, {
    contentType: compressed.mimeType,
    cacheControl: '31536000',
    upsert: false,
  });

  if (uploadErr) {
    return {url: null, error: formatSupabaseError(uploadErr, 'Image upload failed.')};
  }

  const {data: publicData} = client.storage.from('quiz-media').getPublicUrl(storagePath);
  return {
    url: publicData?.publicUrl || null,
    sizeBytes: compressed.sizeBytes,
    error: null,
  };
}

const LOCAL_AVATAR_KEY = 'quizmitra_player_avatar';

export function saveLocalPlayerAvatar(url) {
  try {
    if (url) {
      localStorage.setItem(LOCAL_AVATAR_KEY, url);
    } else {
      localStorage.removeItem(LOCAL_AVATAR_KEY);
    }
  } catch {
    // Ignore restricted storage environments.
  }
}

export function loadLocalPlayerAvatar() {
  try {
    return localStorage.getItem(LOCAL_AVATAR_KEY) || '';
  } catch {
    return '';
  }
}

export function clearLocalPlayerAvatar() {
  saveLocalPlayerAvatar('');
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read compressed avatar.'));
    reader.readAsDataURL(blob);
  });
}

async function compressSquareAvatarBlob(file, {size = 256, maxBytes = 150 * 1024} = {}) {
  if (!file) {
    return {blob: null, error: 'No picture selected.'};
  }
  if (!CONFIG.ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return {blob: null, error: 'Please choose a JPEG, PNG, or WebP picture.'};
  }
  if (file.size > 10 * 1024 * 1024) {
    return {blob: null, error: 'Picture is larger than 10 MB. Please choose a smaller image.'};
  }

  let img;
  try {
    img = await loadImageFromFile(file);
  } catch {
    return {blob: null, error: 'Invalid or corrupted image file.'};
  }

  const side = Math.min(img.naturalWidth || size, img.naturalHeight || size);
  const sx = Math.max(0, Math.floor(((img.naturalWidth || side) - side) / 2));
  const sy = Math.max(0, Math.floor(((img.naturalHeight || side) - side) / 2));

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {blob: null, error: 'Browser canvas is unavailable.'};
  }
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

  for (const mime of ['image/webp', 'image/jpeg']) {
    for (const quality of [0.82, 0.7, 0.55, 0.42]) {
      const blob = await canvasToBlob(canvas, mime, quality);
      if (blob && blob.size <= maxBytes) {
        return {
          blob,
          mimeType: blob.type || mime,
          extension: (blob.type || mime) === 'image/webp' ? 'webp' : 'jpg',
          sizeBytes: blob.size,
          error: null,
        };
      }
    }
  }

  return {blob: null, error: 'Could not compress picture small enough. Try another image.'};
}

/**
 * Compresses any client/guest player photo into a compact 128x128 raster data URL (<= 35 KB).
 */
export async function compressClientAvatarDataUrl(file) {
  const compressed = await compressSquareAvatarBlob(file, {size: 128, maxBytes: 35 * 1024});
  if (compressed.error || !compressed.blob) {
    return {url: null, error: compressed.error};
  }
  try {
    const dataUrl = await blobToDataUrl(compressed.blob);
    return {url: dataUrl, sizeBytes: compressed.sizeBytes, error: null};
  } catch {
    return {url: null, error: 'Could not process picture.'};
  }
}

/**
 * Uploads a logged-in user's profile picture to Supabase Storage (quiz-media/<uid>/avatars/...),
 * falling back to a compact compressed data URL if Storage is unavailable.
 */
export async function uploadProfileAvatar(file, userId) {
  const client = getSupabaseClient();
  const compressed = await compressSquareAvatarBlob(file, {size: 256, maxBytes: 150 * 1024});
  if (compressed.error || !compressed.blob) {
    return {url: null, error: compressed.error};
  }

  if (client && userId) {
    const fileId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}`;
    const storagePath = `${userId}/avatars/${fileId}.${compressed.extension}`;
    const {error: uploadErr} = await client.storage.from('quiz-media').upload(storagePath, compressed.blob, {
      contentType: compressed.mimeType,
      cacheControl: '31536000',
      upsert: false,
    });
    if (!uploadErr) {
      const {data: publicData} = client.storage.from('quiz-media').getPublicUrl(storagePath);
      if (publicData?.publicUrl) {
        return {url: publicData.publicUrl, sizeBytes: compressed.sizeBytes, error: null};
      }
    }
  }

  return compressClientAvatarDataUrl(file);
}

