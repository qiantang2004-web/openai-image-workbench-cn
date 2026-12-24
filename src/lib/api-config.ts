export type ApiConfigSource = 'local' | 'env' | 'none';

/** Safe to send to the browser. Never add credentials to this type. */
export type ApiConfigStatus = {
    configured: boolean;
    source: ApiConfigSource;
    storageMode?: 'fs' | 'indexeddb';
};
