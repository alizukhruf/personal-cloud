/** Shared client-side image helpers (avatars and appearance wallpapers). */

export function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That image could not be read.'));
    };
    image.src = url;
  });
}

function renderScaled(image, maxWidth, maxHeight, quality) {
  const scale = Math.min(1, maxWidth / image.naturalWidth, maxHeight / image.naturalHeight);
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context.imageSmoothingQuality) context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', quality);
}

/** Crop to a square and keep the stored avatar comfortably below the API limit. */
export async function prepareAvatar(file) {
  const image = await loadImage(file);
  const size = 320;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  context.fillStyle = '#08111f';
  context.fillRect(0, 0, size, size);
  const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
  return canvas.toDataURL('image/jpeg', 0.86);
}

const WALLPAPER_STEPS = [
  { maxWidth: 1920, maxHeight: 1200, quality: 0.82 },
  { maxWidth: 1600, maxHeight: 1000, quality: 0.78 },
  { maxWidth: 1280, maxHeight: 800, quality: 0.72 },
  { maxWidth: 1024, maxHeight: 640, quality: 0.66 },
];

/**
 * Shrink an uploaded wallpaper until it fits the settings body limit.
 * The result is a JPEG data URL, so it stores inline with the user settings.
 */
export async function prepareBackgroundImage(file, limit = 900_000) {
  const image = await loadImage(file);
  let smallest = '';
  for (const step of WALLPAPER_STEPS) {
    const dataUrl = renderScaled(image, step.maxWidth, step.maxHeight, step.quality);
    if (dataUrl.length <= limit) return dataUrl;
    smallest = dataUrl;
  }
  if (smallest && smallest.length <= limit * 1.15) return smallest;
  throw new Error('That picture is too detailed to store. Try a smaller or simpler image.');
}
