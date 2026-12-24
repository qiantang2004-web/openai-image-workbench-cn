import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

const localChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const executablePath =
    process.env.PLAYWRIGHT_CHROME_EXECUTABLE ??
    (process.platform === 'win32' && existsSync(localChrome) ? localChrome : undefined);

export default defineConfig({
    testDir: './tests/e2e',
    outputDir: './test-results',
    fullyParallel: false,
    workers: 1,
    timeout: 45000,
    reporter: 'list',
    use: {
        baseURL: 'http://127.0.0.1:3017',
        viewport: { width: 1440, height: 1000 },
        serviceWorkers: 'block',
        launchOptions: { executablePath },
        screenshot: 'only-on-failure',
        trace: 'retain-on-failure'
    },
    webServer: {
        command: 'node node_modules/next/dist/bin/next dev --turbopack --hostname 127.0.0.1 --port 3017',
        url: 'http://127.0.0.1:3017',
        reuseExistingServer: false,
        timeout: 120000,
        env: { NEXT_TELEMETRY_DISABLED: '1', OPENAI_API_KEY: '', APP_PASSWORD: '' }
    }
});
