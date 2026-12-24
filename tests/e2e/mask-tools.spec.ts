import { expect, test, type Locator, type Page } from '@playwright/test';

async function imagePng(page: Page, size = 256, mask = false) {
    const base64 = await page.evaluate(
        ({ size, mask }) => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = size;
            const context = canvas.getContext('2d')!;
            context.fillStyle = mask ? '#000000' : '#987654';
            context.fillRect(0, 0, size, size);
            if (mask) context.clearRect(32, 32, 48, 48);
            return canvas.toDataURL('image/png').split(',')[1];
        },
        { size, mask }
    );
    return Buffer.from(base64, 'base64');
}

async function editSource(page: Page, size = 256) {
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    const source = await imagePng(page, size);
    await page
        .locator('#image-files-input')
        .setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: source });
    await page.locator('#edit-prompt').fill('Edit this reference');
    await expect(page.getByRole('button', { name: '创建蒙版', exact: true })).toBeEnabled();
    return source;
}

async function drawAt(canvas: Locator, x: number, y: number) {
    const dimensions = await canvas.evaluate((element: HTMLCanvasElement) => ({
        width: element.width,
        height: element.height
    }));
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('Mask canvas is not visible.');
    await canvas.click({
        position: { x: (x / dimensions.width) * bounds.width, y: (y / dimensions.height) * bounds.height }
    });
}

async function overlayAlpha(canvas: Locator, points: [number, number][]) {
    return canvas.evaluate(
        (element: HTMLCanvasElement, points) =>
            points.map(([x, y]) => element.getContext('2d')!.getImageData(x, y, 1, 1).data[3]),
        points
    );
}

async function exportedMask(page: Page, points: [number, number][]) {
    return page
        .getByAltText('已生成的蒙版预览', { exact: true })
        .evaluate(async (element: HTMLImageElement, points) => {
            const bitmap = await createImageBitmap(await (await fetch(element.src)).blob());
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(bitmap, 0, 0);
            bitmap.close();
            const digest = await crypto.subtle.digest(
                'SHA-256',
                context.getImageData(0, 0, canvas.width, canvas.height).data
            );
            return {
                alpha: points.map(([x, y]) => context.getImageData(x, y, 1, 1).data[3]),
                digest: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
            };
        }, points);
}

async function saveMask(page: Page) {
    await page.getByRole('button', { name: '保存蒙版', exact: true }).click();
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
}

async function draftMaskState(page: Page) {
    return page.evaluate(
        () =>
            new Promise<{ base: boolean; saved: boolean; points: number }>((resolve, reject) => {
                const request = indexedDB.open('ImageDB');
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const db = request.result;
                    const transaction = db.transaction('drafts', 'readonly');
                    const records = transaction.objectStore('drafts').getAll();
                    records.onerror = () => reject(records.error);
                    records.onsuccess = () => {
                        const draft = records.result
                            .filter((record) => record.mode === 'edit')
                            .sort((a, b) => b.updatedAt - a.updatedAt)[0];
                        resolve({ base: !!draft?.baseMask, saved: !!draft?.mask, points: draft?.points?.length ?? 0 });
                    };
                    transaction.oncomplete = transaction.onabort = () => db.close();
                };
            })
    );
}

test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/config')
            return route.fulfill({ json: { configured: true, source: 'env', storageMode: 'fs' } });
        if (path === '/api/auth-status') return route.fulfill({ json: { passwordRequired: false } });
        return route.fulfill({ status: 503, json: { error: 'No real API calls are permitted in this suite.' } });
    });
    await page.goto('/');
});

test('mask undo and redo operate on strokes, uploaded bases and clear without intercepting text undo', async ({
    page
}) => {
    await editSource(page);
    await page.getByRole('button', { name: '创建蒙版', exact: true }).click();
    await page
        .locator('#mask-file-input')
        .setInputFiles({ name: 'base.png', mimeType: 'image/png', buffer: await imagePng(page, 256, true) });
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
    const canvas = page.locator('canvas:visible');
    const samples: [number, number][] = [
        [48, 48],
        [180, 80],
        [180, 180]
    ];
    await drawAt(canvas, 180, 80);
    await drawAt(canvas, 180, 180);
    await page.keyboard.press('Control+z');
    await expect.poll(() => overlayAlpha(canvas, samples)).toEqual([128, 128, 0]);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => overlayAlpha(canvas, samples)).toEqual([128, 128, 128]);
    await page.locator('#edit-prompt').focus();
    await page.keyboard.press('Control+z');
    await expect.poll(() => overlayAlpha(canvas, samples)).toEqual([128, 128, 128]);
    await saveMask(page);
    expect((await exportedMask(page, samples)).alpha).toEqual([0, 0, 0]);
    await page.getByRole('button', { name: '清空', exact: true }).click();
    await expect.poll(() => overlayAlpha(canvas, samples)).toEqual([0, 0, 0]);
    await page.getByRole('button', { name: '撤销蒙版操作', exact: true }).click();
    await expect.poll(() => overlayAlpha(canvas, samples)).toEqual([128, 128, 128]);
    await page.getByRole('button', { name: '重做蒙版操作', exact: true }).click();
    await expect.poll(() => overlayAlpha(canvas, samples)).toEqual([0, 0, 0]);
});

test('a live drag has stable overlapping opacity, commits on blur and undoes in one step', async ({ page }) => {
    await editSource(page, 1024);
    await page.getByRole('button', { name: '创建蒙版', exact: true }).click();
    const canvas = page.locator('canvas:visible');
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Missing visible mask canvas');
    const samples: [number, number][] = [
        [256, 512],
        [512, 512],
        [768, 512],
        [512, 420]
    ];
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 4, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, y, { steps: 28 });
    await page.mouse.move(box.x + box.width / 2, y, { steps: 14 });
    await expect.poll(() => overlayAlpha(canvas, samples)).toEqual([128, 128, 128, 0]);
    await expect(page.getByRole('button', { name: '保存蒙版', exact: true })).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.mouse.up();
    await saveMask(page);
    expect((await exportedMask(page, samples)).alpha).toEqual([0, 0, 0, 255]);
    await page.getByRole('button', { name: '撤销蒙版操作', exact: true }).click();
    await expect.poll(() => overlayAlpha(canvas, samples)).toEqual([0, 0, 0, 0]);
    await expect(page.getByRole('button', { name: '撤销蒙版操作', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '重做蒙版操作', exact: true }).click();
    await expect.poll(() => overlayAlpha(canvas, samples)).toEqual([128, 128, 128, 0]);
});

test('an oversized first reference blocks the mask canvas and editing until replaced', async ({ page }) => {
    let requests = 0;
    await page.route('**/api/images', (route) => {
        requests++;
        return route.abort();
    });
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    await page.locator('#edit-prompt').fill('校验长边');
    const data = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 8193;
        canvas.height = 8;
        return canvas.toDataURL().split(',')[1];
    });
    const input = page.locator('#image-files-input');
    await input.setInputFiles({ name: 'wide.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
    const error = page.getByText(/8193×8，超出尺寸限制/);
    await expect(error).toBeVisible();
    await expect(page.getByRole('button', { name: '创建蒙版', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '生成编辑结果', exact: true })).toBeDisabled();
    await input.setInputFiles({ name: 'valid.png', mimeType: 'image/png', buffer: await imagePng(page) });
    await expect(error).toBeVisible();
    await page.getByRole('button', { name: '移除第 1 张图片', exact: true }).click();
    await expect(error).toHaveCount(0);
    await expect(page.getByRole('button', { name: '创建蒙版', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: '生成编辑结果', exact: true })).toBeEnabled();
    expect(requests).toBe(0);
});

test('zoom preserves native mask coordinates and hand or space dragging does not draw', async ({ page }) => {
    await editSource(page, 1024);
    await page.getByRole('button', { name: '创建蒙版', exact: true }).click();
    const viewport = page.getByRole('region', { name: '可缩放蒙版画布', exact: true });
    const canvas = page.locator('canvas:visible');
    await page.getByRole('button', { name: '原始比例（100%）', exact: true }).click();
    await expect(page.getByLabel('缩放比例', { exact: true })).toHaveText('100%');
    await viewport.evaluate((element) => {
        element.scrollLeft = 0;
        element.scrollTop = 0;
    });
    await drawAt(canvas, 100, 100);
    await page.getByRole('button', { name: '放大蒙版画布', exact: true }).click();
    await expect(page.getByLabel('缩放比例', { exact: true })).toHaveText('125%');
    await viewport.evaluate((element) => {
        element.scrollLeft = 0;
        element.scrollTop = 0;
    });
    await drawAt(canvas, 200, 200);
    await saveMask(page);
    const before = await exportedMask(page, [
        [100, 100],
        [200, 200],
        [800, 800]
    ]);
    expect(before.alpha).toEqual([0, 0, 255]);
    for (const method of ['hand', 'space']) {
        await viewport.evaluate((element) => {
            element.scrollLeft = 0;
            element.scrollTop = 0;
        });
        await page.getByRole('radio', { name: method === 'hand' ? '拖动蒙版画布' : '画笔', exact: true }).click();
        await viewport.focus();
        if (method === 'space') await page.keyboard.down('Space');
        const bounds = (await viewport.boundingBox())!;
        await page.mouse.move(bounds.x + 300, bounds.y + 300);
        await page.mouse.down();
        await page.mouse.move(bounds.x + 180, bounds.y + 180, { steps: 5 });
        await page.mouse.up();
        if (method === 'space') await page.keyboard.up('Space');
        await expect.poll(() => viewport.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
        await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    }
    await saveMask(page);
    expect((await exportedMask(page, [])).digest).toBe(before.digest);
    await page.getByRole('button', { name: '适配蒙版画布', exact: true }).click();
    await expect
        .poll(() =>
            viewport.evaluate(
                (element) =>
                    element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1
            )
        )
        .toBe(true);
});

test('draft reload restores the original mask layer and unsaved strokes without double compositing', async ({
    page
}) => {
    await editSource(page);
    await page.getByRole('button', { name: '创建蒙版', exact: true }).click();
    await page
        .locator('#mask-file-input')
        .setInputFiles({ name: 'base.png', mimeType: 'image/png', buffer: await imagePng(page, 256, true) });
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeVisible();
    await drawAt(page.locator('canvas:visible'), 180, 80);
    await saveMask(page);
    const original = await exportedMask(page, []);
    await expect.poll(() => draftMaskState(page)).toEqual({ base: true, saved: true, points: 1 });
    await page.reload();
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    await expect(page.locator('#edit-prompt')).toHaveValue('Edit this reference');
    await page.getByRole('button', { name: /编辑已保存的蒙版/ }).click();
    await expect
        .poll(() =>
            overlayAlpha(page.locator('canvas:visible'), [
                [48, 48],
                [180, 80]
            ])
        )
        .toEqual([128, 128]);
    await saveMask(page);
    expect((await exportedMask(page, [])).digest).toBe(original.digest);
    await drawAt(page.locator('canvas:visible'), 180, 180);
    await expect.poll(() => draftMaskState(page)).toEqual({ base: true, saved: false, points: 2 });
    await page.reload();
    await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
    await expect(page.locator('#edit-prompt')).toHaveValue('Edit this reference');
    await page.getByRole('button', { name: '创建蒙版', exact: true }).click();
    await expect
        .poll(() =>
            overlayAlpha(page.locator('canvas:visible'), [
                [48, 48],
                [180, 80],
                [180, 180]
            ])
        )
        .toEqual([128, 128, 128]);
    await page.getByRole('button', { name: '撤销蒙版操作', exact: true }).click();
    await expect
        .poll(() =>
            overlayAlpha(page.locator('canvas:visible'), [
                [48, 48],
                [180, 80],
                [180, 180]
            ])
        )
        .toEqual([128, 0, 0]);
});

test('hold-to-compare returns to the result and keeps the submitted reference after source replacement', async ({
    page
}) => {
    const reference = await editSource(page);
    const output = await imagePng(page, 64);
    await page.route('**/api/image/comparison.png', (route) =>
        route.fulfill({ contentType: 'image/png', body: output })
    );
    await page.route('**/api/thumbnail/comparison.png', (route) =>
        route.fulfill({ contentType: 'image/png', body: output })
    );
    await page.route('**/api/images', (route) =>
        route.fulfill({
            json: {
                images: [
                    {
                        filename: 'comparison.png',
                        output_format: 'png',
                        storageMode: 'fs',
                        path: '/api/image/comparison.png'
                    }
                ]
            }
        })
    );
    await page.getByRole('button', { name: '生成编辑结果', exact: true }).click();
    const compare = page.getByRole('button', { name: '按住查看原图', exact: true });
    await expect(compare).toBeVisible();
    await compare.hover();
    await page.mouse.down();
    const original = page.getByAltText('编辑前原图', { exact: true });
    await expect(original).toBeVisible();
    const bytes = await original.evaluate(async (element: HTMLImageElement) =>
        Array.from(new Uint8Array(await (await fetch(element.src)).arrayBuffer()))
    );
    expect(Buffer.from(bytes)).toEqual(reference);
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await expect(page.getByAltText('生成的图片', { exact: true })).toBeVisible();
    await compare.focus();
    await page.keyboard.down('Space');
    await expect(original).toBeVisible();
    await page.keyboard.up('Space');
    await expect(page.getByAltText('生成的图片', { exact: true })).toBeVisible();
    await page
        .locator('#image-files-input')
        .setInputFiles({ name: 'other.png', mimeType: 'image/png', buffer: output });
    await page.getByRole('button', { name: '移除第 1 张图片', exact: true }).click();
    await compare.focus();
    await page.keyboard.down('Enter');
    await expect(original).toBeVisible();
    const afterReplacement = await original.evaluate(async (element: HTMLImageElement) =>
        Array.from(new Uint8Array(await (await fetch(element.src)).arrayBuffer()))
    );
    expect(Buffer.from(afterReplacement)).toEqual(reference);
    await page.keyboard.up('Enter');
    await page.getByRole('tab', { name: '文生图', exact: true }).filter({ visible: true }).click();
    await expect(compare).toHaveCount(0);
});
