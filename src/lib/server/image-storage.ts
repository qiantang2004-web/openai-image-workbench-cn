/** Resolve storage on the server; clients use the mode returned with each result. */
export function getImageStorageMode(): 'fs' | 'indexeddb' {
    const explicitMode = process.env.NEXT_PUBLIC_IMAGE_STORAGE_MODE;
    if (explicitMode === 'fs' || explicitMode === 'indexeddb') return explicitMode;
    return process.env.VERCEL === '1' ? 'indexeddb' : 'fs';
}

/** Only generated image basenames are addressable, including legacy timestamp names. */
export function isSavedImageFilename(filename: string): boolean {
    return filename.length <= 255 && /^[a-z0-9][a-z0-9_-]*\.(?:png|jpe?g|webp)$/i.test(filename);
}
