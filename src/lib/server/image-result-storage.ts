import type { ApiImage, ImageStorageMode } from '../history-types.ts';
import { isImageBase64 } from '../image-base64.ts';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const outputDir = path.resolve(process.cwd(), 'generated-images');

/** A disk failure must not discard an already-generated, potentially billed image. */
export async function saveGeneratedImage(
    base64: string | undefined,
    outputFormat: string,
    storageMode: ImageStorageMode
): Promise<ApiImage | null> {
    if (!isImageBase64(base64)) return null;
    const filename = `${randomUUID()}.${outputFormat}`;
    const image = { filename, output_format: outputFormat, storageMode };
    if (storageMode === 'indexeddb') return { ...image, b64_json: base64 };
    const filePath = path.join(outputDir, filename);
    let file: Awaited<ReturnType<typeof fs.open>> | undefined;
    let ownsFile = false;
    try {
        await fs.mkdir(outputDir, { recursive: true });
        file = await fs.open(filePath, 'wx');
        ownsFile = true;
        await file.writeFile(Buffer.from(base64, 'base64'));
        await file.close();
        file = undefined;
        return { ...image, path: `/api/image/${filename}` };
    } catch {
        await file?.close().catch(() => undefined);
        let cleanupFailed = false;
        if (ownsFile) {
            try {
                await fs.unlink(filePath);
            } catch (error) {
                cleanupFailed = (error as NodeJS.ErrnoException).code !== 'ENOENT';
            }
        }
        return {
            ...image,
            storageMode: 'indexeddb',
            b64_json: base64,
            warning: {
                code: 'filesystem_save_failed',
                message: `服务器图片保存失败，已转为浏览器保存，请及时下载。${cleanupFailed ? '服务器未能清理本次未完成文件，请检查图片目录权限。' : ''}`
            }
        };
    }
}
