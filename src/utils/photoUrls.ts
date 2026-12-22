import { env } from '../config/env';
import { ApiError } from './ApiError';

// Uploads are signed with this folder (modules/uploads/upload.service.ts).
export const UPLOAD_FOLDER = 'estateai/listings';

export function isOwnPhoto(raw: string, cloudName: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.hostname === 'res.cloudinary.com' &&
    !url.username &&
    !url.password &&
    !url.port &&
    url.pathname.startsWith(`/${cloudName}/image/upload/`) &&
    url.pathname.includes(`/${UPLOAD_FOLDER}/`)
  );
}

// Photos must have been uploaded through EstateAI. Addresses a listing
// already has stay allowed, so older listings can still be edited. Skipped
// when Cloudinary isn't configured, as there is nothing to compare with.
export function assertOwnPhotos(urls: string[], alreadySaved: string[] = []): void {
  const cloudName = env.CLOUDINARY_CLOUD_NAME;
  if (!cloudName) return;
  for (const url of urls) {
    if (alreadySaved.includes(url)) continue;
    if (!isOwnPhoto(url, cloudName)) {
      throw ApiError.badRequest('Photos must be uploaded through EstateAI. Please upload the photo instead of using a link.');
    }
  }
}
