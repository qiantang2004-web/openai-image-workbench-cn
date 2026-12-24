import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('download a mixed-storage backup, clear the library, validate its preview and restore exact originals', async ({
    page
}) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
    });
    let original = Buffer.alloc(0);
    let generations = 0;
    await page.route('**/api/**', (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/config')
            return route.fulfill({ json: { configured: true, source: 'env', storageMode: 'indexeddb' } });
        if (pathname === '/api/auth-status') return route.fulfill({ json: { passwordRequired: false } });
        if (pathname.startsWith('/api/image/') || pathname.startsWith('/api/thumbnail/'))
            return route.fulfill({ contentType: 'image/png', body: original });
        if (pathname === '/api/images') {
            generations++;
            return route.fulfill({
                json: {
                    images:
                        generations === 1
                            ? [
                                  {
                                      filename: 'backup-browser.png',
                                      output_format: 'png',
                                      storageMode: 'indexeddb',
                                      b64_json: original.toString('base64')
                                  }
                              ]
                            : [
                                  {
                                      filename: 'backup-disk.png',
                                      output_format: 'png',
                                      storageMode: 'fs',
                                      path: '/api/image/backup-disk.png'
                                  }
                              ],
                    usage: { input_tokens_details: { text_tokens: 2, image_tokens: 3 }, output_tokens: 5 }
                }
            });
        }
        return route.fulfill({ status: 503, json: { error: 'unexpected mocked request' } });
    });
    await page.goto('/');
    await expect(page).toHaveTitle('生图工作台 · OpenAI');
    await expect(page.locator('.studio-draft-status')).toContainText('草稿已保存');
    original = Buffer.from(
        await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = 128;
            canvas.height = 96;
            const context = canvas.getContext('2d')!;
            context.fillStyle = '#447c89';
            context.fillRect(0, 0, 128, 96);
            return canvas.toDataURL('image/png').split(',')[1];
        }),
        'base64'
    );
    for (const prompt of ['浏览器原图备份作品', '磁盘原图备份作品']) {
        await page.locator('#prompt').fill(prompt);
        await page.getByRole('button', { name: '生成图片', exact: true }).click();
        await expect(page.getByRole('button', { name: '生成图片', exact: true })).toBeEnabled();
        await expect(page.getByRole('button', { name: `回看 ${prompt}`, exact: true })).toBeVisible();
    }
    await page.locator('#prompt').fill('draft-only-must-not-enter-backup');
    await expect(page.locator('.studio-draft-status')).toContainText('草稿已保存');
    await page.getByRole('button', { name: '创作记录', exact: true }).click();
    await page.getByRole('button', { name: '收藏这条记录', exact: true }).first().click();
    await expect(page.getByRole('button', { name: '取消收藏', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: '备份与存储', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '作品备份与存储' });
    await expect(dialog).toBeVisible();
    await page.setViewportSize({ width: 320, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const downloadEvent = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '导出作品备份', exact: true }).click();
    const download = await downloadEvent;
    const backupBytes = await readFile((await download.path())!);
    const backup = JSON.parse(backupBytes.toString());
    expect(backup.history).toHaveLength(2);
    expect(backup.images).toHaveLength(2);
    expect(backupBytes.toString()).not.toContain('draft-only-must-not-enter-backup');
    expect(backup.history.filter((entry: { favorite: number }) => entry.favorite === 1)).toHaveLength(1);
    for (const image of backup.images) expect(Buffer.from(image.base64, 'base64')).toEqual(original);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '清空记录', exact: true }).click();
    await page.getByRole('button', { name: '确认清空', exact: true }).click();
    await expect(page.getByRole('button', { name: '删除这条历史记录', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '备份与存储', exact: true }).click();
    const fileInput = dialog.getByLabel('选择作品备份 JSON');
    const broken = structuredClone(backup);
    broken.images[0].sha256 = '0'.repeat(64);
    await fileInput.setInputFiles({
        name: 'broken.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(broken))
    });
    await expect(dialog.getByRole('alert')).toContainText('校验失败');
    await expect(dialog.getByRole('button', { name: /确认导入/ })).toHaveCount(0);
    await fileInput.setInputFiles({
        name: download.suggestedFilename(),
        mimeType: 'application/json',
        buffer: backupBytes
    });
    await expect(dialog.getByText('校验完成。确认下方摘要后再导入，此时尚未写入图库。')).toBeVisible();
    await expect(dialog.getByText(/2 条作品 · 2 张原图/)).toBeVisible();
    const countBeforeConfirm = await page.evaluate(
        () =>
            new Promise<number>((resolve, reject) => {
                const request = indexedDB.open('ImageDB');
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const database = request.result;
                    const count = database.transaction('history').objectStore('history').count();
                    count.onsuccess = () => {
                        database.close();
                        resolve(count.result);
                    };
                    count.onerror = () => reject(count.error);
                };
            })
    );
    expect(countBeforeConfirm).toBe(0);
    // Slow storage telemetry must not block Escape after a committed import.
    await page.evaluate(() => {
        navigator.storage.estimate = () => new Promise<StorageEstimate>(() => {});
    });
    await dialog.getByRole('button', { name: '确认导入 2 条作品', exact: true }).click();
    await expect(dialog.getByText(/已导入或恢复 2 条作品/)).toBeVisible();
    await expect(dialog.getByText(/共 2 条作品记录/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: '删除这条历史记录', exact: true })).toHaveCount(2);
    const restored = await page.evaluate(
        () =>
            new Promise<{ history: unknown[]; images: { filename: string; bytes: number[] }[] }>((resolve, reject) => {
                const request = indexedDB.open('ImageDB');
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const database = request.result;
                    const transaction = database.transaction(['history', 'images']);
                    const history = transaction.objectStore('history').getAll();
                    const images = transaction.objectStore('images').getAll();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.oncomplete = async () => {
                        database.close();
                        resolve({
                            history: history.result,
                            images: await Promise.all(
                                images.result.map(async (image) => ({
                                    filename: image.filename,
                                    bytes: Array.from(new Uint8Array(await image.blob.arrayBuffer()))
                                }))
                            )
                        });
                    };
                };
            })
    );
    expect(restored.history).toEqual(expect.arrayContaining(backup.history));
    expect(restored.images).toHaveLength(2);
    for (const image of restored.images) expect(Buffer.from(image.bytes)).toEqual(original);
    await page
        .locator('.studio-history-item')
        .filter({ hasText: '浏览器原图备份作品' })
        .getByRole('button', { name: /^查看 .*生成的图片$/ })
        .click();
    const link = page.locator('a[download="backup-browser.png"]');
    await expect(link).toHaveAttribute('href', /^blob:/);
    expect(
        Buffer.from(
            await link.evaluate(async (anchor: HTMLAnchorElement) =>
                Array.from(new Uint8Array(await (await fetch(anchor.href)).arrayBuffer()))
            )
        )
    ).toEqual(original);
    expect(generations).toBe(2);
    expect(errors).toEqual([]);
});
