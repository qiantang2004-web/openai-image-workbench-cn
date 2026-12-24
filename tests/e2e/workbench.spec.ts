import { expect, test, type Page } from '@playwright/test';

const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6x1kAAAAASUVORK5CYII=',
    'base64'
);
const usage = { input_tokens_details: { text_tokens: 1, image_tokens: 0 }, output_tokens: 1 };

async function mockWorkbench(page: Page) {
    await page.route('**/api/**', async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/config')
            return route.fulfill({ json: { configured: true, source: 'env', storageMode: 'fs' } });
        if (pathname === '/api/auth-status') return route.fulfill({ json: { passwordRequired: false } });
        if (pathname.startsWith('/api/image/') || pathname.startsWith('/api/thumbnail/'))
            return route.fulfill({ contentType: 'image/png', body: png });
        // Every API request is intercepted: the suite never contacts OpenAI or writes a real key.
        return route.fulfill({ status: 503, json: { error: '未配置此测试响应' } });
    });
}
async function switchToEdit(page: Page) {
    await page.locator('[role=tab]:visible').filter({ hasText: '参考图编辑' }).click();
}
async function uploadSource(page: Page, name = 'source.png') {
    const base64 = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 256;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#8899aa';
        ctx.fillRect(0, 0, 256, 256);
        return canvas.toDataURL('image/png').split(',')[1];
    });
    await page
        .locator('#image-files-input')
        .setInputFiles({ name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
}

test.beforeEach(async ({ page }) => {
    await mockWorkbench(page);
    await page.goto('/');
});

test('page health, parameter compatibility, settings focus and responsive layout', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await expect(page).toHaveTitle('生图工作台 · OpenAI');
    await page.getByRole('button', { name: '灵感', exact: true }).click();
    await page.getByRole('button', { name: '产品摄影', exact: true }).first().click();
    expect(await page.locator('#prompt').inputValue()).toContain('香水');
    await page.locator('summary:visible').click();
    await page.getByRole('radio', { name: '透明', exact: true }).click();
    await page.getByRole('radio', { name: 'JPEG', exact: true }).click();
    await expect(page.getByRole('radio', { name: '透明', exact: true })).not.toHaveAttribute('data-state', 'on');
    await page.getByRole('button', { name: 'API 设置', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'API 设置', exact: true })).toBeFocused();
    for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.setViewportSize({ width: 320, height: 568 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
    expect(errors).toEqual([]);
});

test('streaming settings stay independent and deletion preference survives reload', async ({ page }) => {
    await page.locator('summary:visible').click();
    await page.locator('#gen-n-slider [role=slider]').focus();
    await page.keyboard.press('ArrowRight');
    await switchToEdit(page);
    await page.locator('summary:visible').click();
    await page.locator('#edit-streaming').check();
    await expect(page.locator('#edit-streaming')).toBeChecked();
    await page.evaluate(() => localStorage.setItem('imageGenSkipDeleteConfirm', 'true'));
    await page.reload();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('imageGenSkipDeleteConfirm'))).toBe('true');
});

test('only the last disk reference is deleted and a same-named browser result remains downloadable', async ({
    page
}) => {
    const filename = 'shared-result.png';
    const requests: string[][] = [];
    await page.route('**/api/image-delete', (route) => {
        requests.push(route.request().postDataJSON().filenames);
        return route.fulfill({ json: { results: [{ filename, success: true }] } });
    });
    await page.route('**/api/images', (route) =>
        route.fulfill({
            json: {
                images: [
                    { filename, output_format: 'png', storageMode: 'indexeddb', b64_json: png.toString('base64') }
                ],
                usage
            }
        })
    );
    await page.evaluate((filename) => {
        localStorage.setItem(
            'openaiImageHistory',
            JSON.stringify(
                [1, 2].map((index) => ({
                    id: 'share-' + index,
                    timestamp: index,
                    prompt: '磁盘记录' + index,
                    images: [{ filename }],
                    storageModeUsed: 'fs'
                }))
            )
        );
    }, filename);
    await page.reload();
    await expect(page.getByRole('button', { name: '回看 磁盘记录1' })).toBeVisible();
    await page.locator('#prompt').fill('浏览器同名原图');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    const link = page.locator('a[download="shared-result.png"]');
    await expect(link).toHaveAttribute('href', /^blob:/);
    const original = await link.getAttribute('href');
    await expect(page.locator('.studio-recent-thumbnails [data-selected]')).toHaveCount(1);
    await page.getByRole('button', { name: '创作记录', exact: true }).click();
    for (const index of [1, 2]) {
        const item = page.locator('.studio-history-item').filter({ hasText: '磁盘记录' + index });
        await item.getByRole('button', { name: '删除这条历史记录' }).click();
        await page.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click();
        await expect(item).toHaveCount(0);
        expect(requests).toEqual(index === 1 ? [] : [[filename]]);
    }
    await page.getByRole('button', { name: '返回画布', exact: true }).click();
    await expect(link).toHaveAttribute('href', original!);
    const bytes = await link.evaluate(async (anchor: HTMLAnchorElement) =>
        Array.from(new Uint8Array(await (await fetch(anchor.href)).arrayBuffer()))
    );
    expect(Buffer.from(bytes)).toEqual(png);
});

test('mask survives adding references and reopening; unsaved strokes cannot submit an old mask', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
    });
    let requests = 0;
    await page.route('**/api/images', async (route) => {
        requests++;
        await route.fulfill({
            json: {
                images: [
                    {
                        filename: 'mask-result.png',
                        path: '/api/image/mask-result.png',
                        output_format: 'png',
                        storageMode: 'fs'
                    }
                ],
                storageMode: 'fs',
                usage
            }
        });
    });
    await switchToEdit(page);
    await uploadSource(page);
    await page.locator('textarea:visible').fill('change the marked region');
    await page.getByRole('button', { name: '创建蒙版', exact: true }).click();
    await page.locator('canvas').click({ position: { x: 50, y: 50 } });
    await page.getByRole('button', { name: '保存蒙版', exact: true }).click();
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
    await uploadSource(page, 'same-content-second.png');
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '返回预览', exact: true }).click();
    await page.getByRole('button', { name: /编辑已保存的蒙版/ }).click();
    await expect
        .poll(() =>
            page.locator('canvas').evaluate((canvas: HTMLCanvasElement) =>
                canvas
                    .getContext('2d')!
                    .getImageData(0, 0, canvas.width, canvas.height)
                    .data.some((value, index) => index % 4 === 3 && value > 0)
            )
        )
        .toBe(true);
    await page.locator('canvas').click({ position: { x: 90, y: 90 } });
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '生成编辑结果', exact: true }).click();
    expect(requests).toBe(0);
    await page.getByRole('button', { name: '保存蒙版', exact: true }).click();
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '生成编辑结果', exact: true }).click();
    await expect.poll(() => requests).toBe(1);
    expect(errors.filter((message) => message.includes('same key'))).toEqual([]);
});

test('legacy history migrates, 207 preserves failed images, and old filesystem images remain editable', async ({
    browser
}) => {
    const legacyContext = await browser.newContext();
    const page = await legacyContext.newPage();
    await mockWorkbench(page);
    await page.addInitScript(() => {
        if (!sessionStorage.getItem('legacy-seeded')) {
            localStorage.setItem(
                'openaiImageHistory',
                JSON.stringify([
                    {
                        timestamp: 123,
                        images: [{ filename: 'old-a.png' }, { filename: 'old-b.png' }],
                        prompt: 'old',
                        durationMs: 1,
                        quality: 'auto',
                        background: 'auto',
                        moderation: 'auto',
                        mode: 'generate',
                        costDetails: null
                    }
                ])
            );
            sessionStorage.setItem('legacy-seeded', 'true');
        }
    });
    await page.route('**/api/config', (route) =>
        route.fulfill({ json: { configured: true, source: 'env', storageMode: 'indexeddb' } })
    );
    await page.route('**/api/image-delete', (route) =>
        route.fulfill({
            status: 207,
            json: {
                results: [
                    { filename: 'old-a.png', success: true },
                    { filename: 'old-b.png', success: false }
                ]
            }
        })
    );
    await page.goto('/');
    await page.getByRole('button', { name: '创作记录', exact: true }).click();
    await page.getByRole('button', { name: '删除这条历史记录', exact: true }).click();
    await page.getByRole('button', { name: '删除', exact: true }).click();
    await expect(page.getByText(/1 张图片删除失败/)).toBeVisible();
    await expect(page.locator('button[aria-label="删除这条历史记录"]')).toHaveCount(1);
    await page.getByRole('button', { name: /^查看 .*生成的图片$/ }).click();
    await page.getByRole('button', { name: '继续编辑', exact: true }).click();
    await expect(page.locator('.studio-composer').getByText('old-b.png', { exact: true })).toBeVisible();
    await legacyContext.close();
});

test('two tabs retain both generations and streamed indexeddb images use completed bytes exactly once', async ({
    page,
    context
}) => {
    const other = await context.newPage();
    await mockWorkbench(other);
    await other.goto('/');
    for (const [target, filename] of [
        [page, 'tab-a.png'],
        [other, 'tab-b.png']
    ] as const) {
        await target.route('**/api/images', (route) =>
            route.fulfill({
                json: {
                    images: [{ filename, storageMode: 'fs', output_format: 'png', path: `/api/image/${filename}` }],
                    storageMode: 'fs',
                    usage
                }
            })
        );
        await target.locator('#prompt').fill(filename);
        await target.getByRole('button', { name: '生成图片', exact: true }).click();
        await expect(target.locator('.studio-recent-thumbnails button')).toHaveCount(filename === 'tab-a.png' ? 1 : 2);
        await expect(target.getByRole('button', { name: `回看 ${filename}`, exact: true })).toBeVisible();
    }
    await expect(page.locator('.studio-recent-thumbnails button')).toHaveCount(2);
    await expect(page.getByRole('button', { name: '回看 tab-b.png', exact: true })).toBeVisible();
    await expect(page.locator('.studio-history-item')).toHaveCount(0);
    await other.getByRole('button', { name: '创作记录', exact: true }).click();
    await expect(other.getByRole('button', { name: '删除这条历史记录', exact: true })).toHaveCount(2);
    await page.route('**/api/images', (route) =>
        route.fulfill({
            contentType: 'text/event-stream',
            body: [
                {
                    type: 'completed',
                    filename: 'stream.png',
                    output_format: 'png',
                    storageMode: 'indexeddb',
                    b64_json: png.toString('base64')
                },
                {
                    type: 'done',
                    images: [{ filename: 'stream.png', output_format: 'png', storageMode: 'indexeddb' }],
                    storageMode: 'indexeddb',
                    usage
                }
            ]
                .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                .join('')
        })
    );
    await page.locator('summary:visible').click();
    await page.locator('#gen-streaming').check();
    await page.getByRole('radio', { name: '1 张预览', exact: true }).click();
    await expect(page.locator('#gen-preview-note')).toContainText('可能直接返回成图');
    await page.locator('#prompt').fill('直接返回成图');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.locator('.studio-recent-thumbnails button')).toHaveCount(3);
    await expect(other.getByRole('button', { name: '删除这条历史记录', exact: true })).toHaveCount(3);
    await expect(page.locator('a[download="stream.png"]')).toHaveAttribute('href', /^blob:/);
    const downloaded = await page
        .locator('a[download="stream.png"]')
        .evaluate(async (link: HTMLAnchorElement) =>
            Array.from(new Uint8Array(await (await fetch(link.href)).arrayBuffer()))
        );
    expect(Buffer.from(downloaded)).toEqual(png);
    // The stream completed without a preview. Only the requested limit is stored.
    await other
        .locator('.studio-history-item')
        .filter({ hasText: '直接返回成图' })
        .getByRole('button', { name: '查看提示词', exact: true })
        .click();
    await expect(other.getByRole('dialog', { name: '创作详情' })).toContainText('开启 · 请求 1 张');
    await other.close();
});

test('quota failure keeps the generated original downloadable instead of dropping the result', async ({ page }) => {
    await page.evaluate(() => {
        const original = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function (value: unknown, key?: IDBValidKey) {
            if (this.name === 'images') throw new DOMException('test quota full', 'QuotaExceededError');
            return key === undefined ? original.call(this, value) : original.call(this, value, key);
        };
    });
    await page.route('**/api/images', (route) =>
        route.fulfill({
            json: {
                images: [
                    {
                        filename: 'quota.png',
                        output_format: 'png',
                        storageMode: 'indexeddb',
                        b64_json: png.toString('base64')
                    }
                ],
                storageMode: 'indexeddb',
                usage
            }
        })
    );
    await page.locator('#prompt').fill('quota test');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.getByText(/原图仍可预览和下载/)).toBeVisible();
    const link = page.locator('a[download="quota.png"]');
    await expect(link).toHaveAttribute('href', /^blob:/);
    const data = await link.evaluate(async (element: HTMLAnchorElement) =>
        Array.from(new Uint8Array(await (await fetch(element.href)).arrayBuffer()))
    );
    expect(Buffer.from(data)).toEqual(png);
    await page.getByRole('button', { name: '继续编辑', exact: true }).click();
    await expect(page.locator('.studio-composer').getByText('quota.png', { exact: true })).toBeVisible();
});

test('switching history during a pending save cannot revoke the new original after quota failure', async ({ page }) => {
    await page.route('**/api/images', (route) =>
        route.fulfill({
            json: {
                images: [
                    { filename: 'older.png', path: '/api/image/older.png', storageMode: 'fs', output_format: 'png' }
                ],
                usage
            }
        })
    );
    await page.locator('#prompt').fill('older image');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.getByRole('button', { name: '回看 older image', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '生成图片', exact: true })).toBeEnabled();
    await page.evaluate(() => {
        const original = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function (value: unknown, key?: IDBValidKey) {
            if (this.name !== 'images')
                return key === undefined ? original.call(this, value) : original.call(this, value, key);
            // Delay this request's error until the user has switched the visible history item.
            const request = {
                error: new DOMException('test quota full', 'QuotaExceededError'),
                result: undefined,
                onerror: null as ((event: Event) => void) | null,
                onsuccess: null
            };
            (window as Window & { failPendingImageSave?: () => void }).failPendingImageSave = () => {
                const event = new Event('error', { cancelable: true });
                Object.defineProperty(event, 'target', { value: request });
                request.onerror?.(event);
            };
            return request as unknown as IDBRequest<IDBValidKey>;
        };
    });
    await page.route('**/api/images', (route) =>
        route.fulfill({
            json: {
                images: [
                    {
                        filename: 'pending.png',
                        storageMode: 'indexeddb',
                        output_format: 'png',
                        b64_json: png.toString('base64')
                    }
                ],
                usage
            }
        })
    );
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect
        .poll(() =>
            page.evaluate(() => typeof (window as Window & { failPendingImageSave?: () => void }).failPendingImageSave)
        )
        .toBe('function');
    await page.getByRole('button', { name: '回看 older image', exact: true }).click();
    // The loading view hides the selected image; allow its render and passive effects to commit.
    await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    );
    await page.evaluate(() => (window as Window & { failPendingImageSave?: () => void }).failPendingImageSave!());
    await expect(page.getByText(/原图仍可预览和下载/)).toBeVisible();
    await expect(page.locator('.studio-output-slot a[download="older.png"]')).toBeVisible();
    await expect(page.locator('.studio-notices a[download="pending.png"]')).toBeVisible();
    await expect(page.getByText(/新作品已加入最近创作/)).toBeVisible();
    const link = page.locator('a[download="pending.png"]');
    await expect(link).toHaveAttribute('href', /^blob:/);
    const data = await link.evaluate(async (element: HTMLAnchorElement) =>
        Array.from(new Uint8Array(await (await fetch(element.href)).arrayBuffer()))
    );
    expect(Buffer.from(data)).toEqual(png);
});
