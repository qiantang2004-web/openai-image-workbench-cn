import { db, type ImageDB } from './db.ts';
import { historyImageStorage, type FileIdentity, type HistoryMetadata } from './history-types.ts';
import { decodeBase64, encodeBase64 } from './image-base64.ts';
import { readImageBlob } from './image-response.ts';
import { MAX_IMAGE_INPUT_DIMENSION, MAX_IMAGE_INPUT_PIXELS } from './upload-limits.ts';
import Dexie from 'dexie';

export const MAX_BACKUP_JSON_BYTES = 48 * 1024 * 1024;
export const MAX_BACKUP_IMAGE_BYTES = 32 * 1024 * 1024;
export const MAX_BACKUP_RECORDS = 20;
const MAX_BACKUP_IMAGES = 320;
const FORMAT = 'openimage-library';
type BackupHistory = HistoryMetadata & { favorite?: 0 | 1 };
type BackupImage = { filename: string; mime: string; size: number; sha256: string; base64: string };
type BackupDocument = {
    format: typeof FORMAT;
    version: 1;
    createdAt: number;
    history: BackupHistory[];
    images: BackupImage[];
};
export type BackupCursor = { timestamp: number; id: string };
export type BackupSummary = { records: number; images: number; bytes: number; oldest: number; newest: number };
export type PreparedBackup = { readonly summary: Readonly<BackupSummary> };
const preparedBackups = new WeakMap<
    PreparedBackup,
    { history: BackupHistory[]; images: Map<string, { blob: Blob; checksum: string }> }
>();

function invalid(message: string): never {
    throw new Error(message);
}
function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('备份中的记录格式不正确。');
    return value as Record<string, unknown>;
}
function exactKeys(value: Record<string, unknown>, keys: string[]) {
    if (Object.keys(value).some((key) => !keys.includes(key)))
        invalid('备份包含不支持的字段，请使用工作台导出的作品备份。');
}
function text(value: unknown, maximum: number, label: string, allowEmpty = false): string {
    if (typeof value !== 'string' || value.length > maximum || (!allowEmpty && !value.length))
        invalid(`${label}格式不正确。`);
    return value;
}
function number(value: unknown, maximum: number, label: string, integer = true): number {
    if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > maximum ||
        (integer && !Number.isSafeInteger(value))
    )
        invalid(`${label}格式不正确。`);
    return value;
}
function choice<const T extends string>(value: unknown, choices: readonly T[], label: string): T {
    if (!choices.includes(value as T)) invalid(`${label}格式不正确。`);
    return value as T;
}
function fileIdentity(value: unknown): FileIdentity {
    const file = object(value);
    exactKeys(file, ['name', 'size', 'type', 'lastModified']);
    return {
        name: text(file.name, 1024, '参考图名称'),
        size: number(file.size, Number.MAX_SAFE_INTEGER, '参考图大小'),
        type: text(file.type, 128, '参考图类型', true),
        lastModified: number(file.lastModified, 8_640_000_000_000_000, '参考图时间')
    };
}
function imageMime(filename: unknown): string {
    if (
        typeof filename !== 'string' ||
        filename.length > 255 ||
        !/^[a-zA-Z0-9_-]+\.(png|jpeg|jpg|webp)$/.test(filename)
    )
        invalid('备份中的图片文件名不安全或不受支持。');
    return filename.endsWith('.png') ? 'image/png' : filename.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
}

/** Explicit picking prevents configuration, credentials, URLs or future draft fields entering a backup. */
function historyRecord(raw: unknown, strict = true): BackupHistory {
    const row = object(raw);
    choice(row.storageModeUsed, ['fs', 'indexeddb'], '存储位置');
    if (strict)
        exactKeys(row, [
            'id',
            'timestamp',
            'images',
            'storageModeUsed',
            'durationMs',
            'quality',
            'background',
            'moderation',
            'prompt',
            'mode',
            'costDetails',
            'output_format',
            'model',
            'parameters',
            'favorite'
        ]);
    if (!Array.isArray(row.images) || !row.images.length || row.images.length > MAX_BACKUP_IMAGES)
        invalid('作品的图片列表不正确。');
    const names = new Set<string>();
    const images = row.images.map((value) => {
        const image = object(value);
        if (image.storageMode !== undefined) choice(image.storageMode, ['fs', 'indexeddb'], '图片存储位置');
        if (image.persisted !== undefined && typeof image.persisted !== 'boolean') invalid('图片保存状态不正确。');
        if (strict) exactKeys(image, ['filename', 'storageMode', 'persisted']);
        imageMime(image.filename);
        const filename = image.filename as string;
        if (names.has(filename)) invalid('同一作品中存在重复图片。');
        names.add(filename);
        return { filename, storageMode: 'indexeddb' as const, persisted: true };
    });
    let costDetails: HistoryMetadata['costDetails'] = null;
    if (row.costDetails !== null) {
        const cost = object(row.costDetails);
        if (strict)
            exactKeys(cost, ['estimated_cost_usd', 'text_input_tokens', 'image_input_tokens', 'image_output_tokens']);
        costDetails = {
            estimated_cost_usd: number(cost.estimated_cost_usd, Number.MAX_SAFE_INTEGER, '费用', false),
            text_input_tokens: number(cost.text_input_tokens, Number.MAX_SAFE_INTEGER, '输入用量'),
            image_input_tokens: number(cost.image_input_tokens, Number.MAX_SAFE_INTEGER, '图片输入用量'),
            image_output_tokens: number(cost.image_output_tokens, Number.MAX_SAFE_INTEGER, '图片输出用量')
        };
    }
    const result: BackupHistory = {
        id: text(row.id, 8192, '作品编号'),
        timestamp: number(row.timestamp, 8_640_000_000_000_000, '作品时间'),
        images,
        storageModeUsed: 'indexeddb',
        durationMs: number(row.durationMs, Number.MAX_SAFE_INTEGER, '耗时', false),
        quality: choice(row.quality, ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], '质量'),
        background: choice(row.background, ['auto', 'opaque', 'transparent'], '背景'),
        moderation: choice(row.moderation, ['auto', 'low'], '审核级别'),
        prompt: text(row.prompt, 64_000, '提示词', true),
        mode: choice(row.mode, ['generate', 'edit'], '创作模式'),
        costDetails
    };
    if (row.output_format !== undefined)
        result.output_format = choice(row.output_format, ['png', 'jpeg', 'webp'], '输出格式');
    if (row.model !== undefined) result.model = text(row.model, 256, '模型');
    if (row.favorite !== undefined) {
        if (row.favorite !== 0 && row.favorite !== 1) invalid('收藏状态不正确。');
        result.favorite = row.favorite;
    } else result.favorite = 0;
    if (row.parameters !== undefined) {
        const parameters = object(row.parameters);
        if (strict)
            exactKeys(parameters, [
                'size',
                'n',
                'output_compression',
                'stream',
                'partial_images',
                'references',
                'mask'
            ]);
        if (
            typeof parameters.stream !== 'boolean' ||
            !Array.isArray(parameters.references) ||
            parameters.references.length > 16
        )
            invalid('作品参数不正确。');
        const count = number(parameters.n, 100, '生成数量');
        if (!count) invalid('生成数量不正确。');
        result.parameters = {
            size: text(parameters.size, 128, '图片尺寸'),
            n: count,
            stream: parameters.stream,
            references: parameters.references.map(fileIdentity)
        };
        if (parameters.output_compression !== undefined)
            result.parameters.output_compression = number(parameters.output_compression, 100, '压缩率');
        if (parameters.partial_images !== undefined)
            result.parameters.partial_images = number(parameters.partial_images, 100, '预览数量');
        if (parameters.mask !== undefined) result.parameters.mask = fileIdentity(parameters.mask);
    }
    return result;
}

async function checksum(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function decode(base64: unknown, size: number): Uint8Array<ArrayBuffer> {
    if (
        typeof base64 !== 'string' ||
        base64.length !== Math.ceil(size / 3) * 4 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
    )
        invalid('图片的 base64 数据或字节数不正确。');
    const bytes = decodeBase64(base64);
    // The alphabet and length have been checked. Only unused bits in the last
    // padded quartet can represent the same bytes with a noncanonical encoding.
    const tail = size % 3;
    if (bytes.length !== size || (tail && encodeBase64(bytes.subarray(-tail)) !== base64.slice(-4)))
        invalid('图片编码不规范或数据不完整。');
    return bytes;
}
async function verifyImage(blob: Blob, bytes: Uint8Array<ArrayBuffer>, filename: string) {
    const mime = imageMime(filename);
    if (blob.type !== mime || blob.size === 0 || blob.size > MAX_BACKUP_IMAGE_BYTES)
        invalid(`图片「${filename}」类型、大小不正确或超过 32 MiB。`);
    const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
    const valid =
        mime === 'image/png'
            ? bytes.length >= 24 &&
              bytes[0] === 137 &&
              ascii(1, 4) === 'PNG' &&
              bytes[4] === 13 &&
              bytes[5] === 10 &&
              bytes[6] === 26 &&
              bytes[7] === 10 &&
              ascii(12, 16) === 'IHDR'
            : mime === 'image/jpeg'
              ? bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
              : bytes.length >= 20 &&
                ascii(0, 4) === 'RIFF' &&
                ascii(8, 12) === 'WEBP' &&
                ['VP8 ', 'VP8L', 'VP8X'].includes(ascii(12, 16));
    if (!valid) invalid(`图片「${filename}」的内容与扩展名/MIME 不一致。`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let width = 0;
    let height = 0;
    if (mime === 'image/png') {
        width = view.getUint32(16);
        height = view.getUint32(20);
    } else if (mime === 'image/webp') {
        if (view.getUint32(4, true) + 8 !== bytes.length) invalid(`图片「${filename}」的 WebP 数据不完整。`);
        const chunk = ascii(12, 16);
        if (chunk === 'VP8X' && bytes.length >= 30) {
            width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16);
            height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16);
        } else if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
            const dimensions = view.getUint32(21, true);
            width = (dimensions & 0x3fff) + 1;
            height = ((dimensions >>> 14) & 0x3fff) + 1;
        } else if (
            chunk === 'VP8 ' &&
            bytes.length >= 30 &&
            bytes[23] === 0x9d &&
            bytes[24] === 1 &&
            bytes[25] === 0x2a
        ) {
            width = view.getUint16(26, true) & 0x3fff;
            height = view.getUint16(28, true) & 0x3fff;
        }
    } else {
        let offset = 2;
        while (offset + 3 < bytes.length) {
            if (bytes[offset++] !== 0xff) break;
            while (bytes[offset] === 0xff) offset++;
            const marker = bytes[offset++];
            if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
            if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) continue;
            const length = view.getUint16(offset);
            if (length < 2 || offset + length > bytes.length) break;
            if (
                [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) &&
                length >= 8
            ) {
                height = view.getUint16(offset + 3);
                width = view.getUint16(offset + 5);
                break;
            }
            offset += length;
        }
    }
    if (
        !width ||
        !height ||
        width > MAX_IMAGE_INPUT_DIMENSION ||
        height > MAX_IMAGE_INPUT_DIMENSION ||
        width * height > MAX_IMAGE_INPUT_PIXELS
    )
        invalid(
            `图片「${filename}」尺寸不正确或超过 ${MAX_IMAGE_INPUT_DIMENSION} 边长 / ${MAX_IMAGE_INPUT_PIXELS / 1_000_000} MP 限制。`
        );
    if (typeof createImageBitmap !== 'function')
        invalid('当前浏览器不支持原图解码校验，请使用较新的浏览器进行备份或导入。');
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(blob);
    } catch {
        invalid(`图片「${filename}」无法完整解码，不能导入或备份。`);
    }
    try {
        if (!(
            (bitmap.width === width && bitmap.height === height) ||
            (bitmap.width === height && bitmap.height === width)
        ))
            invalid(`图片「${filename}」的实际尺寸与文件头不一致。`);
    } finally {
        bitmap.close();
    }
}

export async function exportHistoryBatch(
    options: {
        cursor?: BackupCursor;
        before?: number;
        limit?: number;
        getTemporaryUrl?: (filename: string, id: string) => string | undefined;
    },
    store: ImageDB = db
) {
    const limit = options.limit ?? 5;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BACKUP_RECORDS) invalid('每批作品数量应为 1–20。');
    const before = options.before ?? Date.now();
    number(before, 8_640_000_000_000_000, '导出截止时间');
    const { cursor } = options;
    const range =
        cursor && cursor.timestamp <= before
            ? store.history.where('[timestamp+id]').below([cursor.timestamp, cursor.id])
            : store.history.where('timestamp').belowOrEqual(before);
    const rows = await range
        .reverse()
        .limit(limit + 1)
        .toArray();
    if (!rows.length) invalid('此范围没有可导出的作品。');
    const selected = rows.slice(0, limit);
    const history = selected.map((row) => historyRecord(row, false));
    const images = new Map<string, BackupImage>();
    const verifiedSources = new Set<string>();
    let total = 0;
    for (const row of selected) {
        for (const image of row.images) {
            const existing = images.get(image.filename);
            imageMime(image.filename);
            let blob: Blob | undefined;
            const mode = historyImageStorage(image, row);
            const temporaryUrl = mode === 'indexeddb' ? options.getTemporaryUrl?.(image.filename, row.id) : undefined;
            const source = temporaryUrl ?? `${mode}:${image.filename}`;
            if (verifiedSources.has(source)) continue;
            if (mode === 'indexeddb' && !temporaryUrl) blob = (await store.images.get(image.filename))?.blob;
            if (!blob && (mode === 'fs' || temporaryUrl)) {
                const url = temporaryUrl ?? `/api/image/${encodeURIComponent(image.filename)}`;
                const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
                blob = await readImageBlob(
                    response,
                    existing ? MAX_BACKUP_IMAGE_BYTES : MAX_BACKUP_IMAGE_BYTES - total,
                    {
                        unavailable: `无法读取原图「${image.filename}」（HTTP ${response.status}），本批未导出。`,
                        tooLarge: '本批原图超过 32 MiB，请减少每批作品数量。'
                    }
                );
            }
            if (!blob) invalid(`原图「${image.filename}」已丢失或尚未保存，本批未导出；请先恢复原图或缩小导出范围。`);
            if (blob.size > MAX_BACKUP_IMAGE_BYTES || (!existing && total + blob.size > MAX_BACKUP_IMAGE_BYTES))
                invalid('本批原图超过 32 MiB，请减少每批作品数量；单条作品过大时请逐图下载。');
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const digest = await checksum(bytes);
            if (existing) {
                if (existing.size !== blob.size || existing.mime !== blob.type || existing.sha256 !== digest)
                    invalid(`不同存储位置的同名图片「${image.filename}」内容冲突，本批未导出。`);
                verifiedSources.add(source);
                continue;
            }
            if (images.size >= MAX_BACKUP_IMAGES) invalid('本批图片超过 320 张，请减少每批作品数量。');
            await verifyImage(blob, bytes, image.filename);
            verifiedSources.add(source);
            total += blob.size;
            images.set(image.filename, {
                filename: image.filename,
                mime: blob.type,
                size: blob.size,
                sha256: digest,
                base64: encodeBase64(bytes)
            });
        }
    }
    const document: BackupDocument = {
        format: FORMAT,
        version: 1,
        createdAt: Date.now(),
        history,
        images: [...images.values()]
    };
    const blob = new Blob([JSON.stringify(document)], { type: 'application/json' });
    if (blob.size > MAX_BACKUP_JSON_BYTES) invalid('备份文件超过 48 MiB，请减少每批作品数量。');
    const last = selected.at(-1)!;
    return {
        blob,
        filename: `openimage-works-${selected[0].timestamp}-${last.timestamp}.json`,
        records: history.length,
        images: images.size,
        bytes: total,
        nextCursor: rows.length > limit ? { timestamp: last.timestamp, id: last.id } : null
    };
}

export async function readHistoryBackup(file: Blob): Promise<PreparedBackup> {
    if (!file.size || file.size > MAX_BACKUP_JSON_BYTES) invalid('请选择不超过 48 MiB 的作品 JSON 备份。');
    let source: unknown;
    try {
        source = JSON.parse(await file.text());
    } catch {
        invalid('无法读取 JSON 备份，文件可能已损坏。');
    }
    const document = object(source);
    exactKeys(document, ['format', 'version', 'createdAt', 'history', 'images']);
    if (document.format !== FORMAT || document.version !== 1) invalid('不支持此备份格式或版本。');
    number(document.createdAt, 8_640_000_000_000_000, '备份时间');
    if (
        !Array.isArray(document.history) ||
        !document.history.length ||
        document.history.length > MAX_BACKUP_RECORDS ||
        !Array.isArray(document.images) ||
        !document.images.length ||
        document.images.length > MAX_BACKUP_IMAGES
    )
        invalid('备份中的作品或图片数量不正确。');
    const history = document.history.map((row) => historyRecord(row));
    if (new Set(history.map((row) => row.id)).size !== history.length) invalid('备份包含重复的作品编号。');
    const images = new Map<string, { blob: Blob; checksum: string }>();
    let total = 0;
    for (const value of document.images) {
        const image = object(value);
        exactKeys(image, ['filename', 'mime', 'size', 'sha256', 'base64']);
        const mime = imageMime(image.filename);
        const filename = image.filename as string;
        if (image.mime !== mime || images.has(filename)) invalid('备份包含重复图片或不匹配的图片类型。');
        const size = number(image.size, MAX_BACKUP_IMAGE_BYTES, '图片大小');
        total += size;
        if (total > MAX_BACKUP_IMAGE_BYTES) invalid('备份原图总大小超过 32 MiB。');
        const bytes = decode(image.base64, size);
        if (
            typeof image.sha256 !== 'string' ||
            !/^[a-f0-9]{64}$/.test(image.sha256) ||
            (await checksum(bytes)) !== image.sha256
        )
            invalid(`图片「${filename}」校验失败，文件可能已损坏。`);
        const blob = new Blob([bytes], { type: mime });
        await verifyImage(blob, bytes, filename);
        images.set(filename, { blob, checksum: image.sha256 });
    }
    const referenced = new Set(history.flatMap((row) => row.images.map((image) => image.filename)));
    if (referenced.size !== images.size || [...referenced].some((filename) => !images.has(filename)))
        invalid('备份缺少原图或含有未关联图片，不能作为完整作品导入。');
    const summary = Object.freeze({
        records: history.length,
        images: images.size,
        bytes: total,
        oldest: Math.min(...history.map((row) => row.timestamp)),
        newest: Math.max(...history.map((row) => row.timestamp))
    });
    const prepared = Object.freeze({ summary });
    preparedBackups.set(prepared, { history, images });
    return prepared;
}

export async function importHistoryBackup(prepared: PreparedBackup, store: ImageDB = db) {
    const contents = preparedBackups.get(prepared);
    if (!contents) invalid('请先选择并校验作品备份。');
    return store.transaction('rw', store.history, store.images, store.thumbnails, async () => {
        const missing = new Set<string>();
        for (const [filename, image] of contents.images) {
            const current = await store.images.get(filename);
            if (!current) {
                missing.add(filename);
                continue;
            }
            if (
                current.blob.size !== image.blob.size ||
                current.blob.type !== image.blob.type ||
                (await Dexie.waitFor(current.blob.arrayBuffer().then((buffer) => checksum(new Uint8Array(buffer))))) !==
                    image.checksum
            )
                invalid(`图片「${filename}」已存在且内容不同，未导入任何作品。`);
        }
        let imported = 0;
        let skipped = 0;
        for (const row of contents.history) {
            const existing = await store.history.get(row.id);
            let changed =
                !existing ||
                existing.images.some(
                    (image) => historyImageStorage(image, existing) !== 'indexeddb' || image.persisted === false
                );
            if (existing) {
                if (JSON.stringify(historyRecord(existing, false)) !== JSON.stringify(row))
                    invalid(`作品「${row.id}」已存在且内容不同，未导入任何作品。`);
            }
            for (const image of row.images) {
                if (missing.delete(image.filename)) {
                    await store.thumbnails.delete(image.filename);
                    await store.images.add({
                        filename: image.filename,
                        blob: contents.images.get(image.filename)!.blob
                    });
                    changed = true;
                }
            }
            if (changed) {
                await store.history.put({ ...existing, ...row });
                imported++;
            } else skipped++;
        }
        return { imported, skipped };
    });
}

export type BrowserStorageStatus = {
    estimateSupported: boolean;
    persistSupported: boolean;
    usage?: number;
    quota?: number;
    persisted?: boolean;
    error?: string;
};
export async function readBrowserStorageStatus(
    storage: StorageManager | undefined = globalThis.navigator?.storage
): Promise<BrowserStorageStatus> {
    const result: BrowserStorageStatus = {
        estimateSupported: typeof storage?.estimate === 'function',
        persistSupported: typeof storage?.persist === 'function' && typeof storage?.persisted === 'function'
    };
    const outcomes = await Promise.allSettled([
        result.estimateSupported ? storage!.estimate() : undefined,
        result.persistSupported ? storage!.persisted() : undefined
    ]);
    if (outcomes[0].status === 'fulfilled' && outcomes[0].value) {
        const { usage, quota } = outcomes[0].value;
        if (typeof usage === 'number' && Number.isFinite(usage)) result.usage = usage;
        if (typeof quota === 'number' && Number.isFinite(quota)) result.quota = quota;
    }
    if (outcomes[1].status === 'fulfilled' && typeof outcomes[1].value === 'boolean')
        result.persisted = outcomes[1].value;
    if (outcomes.some((outcome) => outcome.status === 'rejected'))
        result.error = '浏览器未能提供完整的存储状态，请稍后刷新。';
    return result;
}
