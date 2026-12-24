import type { ApiConfigStatus } from '../api-config.ts';
import { ImageRequestError } from './image-errors.ts';
import { imageTaskGate, type ImageTaskGate } from './image-task.ts';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_CONFIG_BYTES = 8192;
const MAX_KEY_LENGTH = 4096;

type ResolvedConfig = ApiConfigStatus & { apiKey?: string };
type ConfigStoreOptions = {
    filePath: string;
    envApiKey: () => string | undefined;
    gate?: ImageTaskGate;
    // Allows failure injection without writing to the real configuration.
    rename?: typeof fs.rename;
};

export function validateApiKey(value: unknown): string {
    if (typeof value !== 'string') {
        throw new ImageRequestError(400, 'invalid_config', '请填写 API Key。');
    }
    const apiKey = value.trim();
    if (!apiKey || apiKey.length > MAX_KEY_LENGTH || !/^[\x21-\x7e]+$/.test(apiKey)) {
        throw new ImageRequestError(400, 'invalid_config', 'API Key 格式不正确，请粘贴完整密钥，不要包含空格或换行。');
    }
    return apiKey;
}

function isMissingFile(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/** Server-only storage. Missing local files fall back to the environment; invalid files never do. */
export class OpenAIConfigStore {
    private readonly filePath: string;
    private readonly envApiKey: ConfigStoreOptions['envApiKey'];
    private readonly gate: ImageTaskGate;
    private readonly rename: typeof fs.rename;

    constructor(options: ConfigStoreOptions) {
        this.filePath = options.filePath;
        this.envApiKey = options.envApiKey;
        this.gate = options.gate ?? imageTaskGate;
        this.rename = options.rename ?? fs.rename;
    }

    async resolve(): Promise<ResolvedConfig> {
        let content: string;
        try {
            const metadata = await fs.stat(this.filePath);
            if (!metadata.isFile() || metadata.size > MAX_CONFIG_BYTES) throw new Error('Invalid configuration file');
            content = await fs.readFile(this.filePath, 'utf8');
        } catch (error) {
            if (isMissingFile(error)) {
                const apiKey = this.envApiKey()?.trim();
                return apiKey ? { configured: true, source: 'env', apiKey } : { configured: false, source: 'none' };
            }
            throw this.readError();
        }

        try {
            if (Buffer.byteLength(content, 'utf8') > MAX_CONFIG_BYTES) throw new Error('Invalid configuration file');
            const parsed: unknown = JSON.parse(content);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                throw new Error('Invalid configuration file');
            const config = parsed as Record<string, unknown>;
            if (config.version !== 1 || Object.keys(config).some((key) => !['version', 'apiKey'].includes(key))) {
                throw new Error('Invalid configuration file');
            }
            return { configured: true, source: 'local', apiKey: validateApiKey(config.apiKey) };
        } catch {
            throw this.readError();
        }
    }

    async status(): Promise<ApiConfigStatus> {
        const { configured, source } = await this.resolve();
        return { configured, source };
    }

    async save(value: unknown): Promise<ApiConfigStatus> {
        const apiKey = validateApiKey(value);
        return this.mutate(async () => {
            const directory = path.dirname(this.filePath);
            const temporaryPath = path.join(directory, `.openai-config-${randomUUID()}.tmp`);
            try {
                await fs.mkdir(directory, { recursive: true, mode: 0o700 });
                await fs.writeFile(temporaryPath, `${JSON.stringify({ version: 1, apiKey })}\n`, {
                    flag: 'wx',
                    mode: 0o600
                });
                await this.rename(temporaryPath, this.filePath);
                return { configured: true, source: 'local' };
            } catch {
                throw new ImageRequestError(
                    500,
                    'config_write_failed',
                    'API 配置保存失败，请检查工作台配置目录是否可写。'
                );
            } finally {
                // The unique temporary path is the only file cleaned up on failure.
                await fs.unlink(temporaryPath).catch(() => undefined);
            }
        });
    }

    async clear(): Promise<ApiConfigStatus> {
        return this.mutate(async () => {
            try {
                await fs.unlink(this.filePath);
            } catch (error) {
                if (!isMissingFile(error)) {
                    throw new ImageRequestError(
                        500,
                        'config_write_failed',
                        'API 配置清除失败，请检查工作台配置目录权限。'
                    );
                }
            }
            return this.status();
        });
    }

    private async mutate(action: () => Promise<ApiConfigStatus>): Promise<ApiConfigStatus> {
        const release = this.gate.acquire();
        if (!release) {
            throw new ImageRequestError(409, 'busy', '已有生图、编辑或配置保存任务正在处理，请等待完成后再试。');
        }
        try {
            return await action();
        } finally {
            release();
        }
    }

    private readError(): ImageRequestError {
        return new ImageRequestError(
            500,
            'config_read_failed',
            '页面 API 配置无法读取或已损坏，请重新保存 Key，或清除页面配置后使用环境配置。'
        );
    }
}

export const openAIConfigStore = new OpenAIConfigStore({
    filePath: path.resolve(process.cwd(), '.local', 'openai-config.json'),
    envApiKey: () => process.env.OPENAI_API_KEY
});
