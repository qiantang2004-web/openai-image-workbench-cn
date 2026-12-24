import { expect, test, type Page } from '@playwright/test';

async function mockWorkbench(page: Page) {
    await page.route('**/api/**', (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/config')
            return route.fulfill({ json: { configured: true, source: 'env', storageMode: 'indexeddb' } });
        if (pathname === '/api/auth-status') return route.fulfill({ json: { passwordRequired: false } });
        if (pathname.startsWith('/api/thumbnail/')) return route.fulfill({ status: 404, body: '' });
        return route.fulfill({ status: 503, json: { error: 'unexpected test request' } });
    });
}
async function saved(page: Page) {
    await expect(page.locator('.studio-draft-status')).toContainText('草稿已保存');
}
async function source(page: Page) {
    const data = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 1024;
        canvas.height = 768;
        const c = canvas.getContext('2d')!;
        c.fillStyle = '#8a9282';
        c.fillRect(0, 0, canvas.width, canvas.height);
        return canvas.toDataURL().split(',')[1];
    });
    return Buffer.from(data, 'base64');
}
test.beforeEach(async ({ page }) => {
    await mockWorkbench(page);
    await page.goto('/');
    await saved(page);
});

test('both drafts restore text, parameters and original reference bytes without generating', async ({ page }) => {
    let requests = 0;
    await page.route('**/api/images', (route) => {
        requests++;
        return route.fulfill({ status: 503, json: { error: 'must not generate' } });
    });
    await page.locator('#prompt').fill('应当恢复的文生图草稿');
    await page.getByRole('radio', { name: '3:2 画面尺寸', exact: true }).click();
    await saved(page);
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    await page.locator('#edit-prompt').fill('编辑草稿也独立保存');
    const original = await source(page);
    await page
        .locator('#image-files-input')
        .setInputFiles({ name: 'draft-source.png', mimeType: 'image/png', buffer: original });
    await saved(page);
    await page.reload();
    await saved(page);
    await expect(page.locator('#prompt')).toHaveValue('应当恢复的文生图草稿');
    await expect(
        page.getByRole('radio', { name: '3:2 画面尺寸', exact: true }).filter({ visible: true })
    ).toHaveAttribute('data-state', 'on');
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    await expect(page.locator('#edit-prompt')).toHaveValue('编辑草稿也独立保存');
    const reference = page.getByAltText('第 1 张参考图片预览', { exact: true });
    await expect(reference).toBeVisible();
    const bytes = await reference.evaluate(async (element: HTMLImageElement) =>
        Array.from(new Uint8Array(await (await fetch(element.src)).arrayBuffer()))
    );
    expect(Buffer.from(bytes)).toEqual(original);
    expect(requests).toBe(0);
    await page.getByRole('button', { name: '清空草稿', exact: true }).click();
    await page.getByRole('button', { name: '确认清空草稿', exact: true }).click();
    await saved(page);
    await page.reload();
    await saved(page);
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    await expect(page.locator('#edit-prompt')).toHaveValue('');
    await expect(reference).toHaveCount(0);
});

test('draft write failures remain visible and explicit retry persists the latest content', async ({ page }) => {
    await page.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        (window as Window & { allowDraftWrites?: () => void }).allowDraftWrites = () => {
            IDBObjectStore.prototype.put = put;
        };
        IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
            if (this.name === 'drafts') throw new DOMException('draft quota', 'QuotaExceededError');
            return key === undefined ? put.call(this, value) : put.call(this, value, key);
        };
    });
    await page.locator('#prompt').fill('失败之后仍要保留的草稿');
    await expect(page.getByText(/文生图：草稿保存失败/)).toBeVisible();
    await page.evaluate(() => (window as Window & { allowDraftWrites?: () => void }).allowDraftWrites!());
    await page.getByRole('button', { name: '重试草稿', exact: true }).click();
    await saved(page);
    await page.reload();
    await saved(page);
    await expect(page.locator('#prompt')).toHaveValue('失败之后仍要保留的草稿');
});

test('reloading an unchanged draft does not rewrite either mode or change its recency', async ({ page }) => {
    await page.locator('#prompt').fill('只读恢复');
    await saved(page);
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    await page
        .locator('#image-files-input')
        .setInputFiles({ name: 'original.png', mimeType: 'image/png', buffer: await source(page) });
    await page.locator('#edit-prompt').fill('原始编辑草稿');
    await saved(page);
    const writes = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('test-draft-puts') ?? '[]'));
    await page.addInitScript(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
            if (this.name === 'drafts') {
                const records = JSON.parse(sessionStorage.getItem('test-draft-puts') ?? '[]');
                records.push((value as { mode: string }).mode);
                sessionStorage.setItem('test-draft-puts', JSON.stringify(records));
            }
            return key === undefined ? put.call(this, value) : put.call(this, value, key);
        };
    });
    await page.reload();
    await saved(page);
    await expect(page.locator('#prompt')).toHaveValue('只读恢复');
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    await saved(page);
    await expect(page.locator('#edit-prompt')).toHaveValue('原始编辑草稿');
    await expect(page.getByAltText('第 1 张参考图片预览', { exact: true })).toBeVisible();
    expect(await writes()).toEqual([]);
    await page.locator('#edit-prompt').fill('实际修改');
    await page.evaluate(() => {
        for (let i = 0; i < 3; i++) window.dispatchEvent(new Event('pagehide'));
    });
    await saved(page);
    expect(await writes()).toEqual(['edit']);
});

test('malformed stored values are preserved when the user forks a clean draft', async ({ page }) => {
    await page.locator('#prompt').fill('旧记录');
    await saved(page);
    const previous = await page.evaluate(async () => {
        const key = sessionStorage.getItem('openimage-draft-key-generate')!;
        await new Promise<void>((resolve, reject) => {
            const open = indexedDB.open('ImageDB');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const db = open.result;
                const transaction = db.transaction('drafts', 'readwrite');
                transaction
                    .objectStore('drafts')
                    .put({ key, mode: 'generate', updatedAt: Date.now(), values: 'unreadable original' });
                transaction.oncomplete = () => {
                    db.close();
                    resolve();
                };
                transaction.onabort = () => reject(transaction.error);
            };
        });
        return key;
    });
    await page.reload();
    await expect(page.getByText(/文生图：草稿未能恢复/)).toBeVisible();
    await expect(page.locator('#prompt')).toBeDisabled();
    await page.getByRole('button', { name: '暂不恢复', exact: true }).click();
    await page.locator('#prompt').fill('保留原记录，另存新草稿');
    await saved(page);
    expect(
        await page.evaluate(
            (key) =>
                new Promise<string>((resolve, reject) => {
                    const open = indexedDB.open('ImageDB');
                    open.onerror = () => reject(open.error);
                    open.onsuccess = () => {
                        const db = open.result;
                        const row = db.transaction('drafts').objectStore('drafts').get(key);
                        row.onsuccess = () => {
                            db.close();
                            resolve(row.result.values);
                        };
                        row.onerror = () => reject(row.error);
                    };
                }),
            previous
        )
    ).toBe('unreadable original');
});

test('a duplicated tab forks its draft and each tab restores its own changes', async ({ page }) => {
    await page.locator('#prompt').fill('原标签页草稿');
    await saved(page);
    const popupEvent = page.waitForEvent('popup');
    await page.evaluate(() => {
        window.open('about:blank', '_blank');
    });
    const duplicate = await popupEvent;
    await mockWorkbench(duplicate);
    await duplicate.goto('/');
    await saved(duplicate);
    await expect(duplicate.locator('#prompt')).toHaveValue('原标签页草稿');
    await duplicate.locator('#prompt').fill('复制标签页独立草稿');
    await saved(duplicate);
    await page.locator('#prompt').fill('原标签页后续修改');
    await saved(page);
    await duplicate.reload();
    await saved(duplicate);
    await expect(duplicate.locator('#prompt')).toHaveValue('复制标签页独立草稿');
    await page.reload();
    await saved(page);
    await expect(page.locator('#prompt')).toHaveValue('原标签页后续修改');
    await duplicate.close();
});

test('skipping an unreadable draft preserves it and remembers the replacement across reloads', async ({ page }) => {
    await page.locator('#prompt').fill('不能被覆盖的旧草稿');
    await saved(page);
    const oldKey = await page.evaluate(() => sessionStorage.getItem('openimage-draft-key-generate')!);
    await page.evaluate(() => sessionStorage.setItem('test-fail-draft-read', '1'));
    await page.addInitScript(() => {
        if (!sessionStorage.getItem('test-fail-draft-read')) return;
        sessionStorage.removeItem('test-fail-draft-read');
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (key: IDBValidKey | IDBKeyRange) {
            if (this.name === 'drafts') throw new DOMException('unreadable draft', 'UnknownError');
            return get.call(this, key);
        };
    });
    await page.reload();
    await expect(page.getByText(/文生图：草稿未能恢复/)).toBeVisible();
    await page.getByRole('button', { name: '暂不恢复', exact: true }).first().click();
    await page.locator('#prompt').fill('新的独立草稿');
    await saved(page);
    await page.reload();
    await saved(page);
    await expect(page.locator('#prompt')).toHaveValue('新的独立草稿');
    const previous = await page.evaluate(
        (key) =>
            new Promise<string>((resolve, reject) => {
                const request = indexedDB.open('ImageDB');
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const database = request.result;
                    const row = database.transaction('drafts').objectStore('drafts').get(key);
                    row.onsuccess = () => {
                        database.close();
                        resolve(row.result.values.prompt);
                    };
                    row.onerror = () => {
                        database.close();
                        reject(row.error);
                    };
                };
            }),
        oldKey
    );
    expect(previous).toBe('不能被覆盖的旧草稿');
});

test('history database pagination, search, favorites and reuse work without automatic submission', async ({ page }) => {
    await page.evaluate(
        () =>
            new Promise<void>((resolve, reject) => {
                const request = indexedDB.open('ImageDB');
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const database = request.result;
                    const transaction = database.transaction('history', 'readwrite');
                    for (let i = 0; i < 45; i++)
                        transaction.objectStore('history').put({
                            id: `library-${i}`,
                            timestamp: 1000 + i,
                            prompt: i === 44 ? '唯一目标作品' : `分页作品 ${i}`,
                            mode: 'generate',
                            images: [{ filename: `library-${i}.png`, storageMode: 'fs' }],
                            storageModeUsed: 'fs',
                            durationMs: 10,
                            quality: 'high',
                            background: 'auto',
                            moderation: 'auto',
                            output_format: 'webp',
                            model: 'gpt-image-2',
                            costDetails: null,
                            parameters: { size: '1600x1024', n: 2, stream: false, references: [] }
                        });
                    transaction.oncomplete = () => {
                        database.close();
                        resolve();
                    };
                    transaction.onerror = () => reject(transaction.error);
                };
            })
    );
    // Native IDB fixture writes do not emit Dexie's cross-tab mutation events.
    await page.reload();
    await saved(page);
    await page.getByRole('button', { name: '创作记录', exact: true }).click();
    await expect(page.getByRole('button', { name: '删除这条历史记录', exact: true })).toHaveCount(20);
    await page.getByRole('button', { name: '下一页', exact: true }).press('Enter');
    await expect(page.locator('.studio-history-pagination')).toContainText('2 / 3');
    const first = page.locator('.studio-history-item').first();
    await expect(first).toContainText('分页作品 24');
    await expect(first.locator('.studio-history-image')).toBeFocused();
    await expect(first.locator('.studio-history-image')).toBeInViewport();
    await page.keyboard.press('Tab');
    await expect(first.getByRole('button', { name: '查看提示词', exact: true })).toBeFocused();
    const search = page.getByRole('textbox', { name: '搜索创作记录' });
    await search.fill('唯一目标');
    await expect(page.getByRole('button', { name: '删除这条历史记录', exact: true })).toHaveCount(1);
    await expect(search).toBeFocused();
    await page.getByRole('button', { name: '收藏这条记录', exact: true }).click();
    await page.getByRole('button', { name: '只看收藏', exact: true }).click();
    await expect(page.getByRole('button', { name: '取消收藏', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: '查看提示词', exact: true }).click();
    await page.getByRole('button', { name: '复用参数', exact: true }).click();
    await page.getByRole('button', { name: '确认复用', exact: true }).click();
    await expect(page.locator('#prompt')).toHaveValue('唯一目标作品');
    await expect(page.locator('#model-select')).toContainText('gpt-image-2');
    await expect(page.locator('#gen-quality')).toContainText('高');
    await saved(page);
    await page.reload();
    await saved(page);
    await expect(page.locator('#prompt')).toHaveValue('唯一目标作品');
});

test('browser thumbnails are downscaled and remain available after reload', async ({ page }) => {
    const original = await source(page);
    await page.route('**/api/images', (route) =>
        route.fulfill({
            json: {
                images: [
                    {
                        filename: 'thumbnail-original.png',
                        storageMode: 'indexeddb',
                        output_format: 'png',
                        b64_json: original.toString('base64')
                    }
                ],
                usage: { input_tokens_details: { text_tokens: 1, image_tokens: 0 }, output_tokens: 1 }
            }
        })
    );
    await page.locator('#prompt').fill('缩略图测试');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    const thumbnail = page.locator('.studio-recent-thumbnails img');
    await expect(thumbnail).toBeVisible();
    await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320);
    await expect(page.locator('a[download="thumbnail-original.png"]')).toHaveAttribute('href', /^blob:/);
    await saved(page);
    await page.reload();
    await saved(page);
    await expect(thumbnail).toBeVisible();
    await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320);
});
