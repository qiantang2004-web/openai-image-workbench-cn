import { IMAGE_THUMBNAIL_SIZE, MAX_IMAGE_FILE_BYTES, MAX_IMAGE_INPUT_PIXELS } from '../upload-limits.ts';
import { ImageRequestError } from './image-errors.ts';
import { inspectImage, withImageProcessing } from './image-processing.ts';
import { isSavedImageFilename } from './image-storage.ts';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const outputDir = path.resolve(process.cwd(), 'generated-images');
const cacheDir = path.join(outputDir, '.thumbnails');
const invalidName = () => new ImageRequestError(400, 'invalid_filename', '图片文件名格式无效。');
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const cachePath = (filename: string, extension: string) =>
    path.join(cacheDir, `${createHash('sha256').update(filename).digest('hex')}.${extension}`);

async function sourceSignature(filename: string) {
    const stat = await fs.lstat(path.join(outputDir, filename), { bigint: true });
    if (!stat.isFile()) throw new ImageRequestError(400, 'invalid_image', '原图不是有效的图片文件。');
    if (stat.size === BigInt(0) || stat.size > BigInt(MAX_IMAGE_FILE_BYTES)) {
        throw new ImageRequestError(413, 'image_too_large', '原图大小超出缩略图处理范围。');
    }
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function removeCache(filename: string) {
    for (const extension of ['webp', 'json']) {
        try {
            await fs.unlink(cachePath(filename, extension));
        } catch (error) {
            if (!isMissing(error)) throw error;
        }
    }
}

/** Read permission is identical to /api/image: local workbench or the authenticated Caddy boundary. */
export function getImageThumbnail(filename: string, signal?: AbortSignal) {
    if (!isSavedImageFilename(filename)) return Promise.reject(invalidName());
    return withImageProcessing(async () => {
        const signature = await sourceSignature(filename);
        const imageCache = cachePath(filename, 'webp');
        const metadataCache = cachePath(filename, 'json');
        try {
            const metadataStat = await fs.lstat(metadataCache);
            const imageStat = await fs.lstat(imageCache);
            if (
                metadataStat.isFile() &&
                metadataStat.size < 1024 &&
                imageStat.isFile() &&
                imageStat.size < 256 * 1024
            ) {
                const metadata = JSON.parse(await fs.readFile(metadataCache, 'utf8'));
                if (metadata.signature === signature && metadata.version === 1) {
                    const cached = await fs.readFile(imageCache);
                    if (
                        cached.toString('ascii', 0, 4) === 'RIFF' &&
                        cached.toString('ascii', 8, 12) === 'WEBP' &&
                        (await sourceSignature(filename)) === signature
                    ) {
                        return cached;
                    }
                }
            }
        } catch {
            /* A missing or damaged cache is replaceable; the original is checked again below. */
        }
        signal?.throwIfAborted();
        // Node accepts long Windows paths, but libvips needs the extended-length namespace explicitly.
        const sourcePath = path.toNamespacedPath(path.join(outputDir, filename));
        await inspectImage(sourcePath);
        const thumbnail = await sharp(sourcePath, { limitInputPixels: MAX_IMAGE_INPUT_PIXELS })
            .timeout({ seconds: 20 })
            .autoOrient()
            .resize(IMAGE_THUMBNAIL_SIZE, IMAGE_THUMBNAIL_SIZE, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 75, effort: 2 })
            .toBuffer();
        signal?.throwIfAborted();
        if ((await sourceSignature(filename)) !== signature)
            throw new ImageRequestError(409, 'image_changed', '原图已变化，请重新加载预览。');
        const temporaryImage = `${imageCache}.${randomUUID()}.tmp`;
        const temporaryMetadata = `${metadataCache}.${randomUUID()}.tmp`;
        try {
            await fs.mkdir(cacheDir, { recursive: true });
            await fs.writeFile(temporaryImage, thumbnail, { flag: 'wx' });
            await fs.writeFile(temporaryMetadata, JSON.stringify({ version: 1, signature }), { flag: 'wx' });
            await fs.rename(temporaryImage, imageCache);
            await fs.rename(temporaryMetadata, metadataCache);
        } catch {
            /* A read-only cache must not prevent viewing a valid original. */
        } finally {
            await fs.unlink(temporaryImage).catch(() => undefined);
            await fs.unlink(temporaryMetadata).catch(() => undefined);
        }
        // Deletion can happen outside this process, too. Never knowingly serve an orphaned cache.
        try {
            if ((await sourceSignature(filename)) !== signature)
                throw new ImageRequestError(409, 'image_changed', '原图已变化，请重新加载预览。');
        } catch (error) {
            await removeCache(filename).catch(() => undefined);
            throw error;
        }
        return thumbnail;
    }, signal);
}

/** Share the decode queue so an in-flight thumbnail cannot recreate cache files after deletion. */
export function deleteImageWithThumbnail(filename: string) {
    if (!isSavedImageFilename(filename)) return Promise.reject(invalidName());
    return withImageProcessing(async () => {
        try {
            await fs.unlink(path.join(outputDir, filename));
        } catch (error) {
            if (!isMissing(error)) throw error;
        }
        await removeCache(filename);
    });
}
