// app/lib/receipts/receiptImage.ts
//
// A phone camera photo is 3–8 MB. A receipt is legible at a fraction of that,
// so before anything is uploaded or read the photo is redrawn at most 1600
// pixels on its long side and saved as a JPEG at 70% quality — a few hundred
// kilobytes, which uploads on a weak connection and stays well under the
// bucket's 5 MB limit.

const MAX_SIDE = 1600;
const QUALITY = 0.7;

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That file is not a photo this phone can open.'));
    };
    img.src = url;
  });
}

/** The photo, resized and saved as JPEG. Throws when it is not an image. */
export async function compressReceiptPhoto(file: Blob): Promise<Blob> {
  const img = await loadImage(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This phone could not prepare the photo.');
  // White behind a transparent screenshot, which JPEG would otherwise turn black.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY));
  if (!blob) throw new Error('This phone could not prepare the photo.');
  return blob;
}

/** The JPEG as base64, for handing to the phone's text reader. */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the photo.'));
    reader.readAsDataURL(blob);
  });
}
