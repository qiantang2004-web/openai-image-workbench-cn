import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function seedLibrary(page: Page) {
    let image = Buffer.alloc(0);
    await page.route('**/api/**', (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/config')
            return route.fulfill({ json: { configured: true, source: 'local', storageMode: 'fs' } });
        if (pathname === '/api/auth-status') return route.fulfill({ json: { passwordRequired: false } });
        if (pathname.startsWith('/api/image/') || pathname.startsWith('/api/thumbnail/'))
            return route.fulfill({ contentType: 'image/png', body: image });
        return route.fulfill({ status: 503, json: { error: 'unexpected mocked request' } });
    });
    await page.goto('/');
    await expect(page.locator('.studio-draft-status')).toContainText('草稿已保存');
    image = Buffer.from(
        await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = 128;
            canvas.height = 96;
            const context = canvas.getContext('2d')!;
            context.fillStyle = '#7b8a73';
            context.fillRect(0, 0, 128, 96);
            return canvas.toDataURL('image/png').split(',')[1];
        }),
        'base64'
    );
    await page.evaluate(
        () =>
            new Promise<void>((resolve, reject) => {
                const request = indexedDB.open('ImageDB');
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const database = request.result;
                    const transaction = database.transaction('history', 'readwrite');
                    transaction.objectStore('history').put({
                        id: 'dialog-regression',
                        timestamp: Date.now(),
                        images: [{ filename: 'dialog-regression.png', storageMode: 'fs', persisted: true }],
                        storageModeUsed: 'fs',
                        durationMs: 1000,
                        quality: 'high',
                        background: 'auto',
                        moderation: 'auto',
                        prompt: '弹窗交互回归作品',
                        mode: 'generate',
                        costDetails: null,
                        output_format: 'png',
                        model: 'gpt-image-1.5',
                        parameters: { size: '1024x1024', n: 1, stream: false, references: [] }
                    });
                    transaction.oncomplete = () => {
                        database.close();
                        resolve();
                    };
                    transaction.onerror = () => {
                        database.close();
                        reject(transaction.error);
                    };
                };
            })
    );
    await page.reload();
    await expect(page.locator('.studio-draft-status')).toContainText('草稿已保存');
}

async function openHistory(page: Page) {
    if (page.viewportSize()!.width < 768) await page.getByRole('tab', { name: '记录', exact: true }).click();
    else await page.getByRole('button', { name: '创作记录', exact: true }).click();
    await expect(page.locator('.studio-history-item')).toHaveCount(1);
}

async function keyboardOpen(page: Page, opener: Locator, title: string) {
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    return dialog;
}

test('controlled dialogs restore keyboard focus after Escape and cancellation', async ({ page }) => {
    await seedLibrary(page);
    await page.locator('#prompt').fill('取消清空后应保留的草稿');
    await expect(page.locator('.studio-draft-status')).toContainText('草稿已保存');
    const draft = page.getByRole('button', { name: '清空草稿', exact: true });
    const draftDialog = await keyboardOpen(page, draft, '清空当前草稿？');
    await draftDialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(draftDialog).toHaveCount(0);
    await expect(draft).toBeFocused();
    await expect(page.locator('#prompt')).toHaveValue('取消清空后应保留的草稿');

    const settings = page.getByRole('button', { name: 'API 设置', exact: true });
    const settingsDialog = await keyboardOpen(page, settings, 'API 设置');
    await page.keyboard.press('Escape');
    await expect(settingsDialog).toHaveCount(0);
    await expect(settings).toBeFocused();

    await openHistory(page);
    for (const [name, title] of [
        ['查看提示词', '创作详情'],
        ['备份与存储', '作品备份与存储'],
        ['清空记录', '清空创作记录？']
    ]) {
        const opener = page.getByRole('button', { name, exact: true }).first();
        const dialog = await keyboardOpen(page, opener, title);
        for (let index = 0; index < 12; index++) await page.keyboard.press('Tab');
        expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
        if (name === '清空记录') await dialog.getByRole('button', { name: '取消', exact: true }).click();
        else await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(opener).toBeFocused();
    }
});

test('closing a dialog does not steal focus from the next dialog or a business destination', async ({ page }) => {
    await seedLibrary(page);
    await openHistory(page);
    const detail = await keyboardOpen(page, page.getByRole('button', { name: '查看提示词', exact: true }), '创作详情');
    await detail.getByRole('button', { name: '复用参数', exact: true }).click();
    const reuse = page.getByRole('dialog', { name: '复用这次创作参数？', exact: true });
    await expect(reuse).toBeVisible();
    await expect(detail).toHaveCount(0);
    await expect.poll(() => reuse.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(reuse).toHaveCount(0);

    const opener = page.getByRole('button', { name: '备份与存储', exact: true });
    const openerElement = await opener.elementHandle();
    const backup = await keyboardOpen(page, opener, '作品备份与存储');
    // Simulate a caller selecting a new focus destination as the old opener becomes unavailable.
    // Keep the original element: the modal now marks the background aria-hidden.
    await openerElement!.evaluate((element) => {
        element.setAttribute('hidden', '');
    });
    await openerElement!.dispose();
    await backup.evaluate((element) => {
        element.addEventListener(
            'focusScope.autoFocusOnUnmount',
            () => {
                document.querySelector<HTMLInputElement>('[aria-label="搜索创作记录"]')?.focus();
            },
            { once: true }
        );
    });
    await page.keyboard.press('Escape');
    await expect(backup).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: '搜索创作记录', exact: true })).toBeFocused();
});

for (const viewport of [
    { width: 320, height: 568 },
    { width: 390, height: 844 }
]) {
    test(`long backup checksum errors stay within a ${viewport.width}px dialog`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.addInitScript(
            (theme) => localStorage.setItem('theme', theme),
            viewport.width === 320 ? 'light' : 'dark'
        );
        await seedLibrary(page);
        await openHistory(page);
        const dialog = await keyboardOpen(
            page,
            page.getByRole('button', { name: '备份与存储', exact: true }),
            '作品备份与存储'
        );
        const downloadEvent = page.waitForEvent('download');
        await dialog.getByRole('button', { name: '导出作品备份', exact: true }).click();
        const download = await downloadEvent;
        const backup = JSON.parse((await readFile((await download.path())!)).toString());
        const filename = `${'a'.repeat(220)}.png`;
        backup.images[0].filename = filename;
        backup.images[0].sha256 = '0'.repeat(64);
        backup.history[0].images[0].filename = filename;
        await dialog.getByLabel('选择作品备份 JSON').setInputFiles({
            name: 'damaged-image.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(backup))
        });
        const alert = dialog.getByRole('alert');
        await expect(alert).toContainText(`${filename}」校验失败`);
        await alert.scrollIntoViewIfNeeded();
        expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await expect(dialog.getByRole('button', { name: /确认导入/ })).toHaveCount(0);
        await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
        await expect(dialog).toHaveCount(0);
        await expect(page.locator('.studio-history-item')).toHaveCount(1);
    });
}

test('clear failure is announced inside its confirmation and can be retried', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await seedLibrary(page);
    await openHistory(page);
    const dialog = await keyboardOpen(
        page,
        page.getByRole('button', { name: '清空记录', exact: true }),
        '清空创作记录？'
    );
    await page.evaluate(() => {
        const originalDelete = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function (key: IDBValidKey | IDBKeyRange) {
            if (this.name === 'history') {
                IDBObjectStore.prototype.delete = originalDelete;
                throw new DOMException('simulated history deletion failure', 'UnknownError');
            }
            return originalDelete.call(this, key);
        };
    });
    await dialog.getByRole('button', { name: '确认清空', exact: true }).click();
    const error = dialog.getByRole('alert');
    await expect(error).toContainText('清空历史失败');
    expect(await error.evaluate((element) => element.closest('[aria-hidden="true"]') === null)).toBe(true);
    await expect(page.locator('.studio-history-item')).toHaveCount(1);
    await dialog.getByRole('button', { name: '确认清空', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.studio-history-item')).toHaveCount(0);
});
