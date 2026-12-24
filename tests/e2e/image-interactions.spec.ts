import { expect, test, type Locator, type Page } from '@playwright/test';

async function png(page: Page, width: number, height: number, color = '#987654') {
    return Buffer.from(
        await page.evaluate(
            ({ width, height, color }) => {
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const context = canvas.getContext('2d')!;
                context.fillStyle = color;
                context.fillRect(0, 0, width, height);
                return canvas.toDataURL('image/png').split(',')[1];
            },
            { width, height, color }
        ),
        'base64'
    );
}

async function output(page: Page, images: { filename: string; bytes: Buffer }[]) {
    for (const image of images) {
        await page.route(`**/api/image/${image.filename}`, (route) =>
            route.fulfill({ contentType: 'image/png', body: image.bytes })
        );
        await page.route(`**/api/thumbnail/${image.filename}`, (route) =>
            route.fulfill({ contentType: 'image/png', body: image.bytes })
        );
    }
    await page.route('**/api/images', (route) =>
        route.fulfill({
            json: {
                storageMode: 'fs',
                images: images.map((image) => ({
                    filename: image.filename,
                    path: `/api/image/${image.filename}`,
                    output_format: 'png',
                    storageMode: 'fs'
                }))
            }
        })
    );
}

async function editSource(page: Page) {
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    const bytes = await png(page, 1024, 768);
    await page
        .locator('#image-files-input')
        .setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: bytes });
    await page.locator('#edit-prompt').fill('保留主体，调整背景。');
    await expect(page.getByRole('button', { name: '创建蒙版', exact: true })).toBeEnabled();
    return bytes;
}

async function scrollPosition(viewport: Locator) {
    return viewport.evaluate((element) => ({ x: element.scrollLeft, y: element.scrollTop }));
}

async function expectFit(viewport: Locator) {
    await expect
        .poll(() =>
            viewport.evaluate(
                (element) =>
                    element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1
            )
        )
        .toBe(true);
}

test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/config')
            return route.fulfill({ json: { configured: true, source: 'env', storageMode: 'fs' } });
        if (path === '/api/auth-status') return route.fulfill({ json: { passwordRequired: false } });
        return route.fulfill({ status: 503, json: { error: 'Unexpected mocked API request.' } });
    });
    await page.goto('/');
});

for (const viewport of [
    { width: 1366, height: 768 },
    { width: 320, height: 568 }
]) {
    test(`mask rejection stays visible and returning restores focus at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        let requests = 0;
        await page.route('**/api/images', (route) => {
            requests++;
            return route.fulfill({ status: 503, json: { error: 'Unsaved masks must not be submitted.' } });
        });
        await editSource(page);
        await page.getByRole('button', { name: '创建蒙版', exact: true }).click();
        await page.getByRole('button', { name: '上传蒙版', exact: true }).scrollIntoViewIfNeeded();
        await page
            .locator('#mask-file-input')
            .setInputFiles({ name: 'wrong-size.png', mimeType: 'image/png', buffer: await png(page, 128, 128) });
        const wrongSize = page.getByRole('alert').filter({ hasText: /蒙版尺寸.*必须与原图尺寸/ });
        await expect(wrongSize).toBeInViewport({ ratio: 1 });
        await page.getByRole('button', { name: '清空', exact: true }).click();
        const canvas = page.locator('canvas:visible');
        await canvas.click();
        await expect(page.getByRole('button', { name: '保存蒙版', exact: true })).toBeEnabled();
        const returnButton = page.getByRole('button', { name: '返回预览', exact: true });
        await returnButton.focus();
        await page.keyboard.press('Enter');
        if (viewport.width < 768) {
            await expect(page.getByRole('region', { name: '预览画布', exact: true })).toBeFocused();
            await page.getByRole('tab', { name: '创作', exact: true }).click();
        } else {
            await expect(page.getByRole('button', { name: '创建蒙版', exact: true })).toBeFocused();
        }
        await page.getByRole('button', { name: '生成编辑结果', exact: true }).click();
        await expect(page.getByRole('alert').filter({ hasText: '请先保存已绘制的蒙版，再提交编辑。' })).toBeInViewport({
            ratio: 1
        });
        expect(requests).toBe(0);
        await page.getByRole('button', { name: '打开蒙版保存', exact: true }).click();
        await page.getByRole('button', { name: '保存蒙版', exact: true }).click();
        await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
        await expect(page.getByRole('alert').filter({ hasText: '请先保存已绘制的蒙版，再提交编辑。' })).toHaveCount(0);
        expect(requests).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
}

test('completed originals zoom, pan and retain aspect ratio and download bytes', async ({ page }) => {
    const bytes = await png(page, 2560, 1600);
    await output(page, [{ filename: 'landscape.png', bytes }]);
    await page.locator('#prompt').fill('Landscape test');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    const viewport = page.getByRole('region', { name: '可缩放图片画布', exact: true });
    const image = page.getByAltText('生成的图片', { exact: true });
    await expect(page.getByRole('button', { name: '图片原始比例（100%）', exact: true })).toBeEnabled();
    await expectFit(viewport);
    const fitBounds = (await image.boundingBox())!;
    expect(fitBounds.width / fitBounds.height).toBeCloseTo(1.6, 2);
    await viewport.focus();
    await page.keyboard.press('1');
    await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveText('100%');
    expect((await image.boundingBox())!.width).toBeCloseTo(2560, 0);
    expect((await image.boundingBox())!.height).toBeCloseTo(1600, 0);
    const before = await scrollPosition(viewport);
    const bounds = (await viewport.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 - 90, bounds.y + bounds.height / 2 - 60, { steps: 4 });
    await page.mouse.up();
    const panned = await scrollPosition(viewport);
    expect(panned.x).toBeGreaterThan(before.x + 80);
    expect(panned.y).toBeGreaterThan(before.y + 50);
    await page.keyboard.press('ArrowLeft');
    expect((await scrollPosition(viewport)).x).toBeCloseTo(panned.x - 40, 0);
    await page.keyboard.press('+');
    await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveText('125%');
    await page.getByRole('button', { name: '缩小图片', exact: true }).click();
    await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveText('100%');
    await page.getByRole('button', { name: '适应图片画布', exact: true }).click();
    await expectFit(viewport);
    const download = page.getByRole('link', { name: '下载原图', exact: true });
    await expect(download).toHaveAttribute('href', '/api/image/landscape.png');
    const received = await download.evaluate(async (element: HTMLAnchorElement) =>
        Array.from(new Uint8Array(await (await fetch(element.href)).arrayBuffer()))
    );
    expect(Buffer.from(received)).toEqual(bytes);
});

test.describe('touch image viewport', () => {
    test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });

    test('touch pan works with 44px controls and no page overflow', async ({ page }) => {
        await output(page, [{ filename: 'touch.png', bytes: await png(page, 1600, 1200) }]);
        await page.locator('#prompt').fill('Touch test');
        await page.getByRole('button', { name: '生成图片', exact: true }).click();
        const viewport = page.getByRole('region', { name: '可缩放图片画布', exact: true });
        const original = page.getByRole('button', { name: '图片原始比例（100%）', exact: true });
        await expect(original).toBeEnabled();
        await original.tap();
        await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveText('100%');
        const before = await scrollPosition(viewport);
        const bounds = (await viewport.boundingBox())!;
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        const session = await page.context().newCDPSession(page);
        try {
            // Complete the touch gesture without fling before testing the next toolbar tap.
            await session.send('Input.synthesizeScrollGesture', {
                x,
                y,
                xDistance: -60,
                yDistance: -32,
                preventFling: true,
                gestureSourceType: 'touch',
                speed: 400
            });
        } finally {
            await session.detach();
        }
        expect((await scrollPosition(viewport)).x).toBeGreaterThan(before.x + 40);
        expect((await scrollPosition(viewport)).y).toBeGreaterThan(before.y + 20);
        const toolbar = page.locator('[aria-label="图片预览工具"]');
        for (const control of await toolbar.getByRole('button').all()) {
            const box = (await control.boundingBox())!;
            expect(box.height).toBeGreaterThanOrEqual(44);
            expect(box.width).toBeGreaterThanOrEqual(44);
        }
        await page.getByRole('button', { name: '适应图片画布', exact: true }).tap();
        await expectFit(viewport);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
});

test('grid selection and changing images reset the viewport to fit', async ({ page }) => {
    const originals: string[] = [];
    page.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith('/api/image/')) originals.push(path);
    });
    await output(page, [
        { filename: 'wide.png', bytes: await png(page, 2000, 1000) },
        { filename: 'tall.png', bytes: await png(page, 1000, 2000) }
    ]);
    await page.route('**/api/thumbnail/tall.png', (route) => route.fulfill({ status: 404 }));
    await page.locator('#prompt').fill('Two images');
    await page.getByText('更多参数', { exact: true }).filter({ visible: true }).click();
    const count = page.locator('#gen-n-slider [role="slider"]');
    await count.focus();
    await page.keyboard.press('ArrowRight');
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.getByRole('button', { name: '查看第 1 张图片', exact: true })).toBeVisible();
    await expect(page.locator('.studio-image-tile').first().locator('img')).toHaveAttribute(
        'src',
        /\/api\/thumbnail\/wide\.png$/
    );
    await expect(page.getByText('预览不可用，点击查看原图')).toBeVisible();
    expect(originals).toEqual([]);
    await expect(page.getByRole('button', { name: '放大图片', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '查看第 1 张图片', exact: true }).click();
    await page.getByRole('button', { name: '图片原始比例（100%）', exact: true }).click();
    expect(originals).toEqual(['/api/image/wide.png']);
    await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveText('100%');
    await page.getByRole('button', { name: '下一张图片', exact: true }).click();
    const viewport = page.getByRole('region', { name: '可缩放图片画布', exact: true });
    await expect(page.getByRole('button', { name: '图片原始比例（100%）', exact: true })).toBeEnabled();
    await expectFit(viewport);
    expect(originals).toEqual(['/api/image/wide.png', '/api/image/tall.png']);
    expect(
        (await page.getByAltText('生成的图片', { exact: true }).boundingBox())!.width /
            (await page.getByAltText('生成的图片', { exact: true }).boundingBox())!.height
    ).toBeCloseTo(0.5, 2);
    await page.getByRole('button', { name: '显示网格视图', exact: true }).click();
    await expect(page.getByRole('button', { name: '查看第 2 张图片', exact: true })).toBeFocused();
    await expect(page.getByRole('button', { name: '放大图片', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '查看第 1 张图片', exact: true }).click();
    await expect(page.getByRole('button', { name: '图片原始比例（100%）', exact: true })).toBeEnabled();
    await expectFit(viewport);
});

test('oversize and cancelled originals preserve the editing draft and its existing reference', async ({ page }) => {
    await editSource(page);
    await output(page, [{ filename: 'limit.png', bytes: await png(page, 640, 480) }]);
    await page.getByRole('button', { name: '生成编辑结果', exact: true }).click();
    const send = page.getByRole('button', { name: '继续编辑', exact: true });
    const original = page.getByAltText('第 1 张参考图片预览', { exact: true });
    const initialUrl = await original.getAttribute('src');
    await page.evaluate(() => {
        const fetch = window.fetch.bind(window);
        let calls = 0;
        window.fetch = async (input, options) => {
            if (!String(input).endsWith('/api/image/limit.png')) return fetch(input, options);
            calls++;
            if (calls === 1)
                return new Response(
                    new ReadableStream({
                        cancel() {
                            document.body.dataset.limitCancelled = 'yes';
                        }
                    }),
                    { headers: { 'Content-Length': '33554432', 'Content-Type': 'image/png' } }
                );
            return new Promise<Response>((_, reject) => {
                options?.signal?.addEventListener('abort', () => {
                    document.body.dataset.readAborted = 'yes';
                    reject(new DOMException('aborted', 'AbortError'));
                });
            });
        };
    });
    await send.click();
    await expect(page.getByRole('alert').filter({ hasText: '超过编辑上限' })).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-limit-cancelled', 'yes');
    await expect(original).toHaveAttribute('src', initialUrl!);
    await send.click();
    await page.getByRole('button', { name: '取消读取', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-read-aborted', 'yes');
    await expect(page.getByText('已停止读取原图。')).toBeVisible();
    await expect(original).toHaveAttribute('src', initialUrl!);
    await expect(page.locator('#edit-prompt')).toHaveValue('保留主体，调整背景。');
    await expect(page.locator('a[download="limit.png"]')).toHaveAttribute('href', '/api/image/limit.png');
});

test('hold-original comparison preserves zoom and returns to the result on release', async ({ page }) => {
    await editSource(page);
    await output(page, [{ filename: 'comparison-zoom.png', bytes: await png(page, 2048, 1536, '#819387') }]);
    await page.getByRole('button', { name: '生成编辑结果', exact: true }).click();
    await page.getByRole('button', { name: '图片原始比例（100%）', exact: true }).click();
    const viewport = page.getByRole('region', { name: '可缩放图片画布', exact: true });
    const position = await scrollPosition(viewport);
    const compare = page.getByRole('button', { name: '按住查看原图', exact: true });
    await compare.focus();
    await page.keyboard.down('Space');
    await expect(page.getByAltText('编辑前原图', { exact: true })).toBeVisible();
    await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveText('100%');
    await page.keyboard.up('Space');
    await expect(page.getByAltText('生成的图片', { exact: true })).toBeVisible();
    expect(await scrollPosition(viewport)).toEqual(position);
    await compare.hover();
    await page.mouse.down();
    await expect(page.getByAltText('编辑前原图', { exact: true })).toBeVisible();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await expect(page.getByAltText('生成的图片', { exact: true })).toBeVisible();
    await expect(page.getByLabel('图片缩放比例', { exact: true })).toHaveText('100%');
});
