import { v2 as cloudinary } from 'cloudinary';
import { env } from '../../config/env';
import { Property } from '../../models/Property';
import { isOwnPhoto, UPLOAD_FOLDER } from '../../utils/photoUrls';

const BATCH = 100; // Cloudinary's limit per request

// ".../image/upload/v123/estateai/listings/abc.jpg" -> "estateai/listings/abc"
export function publicIdOf(url: string): string | null {
  const cloudName = env.CLOUDINARY_CLOUD_NAME;
  if (!cloudName || !isOwnPhoto(url, cloudName)) return null;
  const path = decodeURIComponent(new URL(url).pathname);
  const start = path.indexOf(`/${UPLOAD_FOLDER}/`);
  return path.slice(start + 1).replace(/\.[^./]+$/, '');
}

// Deletes photos from Cloudinary once the listings that used them are gone.
// Only photos uploaded through EstateAI are touched, and never one that
// another listing still shows. Best effort: a failure is logged and leaves
// an orphaned file, but never stops the deletion the person asked for. Call
// it AFTER the listings have been removed from the database.
export async function deleteUnusedPhotos(urls: string[]): Promise<void> {
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = env;
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET || urls.length === 0) return;

  try {
    const candidates = [...new Set(urls)];
    const stillUsed = new Set(await Property.distinct('media', { media: { $in: candidates } }));
    const publicIds = candidates
      .filter((url) => !stillUsed.has(url))
      .map(publicIdOf)
      .filter((id): id is string => id !== null);
    if (publicIds.length === 0) return;

    cloudinary.config({
      cloud_name: CLOUDINARY_CLOUD_NAME,
      api_key: CLOUDINARY_API_KEY,
      api_secret: CLOUDINARY_API_SECRET,
      secure: true,
    });
    for (let i = 0; i < publicIds.length; i += BATCH) {
      await cloudinary.api.delete_resources(publicIds.slice(i, i + BATCH), { resource_type: 'image', invalidate: true });
    }
  } catch (err) {
    console.error('Could not delete photos from Cloudinary:', err);
  }
}
