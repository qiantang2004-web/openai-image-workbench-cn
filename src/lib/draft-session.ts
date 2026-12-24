export type DraftSession = { key: string; restoreKey: string; release: () => void };

/** Hold a tab-local lease so duplicating a tab cannot overwrite its source draft. */
export async function openDraftSession(mode: 'generate' | 'edit', forceNew = false): Promise<DraftSession> {
    const storageKey = `openimage-draft-key-${mode}`;
    let previous: string | null = null;
    try {
        previous = sessionStorage.getItem(storageKey);
        const legacy = sessionStorage.getItem('openimage-draft-session');
        if (!previous && legacy) previous = `${legacy}:${mode}`;
    } catch {
        // Draft persistence does not depend on sessionStorage availability.
    }
    const freshKey = () => `${crypto.randomUUID()}:${mode}`;
    let key = forceNew ? freshKey() : (previous ?? freshKey());
    let release = () => {};
    if (navigator.locks) {
        const claim = (candidate: string) =>
            new Promise<(() => void) | null>((resolve, reject) => {
                void navigator.locks
                    .request(`openimage-draft:${candidate}`, { ifAvailable: true }, (lock) => {
                        if (!lock) {
                            resolve(null);
                            return;
                        }
                        return new Promise<void>((unlock) => resolve(unlock));
                    })
                    .catch(reject);
            });
        let unlock = await claim(key);
        if (!unlock) {
            key = freshKey();
            unlock = await claim(key);
        }
        if (!unlock) throw new Error('无法取得草稿锁');
        release = unlock;
    } else {
        // Without Web Locks, fork on load rather than risk cross-tab overwrites.
        key = freshKey();
    }
    try {
        sessionStorage.setItem(storageKey, key);
    } catch {
        // A future session can still restore the latest saved draft from IDB.
    }
    return { key, restoreKey: forceNew ? key : (previous ?? key), release };
}
