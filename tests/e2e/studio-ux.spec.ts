import { expect, test, type Page } from '@playwright/test';

async function studio(page: Page) {
    let requests = 0;
    let image: Buffer;
    const originals: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (event) => {
        if (event.type() === 'error') errors.push(event.text());
    });
    await page.route('**/api/**', (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/config')
            return route.fulfill({ json: { configured: true, source: 'env', storageMode: 'fs' } });
        if (pathname === '/api/auth-status') return route.fulfill({ json: { passwordRequired: false } });
        if (pathname === '/api/images') {
            requests++;
            const names = ['studio-first.png', 'studio-second.png'];
            return route.fulfill({
                json: {
                    images: names.map((filename) => ({
                        filename,
                        storageMode: 'fs',
                        output_format: 'png',
                        path: '/api/image/' + filename
                    }))
                }
            });
        }
        if (pathname.startsWith('/api/image/')) originals.push(pathname);
        if (pathname.startsWith('/api/image/') || pathname.startsWith('/api/thumbnail/'))
            return route.fulfill({ contentType: 'image/png', body: image });
        return route.fulfill({ status: 503, json: { error: '未配置模拟响应' } });
    });
    await page.goto('/');
    await expect(page.locator('.studio-draft-status')).toContainText('草稿已保存');
    image = Buffer.from(
        await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = 2048;
            canvas.height = 1536;
            const context = canvas.getContext('2d')!;
            context.fillStyle = '#37436e';
            context.fillRect(0, 0, canvas.width, canvas.height);
            return canvas.toDataURL('image/png').split(',')[1];
        }),
        'base64'
    );
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const tab = (name: string) => page.getByRole('tab', { name, exact: true });
    return { button, tab, requests: () => requests, errors, originals, image };
}

test('keyboard mode switching, additive ideas, custom size validation and request controls', async ({ page }) => {
    const { button, tab, requests, errors } = await studio(page);
    const prompt = page.locator('#prompt');
    await tab('文生图').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab('参考图编辑')).toBeFocused();
    await expect(page.locator('#edit-form')).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(tab('文生图')).toBeFocused();
    await button('使用自然风景灵感').click();
    await expect(prompt).toBeFocused();
    const start = await prompt.inputValue();
    await button('灵感').click();
    await button('产品摄影').click();
    expect(await prompt.inputValue()).toContain(start + '\n一瓶');
    await button('自定义').click();
    const width = page.locator('#gen-custom-width');
    const height = page.locator('#gen-custom-height');
    await width.fill('');
    await expect(width).toHaveValue('');
    await width.fill('1001');
    await expect(button('生成图片')).toBeDisabled();
    await prompt.press('Control+Enter');
    expect(requests()).toBe(0);
    await width.fill('1536');
    await button('交换宽高').click();
    await expect(width).toHaveValue('1024');
    await expect(height).toHaveValue('1536');
    await page.locator('#gen-quality').click();
    await page.getByRole('option', { name: '最高', exact: true }).click();
    await page.locator('#model-select').click();
    await page.getByRole('option', { name: 'gpt-image-2', exact: true }).click();
    await expect(page.locator('#gen-quality')).toContainText('自动');
    await page.locator('summary:visible').click();
    const streaming = page.locator('#gen-streaming');
    await streaming.check();
    await button('增加生成张数').click();
    await expect(streaming).not.toBeChecked();
    await expect(streaming).toBeDisabled();
    await expect(page.getByRole('slider', { name: '生成张数' })).toHaveAttribute('aria-valuenow', '2');
    await button('减少生成张数').click();
    await expect(streaming).toBeEnabled();
    await expect(button('减少生成张数')).toBeDisabled();
    expect(requests()).toBe(0);
    expect(errors).toEqual([]);
});

test('one shortcut submission, cursor anchored zoom and keyboard grid navigation keep original reads bounded', async ({
    page
}) => {
    const { button, requests, originals, errors } = await studio(page);
    await button('增加生成张数').click();
    await page.locator('#prompt').fill('方向键与缩放测试');
    await page.locator('#prompt').press('Control+Enter');
    const first = button('查看第 1 张图片');
    await expect(first).toBeVisible();
    expect(requests()).toBe(1);
    expect(originals).toEqual([]);
    await first.click();
    await button('图片原始比例（100%）').click();
    const viewport = page.getByRole('region', { name: '可缩放图片画布' });
    const image = page.getByAltText('生成的图片', { exact: true });
    const box = (await viewport.boundingBox())!;
    const x = box.x + box.width * 0.36;
    const y = box.y + box.height * 0.4;
    const point = async () => {
        const r = (await image.boundingBox())!;
        return { x: ((x - r.x) * 2048) / r.width, y: ((y - r.y) * 1536) / r.height };
    };
    const before = await point();
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -100);
    await expect(page.getByLabel('图片缩放比例')).toHaveText('125%');
    const after = await point();
    expect(Math.abs(before.x - after.x)).toBeLessThan(1);
    expect(Math.abs(before.y - after.y)).toBeLessThan(1);
    await viewport.dblclick();
    await expect(button('适应图片画布')).toHaveAttribute('aria-pressed', 'true');
    await viewport.press('PageDown');
    await expect(page.locator('a[download="studio-second.png"]')).toBeVisible();
    await expect(button('适应图片画布')).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(button('查看第 2 张图片')).toBeFocused();
    expect(originals).toEqual(['/api/image/studio-first.png', '/api/image/studio-second.png']);
    expect(errors).toEqual([]);
});

test('a delayed edit draft gates file selection, invalid drops are explained and changing the mask source requires consent', async ({
    page
}) => {
    await page.addInitScript(() => {
        const request = navigator.locks.request.bind(navigator.locks);
        const release = new Promise<void>((resolve) =>
            document.addEventListener('resume-edit-session', () => resolve(), { once: true })
        );
        navigator.locks.request = ((name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) =>
            name.startsWith('openimage-draft:') && name.endsWith(':edit')
                ? release.then(() => request(name, options, callback))
                : request(name, options, callback)) as typeof navigator.locks.request;
    });
    const { button, tab, requests, errors, image } = await studio(page);
    await tab('参考图编辑').click();
    await expect(page.getByText('草稿恢复完成后可添加参考图')).toBeVisible();
    await expect(page.locator('#image-files-input')).toHaveCount(0);
    await page.evaluate(() => document.dispatchEvent(new Event('resume-edit-session')));
    await expect(page.locator('#image-files-input')).toBeEnabled();
    const transfer = async (kind: 'drop' | 'paste', name: string, type = 'image/png') => {
        await page.evaluate(
            ({ kind, name, type, bytes }) => {
                const files = new DataTransfer();
                files.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name, { type }));
                const target = document.querySelector('.studio-dropzone')!;
                if (kind === 'drop') {
                    target.dispatchEvent(
                        new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: files })
                    );
                    target.dispatchEvent(
                        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files })
                    );
                } else
                    target.dispatchEvent(
                        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: files })
                    );
            },
            { kind, name, type, bytes: image.toString('base64') }
        );
    };
    await transfer('drop', 'not-an-image.txt', 'text/plain');
    const uploadAlert = page.getByRole('form', { name: '参考图与编辑' }).getByRole('alert');
    await expect(uploadAlert).toContainText('格式不支持');
    await transfer('drop', 'first.png');
    await expect(uploadAlert).toHaveCount(0);
    await transfer('paste', 'second.png');
    await expect(page.locator('.studio-ref-list li')).toHaveCount(2);
    const preview = button('放大查看第 2 张参考图');
    const source = await preview.locator('img').getAttribute('src');
    await preview.click();
    await expect(page.getByRole('dialog').getByAltText('参考图 2 大图')).toHaveAttribute('src', source!);
    await page.keyboard.press('Escape');
    await expect(preview).toBeFocused();
    await button('将第 2 张图片设为主图').click();
    const first = page.locator('.studio-ref-list li').first();
    await expect(first).toContainText('second.png');
    await button('创建蒙版').click();
    await page.locator('canvas:visible').click();
    await expect(page.getByText('蒙版未保存', { exact: true })).toBeVisible();
    await button('返回预览').click();
    await button('移除第 1 张图片').click();
    await expect(page.getByRole('dialog', { name: '移除主图？' })).toBeVisible();
    await button('取消').click();
    await expect(first).toContainText('second.png');
    await button('将第 2 张图片设为主图').click();
    await button('确认并清除蒙版').click();
    await expect(first).toContainText('first.png');
    await button('创建蒙版').click();
    await expect(button('保存蒙版')).toBeDisabled();
    await expect(button('撤销蒙版操作')).toBeDisabled();
    expect(requests()).toBe(0);
    expect(errors).toEqual([]);
});

test('small screen scroll stays inside the composer, viewport insets and mask actions stay reachable', async ({
    page
}) => {
    await page.setViewportSize({ width: 320, height: 568 });
    const { button, tab, image, errors } = await studio(page);
    const footer = page.locator('[data-slot="card-footer"]:visible');
    const bounds = (await footer.boundingBox())!;
    await page.locator('summary:visible').click();
    await page.locator('#gen-streaming').check();
    const choices = page.getByRole('radio', { name: /张预览/ });
    await expect(choices).toHaveCount(3);
    for (const choice of await choices.all()) {
        // Wait for the expanding panel to settle before measuring the actual hit target.
        await choice.click({ trial: true });
        const size = (await choice.boundingBox())!;
        expect(size.width).toBeGreaterThanOrEqual(44);
        expect(size.height).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole('radio', { name: 'JPEG', exact: true }).click();
    await expect(page.locator('.studio-header')).toBeInViewport({ ratio: 1 });
    expect((await footer.boundingBox())!.y).toBeCloseTo(bounds.y, 0);
    expect(await page.locator('.studio-app').evaluate((el) => el.scrollTop)).toBe(0);
    await page.locator('#prompt').focus();
    await page.evaluate(() => {
        Object.defineProperty(visualViewport!, 'height', { configurable: true, value: 308 });
        visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expect
        .poll(async () => (await footer.boundingBox())!.y + (await footer.boundingBox())!.height)
        .toBeLessThanOrEqual(309);
    await expect(page.locator('#prompt')).toBeInViewport();
    await page.evaluate(() => {
        Reflect.deleteProperty(visualViewport!, 'height');
        visualViewport!.dispatchEvent(new Event('resize'));
    });
    await tab('参考图编辑').click();
    await page
        .locator('#image-files-input')
        .setInputFiles({ name: 'mobile.png', mimeType: 'image/png', buffer: image });
    await button('创建蒙版').click();
    await page.locator('canvas:visible').click();
    for (const name of ['保存蒙版', '清空', '上传蒙版', '返回预览', '撤销蒙版操作', '适配蒙版画布']) {
        const action = button(name);
        await expect(action).toBeInViewport({ ratio: 1 });
        const size = (await action.boundingBox())!;
        expect(size.width).toBeGreaterThanOrEqual(44);
        expect(size.height).toBeGreaterThanOrEqual(44);
    }
    await button('保存蒙版').click();
    await expect(page.getByText('蒙版已保存', { exact: true })).toBeInViewport({ ratio: 1 });
    expect(errors).toEqual([]);
});

test('library search recovery, direct reuse, copy confirmation and safe deletion controls', async ({ page }) => {
    await page.addInitScript(() =>
        Object.defineProperty(navigator, 'clipboard', {
            value: {
                writeText: (text: string) => {
                    document.body.dataset.copied = text;
                    return Promise.resolve();
                }
            }
        })
    );
    const { button, requests, errors } = await studio(page);
    await page.locator('#prompt').fill('海岛日出');
    await button('增加生成张数').click();
    await button('生成图片').click();
    await expect(button('查看第 2 张图片')).toBeVisible();
    await page.locator('#prompt').fill('新草稿');
    await button('创作记录').click();
    const search = page.getByRole('textbox', { name: '搜索创作记录' });
    await search.fill('无匹配');
    await expect(button('清除筛选')).toBeVisible();
    await button('清除筛选').click();
    await expect(search).toBeFocused();
    await search.fill('海岛');
    await button('清除搜索').click();
    await expect(search).toHaveValue('');
    await button('查看提示词').click();
    await button('复制提示词').click();
    await expect(page.locator('body')).toHaveAttribute('data-copied', '海岛日出');
    await expect(button('已复制')).toBeVisible();
    await page.keyboard.press('Escape');
    await button('删除这条历史记录').click();
    await expect(page.getByRole('dialog')).toContainText('海岛日出');
    await button('取消').click();
    await button('清空记录').click();
    await expect(page.getByRole('dialog')).toContainText('含收藏，共 2 张图片');
    await button('取消').click();
    await button('快速复用参数').click();
    await expect(page.locator('#prompt')).toHaveValue('新草稿');
    await button('确认复用').click();
    await expect(page.locator('#prompt')).toHaveValue('海岛日出');
    expect(requests()).toBe(1);
    expect(errors).toEqual([]);
});

test('a double click starts only one stream, and stopping after a completion preserves the received bytes', async ({
    page
}) => {
    const { button, errors, image } = await studio(page);
    await page.evaluate((bytes) => {
        const original = window.fetch.bind(window);
        let count = 0;
        window.fetch = async (input, init) => {
            if (String(input) !== '/api/images') return original(input, init);
            document.body.dataset.streamCount = String(++count);
            const events = [
                { type: 'partial_image', index: 0, b64_json: bytes },
                {
                    type: 'completed',
                    filename: 'early-result.png',
                    storageMode: 'indexeddb',
                    output_format: 'png',
                    b64_json: bytes
                }
            ];
            return new Response(
                new ReadableStream({
                    start(controller) {
                        const chunk = events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('');
                        controller.enqueue(new TextEncoder().encode(chunk));
                    },
                    cancel() {
                        document.body.dataset.streamStopped = 'yes';
                    }
                }),
                { headers: { 'Content-Type': 'text/event-stream' } }
            );
        };
    }, image.toString('base64'));
    await page.locator('#prompt').fill('验证停止');
    await page.locator('summary:visible').click();
    await page.locator('#gen-streaming').check();
    const submit = button('生成图片');
    const before = await submit.boundingBox();
    await submit.dblclick();
    await expect(page.getByAltText('生成过程中的预览图片')).toBeVisible();
    await expect(page.locator('.studio-progress')).toContainText('正在生成预览');
    await expect(page.locator('body')).toHaveAttribute('data-stream-count', '1');
    expect((await button('正在生成…').boundingBox())?.width).toBe(before?.width);
    await button('停止任务').click();
    await expect(page.locator('body')).toHaveAttribute('data-stream-stopped', 'yes');
    await expect(page.locator('.studio-notices')).toContainText('已保留完成的 1 张图片');
    const link = page.getByRole('link', { name: '下载原图' });
    await expect(link).toHaveAttribute('href', /^blob:/);
    const event = page.waitForEvent('download');
    await link.click();
    await expect(page.getByText('开始下载', { exact: true })).toBeVisible();
    const download = await event;
    const { readFile } = await import('node:fs/promises');
    expect(await readFile((await download.path())!)).toEqual(image);
    await expect(page.locator('.studio-recent-thumbnails button')).toHaveCount(1);
    expect(errors).toEqual([]);
});

test('continue editing protects existing references and only replaces them after confirmation', async ({ page }) => {
    const { button, tab, image, errors, requests } = await studio(page);
    await tab('参考图编辑').click();
    await page.locator('#edit-prompt').fill('保留编辑描述');
    await page
        .locator('#image-files-input')
        .setInputFiles(['keep.png', 'also-keep.png'].map((name) => ({ name, mimeType: 'image/png', buffer: image })));
    await expect(button('创建蒙版')).toBeEnabled();
    await tab('文生图').click();
    await page.locator('#prompt').fill('新的生成结果');
    await button('增加生成张数').click();
    await button('生成图片').click();
    await button('查看第 2 张图片').click();
    await button('继续编辑').click();
    await expect(page.getByRole('dialog')).toContainText('2 张参考图');
    await button('取消').click();
    await expect(button('继续编辑')).toBeFocused();
    await tab('参考图编辑').click();
    await expect(page.locator('.studio-ref-list li')).toHaveCount(2);
    await button('继续编辑').click();
    await button('替换参考图').click();
    await expect(page.locator('.studio-ref-list li')).toHaveCount(1);
    await expect(page.locator('.studio-ref-list li')).toContainText('studio-second.png');
    await expect(page.locator('#edit-prompt')).toHaveValue('保留编辑描述');
    expect(requests()).toBe(1);
    expect(errors).toEqual([]);
});

test.describe('touch gestures on a selected original', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('pinch zoom hands back to a one-finger pan, without another original read', async ({ page }) => {
        const { button, originals, errors, image } = await studio(page);
        await page.locator('#prompt').fill('双指缩放');
        await button('增加生成张数').tap();
        await button('生成图片').tap();
        await button('查看第 1 张图片').tap();
        await button('图片原始比例（100%）').tap();
        const viewport = page.getByRole('region', { name: '可缩放图片画布' });
        const box = (await viewport.boundingBox())!;
        const x = Math.round(box.x + box.width / 2);
        const y = Math.round(box.y + box.height / 2);
        const session = await page.context().newCDPSession(page);
        const point = (id: number, dx: number) => ({ id, x: x + dx, y });
        const zoom = page.getByLabel('图片缩放比例');
        try {
            await session.send('Input.dispatchTouchEvent', {
                type: 'touchStart',
                touchPoints: [point(1, -50), point(2, 50)]
            });
            await session.send('Input.dispatchTouchEvent', {
                type: 'touchMove',
                touchPoints: [point(1, -75), point(2, 75)]
            });
            await expect(zoom).toHaveText('150%');
            const left = await viewport.evaluate((el) => el.scrollLeft);
            await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(3, 40)] });
            await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(3, -40)] });
            await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(left + 40);
        } finally {
            await session.detach();
        }
        await button('适应图片画布').tap();
        await expect(button('适应图片画布')).toHaveAttribute('aria-pressed', 'true');
        expect(originals).toEqual(['/api/image/studio-first.png']);
        const receipt = page.getByRole('link', { name: '下载原图' });
        const bytes = await receipt.evaluate(async (a: HTMLAnchorElement) =>
            Array.from(new Uint8Array(await (await fetch(a.href)).arrayBuffer()))
        );
        expect(Buffer.from(bytes)).toEqual(image);
        expect(errors).toEqual([]);
    });
});
