import { expect, test, type Page } from '@playwright/test';

async function mockConfiguration(page: Page, initiallyConfigured = true) {
    let configured = initiallyConfigured;
    let imageRequests = 0;
    await page.route('**/api/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/config') {
            if (route.request().method() === 'PUT') configured = true;
            return route.fulfill({ json: { configured, source: configured ? 'local' : 'none', storageMode: 'fs' } });
        }
        if (path === '/api/auth-status') return route.fulfill({ json: { passwordRequired: false } });
        if (path === '/api/images') imageRequests++;
        return route.fulfill({ status: 503, json: { error: '未配置此模拟响应' } });
    });
    return () => imageRequests;
}

test('missing API configuration opens settings before submission and preserves the prompt', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const imageRequests = await mockConfiguration(page, false);
    await page.goto('/');
    await expect(page.locator('.studio-draft-status')).toContainText('草稿已保存');
    await page.locator('#prompt').fill('保留这段描述，配置后手动生成');
    await page.getByRole('button', { name: '配置 API 后开始', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'API 设置', exact: true });
    await expect(settings).toBeVisible();
    expect(imageRequests()).toBe(0);
    await settings.getByLabel('OpenAI API Key', { exact: true }).fill('sk-isolated-test-key');
    await settings.getByRole('button', { name: '保存并生效', exact: true }).click();
    await expect(settings.getByText('已保存，权限与额度待实际调用确认。')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '生成图片', exact: true })).toBeFocused();
    await expect(page.locator('#prompt')).toHaveValue('保留这段描述，配置后手动生成');
    await expect(page.locator('.studio-workspace')).toHaveAttribute('data-view', 'compose');
    expect(imageRequests()).toBe(0);
});

test('mobile view tabs support arrows, Home and End with one tab stop and labelled panels', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockConfiguration(page);
    await page.goto('/');
    const views = page.getByRole('tablist', { name: '工作台视图' });
    await views.getByRole('tab', { name: '创作', exact: true }).focus();
    for (const [key, label] of [
        ['ArrowRight', '画布'],
        ['End', '记录'],
        ['Home', '创作'],
        ['ArrowLeft', '记录']
    ] as const) {
        await page.keyboard.press(key);
        const tab = views.getByRole('tab', { name: label, exact: true });
        await expect(tab).toBeFocused();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('tabpanel', { name: label, exact: true })).toBeVisible();
        await expect(views.locator('button[tabindex="0"]')).toHaveCount(1);
        const panelId = await tab.getAttribute('aria-controls');
        await expect(page.locator(`#${panelId}`)).toBeVisible();
    }
});

test('stopping a generation keeps its task label across mode changes and retains the draft', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockConfiguration(page);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
        release = resolve;
    });
    let requests = 0;
    await page.route('**/api/images', async (route) => {
        requests++;
        await pending;
        // The browser may have already aborted this isolated request.
        await route.fulfill({ status: 503, json: { error: '结束模拟等待' } }).catch(() => undefined);
    });
    try {
        await page.goto('/');
        await expect(page.locator('.studio-draft-status')).toContainText('草稿已保存');
        await page.locator('#prompt').fill('停止后仍保留的创作描述');
        await page.getByRole('button', { name: '生成图片', exact: true }).click();
        await expect(page.locator('.studio-progress')).toContainText('正在生成');
        await expect(page.getByRole('button', { name: '停止任务', exact: true })).toBeVisible();
        await page.getByRole('tab', { name: '创作', exact: true }).click();
        await page.getByRole('tab', { name: '参考图编辑', exact: true }).filter({ visible: true }).click();
        const footer = page.locator('[data-slot="card-footer"]:visible');
        await expect(footer.getByRole('button', { name: '正在生成…', exact: true })).toBeDisabled();
        await expect(footer.getByRole('button', { name: '正在编辑…', exact: true })).toHaveCount(0);
        await footer.getByRole('button', { name: '停止', exact: true }).click();
        await expect(footer.getByRole('button', { name: '生成编辑结果', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0);
        await expect(page.locator('.studio-notices')).toContainText('已停止');
        await page.getByRole('tab', { name: '文生图', exact: true }).filter({ visible: true }).click();
        await expect(page.locator('#prompt')).toHaveValue('停止后仍保留的创作描述');
        await expect(page.getByRole('button', { name: '生成图片', exact: true })).toBeEnabled();
        expect(requests).toBe(1);
        await page.getByRole('button', { name: '生成图片', exact: true }).click();
        await expect(page.locator('.studio-notices').filter({ hasText: '已停止本次请求' })).toHaveCount(0);
        await expect.poll(() => requests).toBe(2);
        await page.getByRole('button', { name: '停止任务', exact: true }).click();
        await expect(page.locator('.studio-progress')).toHaveCount(0);
    } finally {
        release();
    }
});
