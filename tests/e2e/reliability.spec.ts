import { expect, test, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';

const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6x1kAAAAASUVORK5CYII=',
    'base64'
);
const usage = { input_tokens_details: { text_tokens: 1, image_tokens: 0 }, output_tokens: 1 };

async function mockWorkbench(page: Page) {
    // Catch every API request, including unexpected mutations, before opening the app.
    await page.route('**/api/**', (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/config')
            return route.fulfill({ json: { configured: true, source: 'env', storageMode: 'fs' } });
        if (pathname === '/api/auth-status') return route.fulfill({ json: { passwordRequired: false } });
        if (pathname.startsWith('/api/image/') || pathname.startsWith('/api/thumbnail/'))
            return route.fulfill({ contentType: 'image/png', body: png });
        return route.fulfill({ status: 503, json: { error: '未配置此测试响应' } });
    });
}

async function switchMode(page: Page, name: '文生图' | '参考图编辑') {
    await page.getByRole('tab', { name, exact: true }).filter({ visible: true }).click();
}

async function uploadSource(page: Page) {
    const image = await createPng(page, false);
    await page
        .locator('#image-files-input')
        .setInputFiles({ name: 'source.png', mimeType: 'image/png', buffer: image });
    await expect(page.getByRole('button', { name: '创建蒙版', exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function createPng(page: Page, mask: boolean) {
    const base64 = await page.evaluate((mask) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 256;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = mask ? '#000000' : '#8899aa';
        ctx.fillRect(0, 0, 256, 256);
        if (mask) ctx.clearRect(32, 32, 48, 48);
        return canvas.toDataURL('image/png').split(',')[1];
    }, mask);
    return Buffer.from(base64, 'base64');
}

async function drawAt(canvas: Locator, x: number, y: number) {
    const dimensions = await canvas.evaluate((element: HTMLCanvasElement) => ({
        width: element.width,
        height: element.height
    }));
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('The mask canvas must be visible before drawing.');
    await canvas.click({
        position: { x: (x / dimensions.width) * bounds.width, y: (y / dimensions.height) * bounds.height }
    });
}

async function exportedMaskAlpha(page: Page) {
    return page.getByAltText('已生成的蒙版预览', { exact: true }).evaluate(async (element: HTMLImageElement) => {
        const bitmap = await createImageBitmap(await (await fetch(element.src)).blob());
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        return [
            ctx.getImageData(48, 48, 1, 1).data[3],
            ctx.getImageData(200, 200, 1, 1).data[3],
            ctx.getImageData(128, 128, 1, 1).data[3]
        ];
    });
}

async function mockGeneration(page: Page, filename: string, storageMode: 'fs' | 'indexeddb' = 'fs', bytes = png) {
    await page.route('**/api/images', (route) =>
        route.fulfill({
            json: {
                images: [
                    {
                        filename,
                        output_format: 'png',
                        storageMode,
                        ...(storageMode === 'fs'
                            ? { path: `/api/image/${filename}` }
                            : { b64_json: bytes.toString('base64') })
                    }
                ],
                storageMode,
                usage
            }
        })
    );
}

async function historyCount(page: Page) {
    return page.evaluate(
        () =>
            new Promise<number>((resolve, reject) => {
                const request = indexedDB.open('ImageDB');
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const database = request.result;
                    const transaction = database.transaction('history', 'readonly');
                    const count = transaction.objectStore('history').count();
                    count.onsuccess = () => resolve(count.result);
                    count.onerror = () => reject(count.error);
                    transaction.oncomplete = transaction.onabort = () => database.close();
                };
            })
    );
}

test.beforeEach(async ({ page }) => {
    await mockWorkbench(page);
});

test('uploaded mask pixels survive new strokes, while clearing removes the uploaded region', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto('/');
    await switchMode(page, '参考图编辑');
    await uploadSource(page);
    await page.getByRole('button', { name: '创建蒙版', exact: true }).click();
    await page
        .locator('#mask-file-input')
        .setInputFiles({ name: 'existing-mask.png', mimeType: 'image/png', buffer: await createPng(page, true) });
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
    const canvas = page.locator('canvas:visible');
    // The old editable area is visible on the source before any new strokes are drawn.
    await expect
        .poll(() =>
            canvas.evaluate(
                (element: HTMLCanvasElement) => element.getContext('2d')!.getImageData(48, 48, 1, 1).data[3]
            )
        )
        .toBeGreaterThan(0);
    await drawAt(canvas, 200, 200);
    await page.getByRole('button', { name: '保存蒙版', exact: true }).click();
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
    await expect.poll(() => exportedMaskAlpha(page)).toEqual([0, 0, 255]);

    await page.getByRole('button', { name: '清空', exact: true }).click();
    await expect(page.getByText('蒙版已保存', { exact: true })).toHaveCount(0);
    await drawAt(canvas, 200, 200);
    await page.getByRole('button', { name: '保存蒙版', exact: true }).click();
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
    await expect.poll(() => exportedMaskAlpha(page)).toEqual([255, 0, 255]);
});

test('failed history writes retain an unsaved banner and recover through explicit retry', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
        const original = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
            if (this.name === 'history') throw new DOMException('test history write failure', 'QuotaExceededError');
            return key === undefined ? original.call(this, value) : original.call(this, value, key);
        };
        (window as Window & { restoreHistoryWrites?: () => void }).restoreHistoryWrites = () => {
            IDBObjectStore.prototype.put = original;
        };
    });
    await mockGeneration(page, 'history-retry.png');
    await page.locator('#prompt').fill('history retry');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    const warning = page.getByText(/历史更改尚未保存/);
    await expect(warning).toBeVisible();
    await expect(page.locator('a[download="history-retry.png"]')).toHaveAttribute('href', /history-retry\.png/);
    await expect.poll(() => historyCount(page)).toBe(0);
    await switchMode(page, '参考图编辑');
    await switchMode(page, '文生图');
    await expect(warning).toBeVisible();
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await expect(warning).toBeVisible();
    await expect.poll(() => historyCount(page)).toBe(0);

    await page.evaluate(() => (window as Window & { restoreHistoryWrites?: () => void }).restoreHistoryWrites!());
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await expect(warning).toHaveCount(0);
    await expect.poll(() => historyCount(page)).toBe(1);
    await page.reload();
    await page.getByRole('button', { name: '创作记录', exact: true }).click();
    await expect(page.getByRole('button', { name: '删除这条历史记录', exact: true })).toHaveCount(1);
    await expect(warning).toHaveCount(0);
});

async function blockOriginalWrites(page: Page) {
    await page.evaluate(() => {
        const original = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function (value: unknown, key?: IDBValidKey) {
            if (this.name === 'images') throw new DOMException('test image quota failure', 'QuotaExceededError');
            return key === undefined ? original.call(this, value) : original.call(this, value, key);
        };
        (window as Window & { restoreImageWrites?: () => void }).restoreImageWrites = () => {
            IDBObjectStore.prototype.add = original;
        };
    });
    return () => page.evaluate(() => (window as Window & { restoreImageWrites?: () => void }).restoreImageWrites!());
}

test('temporary originals keep a visible warning and restore both thumbnails in another tab on retry', async ({
    page,
    context
}) => {
    const other = await context.newPage();
    await mockWorkbench(other);
    await other.goto('/');
    await other.getByRole('button', { name: '创作记录', exact: true }).click();
    await page.goto('/');
    const restore = await blockOriginalWrites(page);
    const generated = await createPng(page, false);
    await mockGeneration(page, 'temporary-retry.png', 'indexeddb', generated);
    await page.locator('#prompt').fill('temporary original');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    const warning = page.getByText(/原图仍可预览和下载/);
    await expect(warning).toBeVisible();
    await switchMode(page, '参考图编辑');
    await switchMode(page, '文生图');
    await expect(warning).toBeVisible();
    const original = page.locator('a[download="temporary-retry.png"]');
    await expect(original).toHaveAttribute('href', /^blob:/);
    const data = await original.evaluate(async (element: HTMLAnchorElement) =>
        Array.from(new Uint8Array(await (await fetch(element.href)).arrayBuffer()))
    );
    expect(Buffer.from(data)).toEqual(generated);
    const recent = other.locator('.studio-recent-thumbnails button');
    const history = other.locator('.studio-history-image');
    for (const preview of [recent, history]) {
        await expect(preview).toHaveCount(1);
        await expect(preview.locator('img')).toHaveCount(0);
    }
    await restore();
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await expect(warning).toHaveCount(0);
    for (const preview of [recent, history]) {
        await expect(preview.locator('img')).toHaveAttribute('src', /^blob:/);
        await expect.poll(() => preview.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(256);
    }
    await page.reload();
    await page.getByRole('button', { name: '创作记录', exact: true }).click();
    await page.getByRole('button', { name: /^查看 .*生成的图片$/ }).click();
    await expect(page.locator('a[download="temporary-retry.png"]')).toHaveAttribute('href', /^blob:/);
});

test('retry after deletion in another tab preserves the download and does not resurrect the record', async ({
    page,
    context
}) => {
    await page.goto('/');
    const restore = await blockOriginalWrites(page);
    const generated = await createPng(page, false);
    await mockGeneration(page, 'unsaved.png', 'indexeddb', generated);
    await page.locator('#prompt').fill('original waiting to be saved');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.getByText(/原图仍可预览和下载/)).toBeVisible();
    await restore();
    const other = await context.newPage();
    await mockWorkbench(other);
    await other.goto('/');
    await other.getByRole('button', { name: '创作记录', exact: true }).click();
    await other.getByRole('button', { name: '删除这条历史记录', exact: true }).click();
    await other.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click();
    await expect.poll(() => historyCount(page)).toBe(0);
    await mockGeneration(page, 'new.png');
    await page.locator('#prompt').fill('another image');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.locator('a[download="new.png"]')).toBeVisible();
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await expect(page.getByText(/原记录已删除或更改/)).toBeVisible();
    const backup = page.getByRole('link', { name: '下载未保存原图 1' });
    await expect(backup).toHaveAttribute('download', 'unsaved.png');
    const bytes = await backup.evaluate(async (link: HTMLAnchorElement) =>
        Array.from(new Uint8Array(await (await fetch(link.href)).arrayBuffer()))
    );
    expect(Buffer.from(bytes)).toEqual(generated);
    expect(await historyCount(page)).toBe(1);
});

test('a malformed browser batch keeps both good originals and never writes an empty work', async ({ page }) => {
    await page.goto('/');
    const first = await createPng(page, false);
    const last = await createPng(page, true);
    let calls = 0;
    await page.route('**/api/images', (route) => {
        calls++;
        const input =
            calls === 1 ? [first.toString('base64'), 'invalid!', last.toString('base64')] : ['Zg=', '%%', 'a'];
        return route.fulfill({
            json: {
                images: input.map((b64_json, index) => ({
                    filename: `item-${calls}-${index}.png`,
                    storageMode: 'indexeddb',
                    output_format: 'png',
                    b64_json
                })),
                usage,
                storageMode: 'indexeddb'
            }
        });
    });
    await page.locator('#prompt').fill('混合结果');
    await page.locator('summary:visible').first().click();
    const slider = page.locator('#gen-n-slider [role=slider]');
    await slider.press('ArrowRight');
    await slider.press('ArrowRight');
    const submit = page.getByRole('button', { name: '生成图片', exact: true });
    await submit.click();
    const notices = page.getByLabel('工作台通知');
    await expect(notices).toContainText('已保留 2 张可用原图');
    await expect(page.locator('.studio-image-tile')).toHaveCount(2);
    await expect(page.locator('.studio-image-tile img')).toHaveCount(2);
    await page.getByRole('button', { name: '查看第 1 张图片' }).click();
    for (const [index, original] of [
        [0, first],
        [2, last]
    ] as const) {
        if (index) await page.getByRole('button', { name: '下一张图片', exact: true }).click();
        const link = page.locator(`a[download="item-1-${index}.png"]`);
        const bytes = await link.evaluate(async (a: HTMLAnchorElement) =>
            Array.from(new Uint8Array(await (await fetch(a.href)).arrayBuffer()))
        );
        expect(Buffer.from(bytes)).toEqual(original);
    }
    expect(await historyCount(page)).toBe(1);
    await submit.click();
    await expect(notices).toContainText('未收到可用原图');
    expect(await historyCount(page)).toBe(1);
    expect(calls).toBe(2);
    await page.reload();
    // A warm grid should only use thumbnail records. Track original reads and URL lifetimes separately.
    const probe = await page.evaluateHandle(() => {
        const reads: IDBValidKey[] = [];
        const live = new Set<string>();
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (key) {
            if (this.name === 'images' && typeof key === 'string') reads.push(key);
            return get.call(this, key);
        };
        const make = URL.createObjectURL;
        const release = URL.revokeObjectURL;
        URL.createObjectURL = (blob) => {
            const url = make(blob);
            if (blob instanceof Blob && blob.type === 'image/png') live.add(url);
            return url;
        };
        URL.revokeObjectURL = (url) => {
            live.delete(url);
            release(url);
        };
        return { reads, live };
    });
    await page.getByRole('button', { name: '回看 混合结果' }).click();
    await expect(page.locator('.studio-image-tile img')).toHaveCount(2);
    expect(await probe.evaluate(({ reads }) => reads)).toEqual([]);
    const activeUrls = () => probe.evaluate(({ live }) => live.size);
    expect(await activeUrls()).toBe(0);
    await page.getByRole('button', { name: '查看第 2 张图片' }).click();
    await expect(page.locator('a[download="item-1-2.png"]')).toBeVisible();
    expect(await probe.evaluate(({ reads }) => reads)).toEqual(['item-1-2.png']);
    expect(await activeUrls()).toBe(1);
    await page.getByRole('button', { name: '上一张图片', exact: true }).click();
    await expect(page.locator('a[download="item-1-0.png"]')).toBeVisible();
    expect(await activeUrls()).toBe(1);
    await page.getByRole('button', { name: '显示网格视图', exact: true }).click();
    await expect.poll(activeUrls).toBe(0);
    await probe.dispose();
});

test('a partial non-stream batch keeps its original, reports the missing output and does not resubmit', async ({
    page
}) => {
    let calls = 0;
    await page.route('**/api/images', (route) => {
        calls++;
        return route.fulfill({
            json: {
                images: [
                    {
                        filename: 'partial.png',
                        storageMode: 'indexeddb',
                        output_format: 'png',
                        b64_json: png.toString('base64')
                    }
                ],
                usage,
                storageMode: 'indexeddb',
                warning: {
                    code: 'partial_response',
                    message: '本次请求 2 张，收到 1 张完整图片。未自动重试，请先下载原图并核对用量。'
                }
            }
        });
    });
    await page.goto('/');
    await page.locator('#prompt').fill('多图部分完成');
    await page.locator('summary:visible').click();
    await page.locator('#gen-n-slider [role=slider]').press('ArrowRight');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.getByLabel('工作台通知').getByRole('alert')).toContainText('本次请求 2 张，收到 1 张完整图片');
    const link = page.locator('a[download="partial.png"]');
    await expect(link).toHaveAttribute('href', /^blob:/);
    expect(
        Buffer.from(
            await link.evaluate(async (anchor: HTMLAnchorElement) =>
                Array.from(new Uint8Array(await (await fetch(anchor.href)).arrayBuffer()))
            )
        )
    ).toEqual(png);
    await expect.poll(() => historyCount(page)).toBe(1);
    await page.reload();
    await expect(page.getByRole('button', { name: '回看 多图部分完成' })).toBeVisible();
    await page.getByRole('button', { name: '创作记录', exact: true }).click();
    await page.getByRole('button', { name: '查看提示词', exact: true }).click();
    const detail = page.getByRole('dialog', { name: '创作详情' });
    await expect(detail).toContainText('1 张（请求 2 张）');
    await expect(detail.locator('dd').filter({ hasText: /^关闭$/ })).toBeVisible();
    expect(calls).toBe(1);
});

test('protected disk deletion requests a password and waits for manual confirmation after a 401', async ({ page }) => {
    await page.route('**/api/auth-status', (route) => route.fulfill({ json: { passwordRequired: true } }));
    const hashes: string[] = [];
    const hash = createHash('sha256').update('mock-accepted').digest('hex');
    await page.route('**/api/image-delete', (route) => {
        const submitted = route.request().headers()['x-workbench-password'];
        hashes.push(submitted);
        if (submitted !== hash)
            return route.fulfill({ status: 401, json: { code: 'invalid_password', error: '请重新输入访问密码。' } });
        return route.fulfill({ json: { results: [{ filename: 'private.png', success: true }] } });
    });
    await page.addInitScript(() =>
        localStorage.setItem(
            'openaiImageHistory',
            JSON.stringify([
                {
                    id: 'protected',
                    prompt: '受保护的原图',
                    timestamp: 15,
                    images: [{ filename: 'private.png' }],
                    storageModeUsed: 'fs'
                }
            ])
        )
    );
    await page.goto('/');
    await expect(page.getByRole('button', { name: '回看 受保护的原图' })).toBeVisible();
    await page.getByRole('button', { name: '创作记录', exact: true }).click();
    const remove = page.getByRole('button', { name: '删除这条历史记录', exact: true });
    const savePassword = async (value: string) => {
        await page.getByLabel('访问密码', { exact: true }).fill(value);
        await page.getByRole('button', { name: '保存', exact: true }).click();
        await expect
            .poll(() => page.evaluate(() => localStorage.getItem('clientPasswordHash')))
            .toBe(createHash('sha256').update(value).digest('hex'));
    };
    await remove.click();
    await expect(page.getByRole('dialog', { name: '工作台访问密码' })).toBeVisible();
    await savePassword('mock-wrong');
    expect(hashes).toEqual([]);
    await remove.click();
    await page.getByRole('button', { name: '删除', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '访问密码不正确' })).toBeVisible();
    await savePassword('mock-accepted');
    expect(hashes).toHaveLength(1);
    await expect(remove).toBeVisible();
    await remove.click();
    await page.getByRole('button', { name: '删除', exact: true }).click();
    await expect(remove).toHaveCount(0);
    expect(hashes).toEqual([createHash('sha256').update('mock-wrong').digest('hex'), hash]);
});

test('a missing filesystem image reports the failure and disables unavailable actions', async ({ page }) => {
    await mockGeneration(page, 'missing.png');
    await page.route('**/api/image/missing.png', (route) =>
        route.fulfill({ status: 404, json: { error: 'Image not found' } })
    );
    await page.goto('/');
    await page.locator('#prompt').fill('missing image');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.getByText('原图不可用', { exact: true })).toBeVisible();
    await expect(page.getByText('下载原图', { exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '继续编辑', exact: true })).toBeDisabled();
});

test('changing themes preserves both composer prompts and their current mode', async ({ page }) => {
    await page.goto('/');
    const initialDark = await page.locator('html').evaluate((element) => element.classList.contains('dark'));
    await page.locator('#prompt').fill('generation draft survives theme');
    await switchMode(page, '参考图编辑');
    await page.locator('#edit-prompt').fill('editing draft survives theme');
    await page.getByRole('button', { name: /^切换至(浅色|深色)主题$/ }).click();
    await expect
        .poll(() => page.locator('html').evaluate((element) => element.classList.contains('dark')))
        .toBe(!initialDark);
    await expect(page.locator('#edit-prompt')).toBeVisible();
    await expect(page.locator('#edit-prompt')).toHaveValue('editing draft survives theme');
    await switchMode(page, '文生图');
    await expect(page.locator('#prompt')).toHaveValue('generation draft survives theme');
    await page.getByRole('button', { name: /^切换至(浅色|深色)主题$/ }).click();
    await expect
        .poll(() => page.locator('html').evaluate((element) => element.classList.contains('dark')))
        .toBe(initialDark);
    await expect(page.locator('#prompt')).toHaveValue('generation draft survives theme');
});

test('API settings save, replace and remove only the mocked configuration', async ({ page }) => {
    let config = { configured: false, source: 'none', storageMode: 'fs' };
    const writes: { method: string; body: unknown }[] = [];
    let imageRequests = 0;
    await page.route('**/api/config', async (route) => {
        const request = route.request();
        if (request.method() !== 'GET') {
            writes.push({ method: request.method(), body: request.postDataJSON() });
            config =
                request.method() === 'PUT'
                    ? { configured: true, source: 'local', storageMode: 'fs' }
                    : { configured: false, source: 'none', storageMode: 'fs' };
        }
        await route.fulfill({ json: config });
    });
    await page.route('**/api/images', (route) => {
        imageRequests++;
        return route.fulfill({ status: 503, json: { error: 'No generation was requested by this settings test.' } });
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'API 设置', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const key = dialog.getByLabel('OpenAI API Key', { exact: true });
    await expect(key).toHaveAttribute('type', 'password');
    await expect(key).toHaveValue('');
    for (const fakeKey of ['sk-test-browser-first', 'sk-test-browser-replacement']) {
        await key.fill(fakeKey);
        await dialog.getByRole('button', { name: '保存并生效', exact: true }).click();
        await expect(dialog.getByText('已保存，权限与额度待实际调用确认。', { exact: true })).toBeVisible();
        await expect(key).toHaveValue('');
        await expect(dialog.getByText('页面保存', { exact: true })).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'API 设置', exact: true }).click();
    await expect(key).toHaveValue('');
    await dialog.getByRole('button', { name: '移除页面配置', exact: true }).click();
    await dialog.getByRole('button', { name: '取消移除', exact: true }).click();
    expect(writes).toHaveLength(2);
    await dialog.getByRole('button', { name: '移除页面配置', exact: true }).click();
    await dialog.getByRole('button', { name: '确认移除', exact: true }).click();
    await expect(dialog.getByText('页面配置已移除，当前尚未配置 API。', { exact: true })).toBeVisible();
    expect(writes).toEqual([
        { method: 'PUT', body: { apiKey: 'sk-test-browser-first' } },
        { method: 'PUT', body: { apiKey: 'sk-test-browser-replacement' } },
        { method: 'DELETE', body: {} }
    ]);
    const persistedBrowserValues = await page.evaluate(() =>
        JSON.stringify([Object.values(localStorage), Object.values(sessionStorage)])
    );
    expect(persistedBrowserValues).not.toContain('sk-test-browser-');
    expect(imageRequests).toBe(0);
});

test('API settings retry an invalid password explicitly and reuse the accepted hash for generation', async ({
    page
}) => {
    const correctHash = createHash('sha256').update('test-correct-password').digest('hex');
    const wrongHash = createHash('sha256').update('test-wrong-password').digest('hex');
    const submittedHashes: (string | undefined)[] = [];
    let generationHash: string | undefined;
    let configured = false;
    await page.route('**/api/auth-status', (route) => route.fulfill({ json: { passwordRequired: true } }));
    await page.route('**/api/config', async (route) => {
        const request = route.request();
        if (request.method() === 'PUT') {
            const hash = request.headers()['x-workbench-password'];
            submittedHashes.push(hash);
            expect(request.postDataJSON()).toEqual({ apiKey: 'sk-test-password-flow' });
            if (hash !== correctHash)
                return route.fulfill({
                    status: 401,
                    json: { error: '访问密码不正确（测试）', code: 'invalid_password' }
                });
            configured = true;
        }
        return route.fulfill({ json: { configured, source: configured ? 'local' : 'none', storageMode: 'fs' } });
    });
    await page.route('**/api/images', (route) => {
        generationHash = route.request().headers()['x-workbench-password'];
        return route.fulfill({
            json: {
                images: [
                    {
                        filename: 'password-flow.png',
                        output_format: 'png',
                        storageMode: 'fs',
                        path: '/api/image/password-flow.png'
                    }
                ],
                usage
            }
        });
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'API 设置', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('OpenAI API Key', { exact: true }).fill('sk-test-password-flow');
    await dialog.getByLabel('工作台访问密码', { exact: true }).fill('test-wrong-password');
    await dialog.getByRole('button', { name: '保存并生效', exact: true }).click();
    await expect(dialog.getByText('访问密码不正确（测试）', { exact: true })).toBeVisible();
    expect(submittedHashes).toEqual([wrongHash]);
    await expect(dialog.getByLabel('OpenAI API Key', { exact: true })).toHaveValue('sk-test-password-flow');
    await dialog.getByLabel('工作台访问密码', { exact: true }).fill('test-correct-password');
    await dialog.getByRole('button', { name: '保存并生效', exact: true }).click();
    await expect(dialog.getByText('已保存，权限与额度待实际调用确认。', { exact: true })).toBeVisible();
    expect(submittedHashes).toEqual([wrongHash, correctHash]);
    await expect(dialog.getByLabel('工作台访问密码', { exact: true })).toHaveValue('');
    await page.keyboard.press('Escape');
    await page.locator('#prompt').fill('mock password propagation');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect.poll(() => generationHash).toBe(correctHash);
    await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const viewport of [
    { width: 390, height: 844 },
    { width: 320, height: 740 }
]) {
    test(`mobile ${viewport.width}: primary action, visible records, details and history playback retain drafts`, async ({
        page
    }) => {
        await page.setViewportSize(viewport);
        await page.goto('/');
        const submit = page.getByRole('button', { name: '生成图片', exact: true });
        await expect(submit).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.locator('#prompt').fill(`mobile ${viewport.width} generation draft`);
        await page.getByRole('radio', { name: '1:1 画面尺寸', exact: true }).click();
        await page.getByRole('tab', { name: '画布', exact: true }).click();
        await expect(page.getByRole('region', { name: '预览画布', exact: true })).toBeVisible();
        await page.getByRole('tab', { name: '记录', exact: true }).click();
        const history = page.getByRole('tabpanel', { name: '记录', exact: true });
        await expect(history).toBeVisible();
        await expect(history.getByRole('heading', { name: '第一张作品，从这里开始。', exact: true })).toBeVisible();
        await page.getByRole('tab', { name: '创作', exact: true }).click();
        await expect(page.locator('#prompt')).toHaveValue(`mobile ${viewport.width} generation draft`);
        await expect(
            page.getByRole('radio', { name: '1:1 画面尺寸', exact: true }).filter({ visible: true })
        ).toHaveAttribute('data-state', 'on');

        await switchMode(page, '参考图编辑');
        await uploadSource(page);
        await page.locator('#edit-prompt').fill('mobile editing draft');
        await page.getByRole('tab', { name: '画布', exact: true }).click();
        await expect(page.getByAltText('编辑参考图', { exact: true })).toBeVisible();
        await page.getByRole('tab', { name: '记录', exact: true }).click();
        await expect(history).toBeVisible();
        await expect(history.getByRole('heading', { name: '第一张作品，从这里开始。', exact: true })).toBeVisible();
        await page.getByRole('tab', { name: '创作', exact: true }).click();
        await expect(page.locator('#edit-prompt')).toHaveValue('mobile editing draft');
        await expect(page.getByAltText('第 1 张参考图片预览', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: '创建蒙版', exact: true }).click();
        await expect(page.getByRole('tab', { name: '画布', exact: true })).toHaveAttribute('aria-selected', 'true');
        const canvas = page.locator('canvas:visible');
        await drawAt(canvas, 128, 128);
        await page.getByRole('tab', { name: '创作', exact: true }).click();
        await page.getByRole('tab', { name: '画布', exact: true }).click();
        await expect
            .poll(() =>
                canvas.evaluate(
                    (element: HTMLCanvasElement) => element.getContext('2d')!.getImageData(128, 128, 1, 1).data[3]
                )
            )
            .toBeGreaterThan(0);
        await page.getByRole('tab', { name: '创作', exact: true }).click();
        await expect(page.locator('#edit-prompt')).toHaveValue('mobile editing draft');
        await switchMode(page, '文生图');
        await expect(page.locator('#prompt')).toHaveValue(`mobile ${viewport.width} generation draft`);
        await expect(submit).toBeInViewport({ ratio: 1 });

        const filename = `mobile-${viewport.width}-history.png`;
        await mockGeneration(page, filename);
        await submit.click();
        await expect(page.getByRole('tab', { name: '画布', exact: true })).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator(`a[download="${filename}"]`)).toBeVisible();
        await page.getByRole('tab', { name: '记录', exact: true }).click();
        await expect(history).toBeVisible();
        await expect(history.getByRole('heading', { name: '创作记录', exact: true })).toBeVisible();
        await expect(history.getByText(`mobile ${viewport.width} generation draft`, { exact: true })).toBeVisible();
        await expect(history.getByRole('heading', { name: '第一张作品，从这里开始。', exact: true })).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await history.getByRole('button', { name: '查看提示词', exact: true }).click();
        const detail = page.getByRole('dialog', { name: '创作详情', exact: true });
        await expect(detail).toBeVisible();
        await expect(detail.getByText(`mobile ${viewport.width} generation draft`, { exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.keyboard.press('Escape');
        await expect(detail).toHaveCount(0);
        await history.getByRole('button', { name: /^查看 .*生成的图片$/ }).click();
        await expect(page.getByRole('tab', { name: '画布', exact: true })).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByAltText('生成的图片', { exact: true })).toBeVisible();
        await expect(page.locator(`a[download="${filename}"]`)).toBeVisible();
        await page.getByRole('tab', { name: '创作', exact: true }).click();
        await expect(page.locator('#prompt')).toHaveValue(`mobile ${viewport.width} generation draft`);
        await switchMode(page, '参考图编辑');
        await expect(page.locator('#edit-prompt')).toHaveValue('mobile editing draft');
        await expect(page.getByAltText('第 1 张参考图片预览', { exact: true })).toBeVisible();
    });
}
