import { MAX_EDIT_IMAGES } from './models.ts';
import { ALLOWED_IMAGE_MIME_TYPES, MAX_IMAGE_PAYLOAD_BYTES } from './upload-limits.ts';

type UploadFile = Pick<File, 'name' | 'type' | 'size'>;

/** Validate before allocating previews or submitting a billable edit request. */
export function validateImageUploads(
    images: readonly UploadFile[],
    mask: UploadFile | null = null,
    maxImages = MAX_EDIT_IMAGES
): string | null {
    if (images.length > maxImages) return `最多只能选择 ${maxImages} 张参考图片。`;
    for (const image of images) {
        if (!(ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(image.type)) {
            return `图片「${image.name}」格式不支持，请选择 PNG、JPEG 或 WebP。`;
        }
        if (image.size === 0) return `图片「${image.name}」为空，请重新选择。`;
    }
    if (mask && (mask.type !== 'image/png' || mask.size === 0)) {
        return '蒙版必须是非空的 PNG 图片。';
    }
    const totalBytes = images.reduce((total, image) => total + image.size, mask?.size ?? 0);
    if (totalBytes > MAX_IMAGE_PAYLOAD_BYTES) {
        return `参考图片与蒙版的总大小不得超过 ${MAX_IMAGE_PAYLOAD_BYTES / 1024 / 1024} MiB，请压缩图片或减少张数。`;
    }
    return null;
}
