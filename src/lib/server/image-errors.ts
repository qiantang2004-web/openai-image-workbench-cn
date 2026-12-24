export type ImageError = { status: number; code: string; error: string };

/** Only explicitly authored messages may cross the server boundary. */
export class ImageRequestError extends Error {
    status: number;
    code: string;

    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = 'ImageRequestError';
        this.status = status;
        this.code = code;
    }
}

export function mapImageError(error: unknown): ImageError {
    if (error instanceof ImageRequestError) {
        return { status: error.status, code: error.code, error: error.message };
    }
    const source = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
    const detail = source.error && typeof source.error === 'object' ? (source.error as Record<string, unknown>) : {};
    const status = source.status;
    const code = String(source.code || detail.code || detail.type || '');
    if (status === 401) {
        return {
            status: 401,
            code: 'invalid_api_key',
            error: 'OpenAI API Key 无效或已失效，请打开 API 设置更新密钥后再试。'
        };
    }
    if (status === 403) {
        return {
            status: 403,
            code: 'permission_denied',
            error: '当前 API 项目没有此模型的权限，或需要完成组织验证。请到 OpenAI 平台检查权限。'
        };
    }
    if (status === 429) {
        if (
            [
                'insufficient_quota',
                'credit_balance_exhausted',
                'billing_hard_limit_reached',
                'billing_not_active',
                'usage_limit_reached'
            ].includes(code)
        ) {
            return {
                status: 429,
                code: 'insufficient_quota',
                error: 'API 额度不足或已达到用量上限。请检查赠送额度、有效期及项目用量限制。'
            };
        }
        return { status: 429, code: 'rate_limit', error: '请求触发了 OpenAI 速率限制，请稍后手动重试。' };
    }
    if (status === 404) {
        return {
            status: 404,
            code: 'model_unavailable',
            error: '所选模型不存在、已停用或当前项目不可访问，请检查模型权限和 API 地址。'
        };
    }
    if (source.name === 'AbortError' || source.name === 'APIUserAbortError') {
        return { status: 499, code: 'cancelled', error: '请求已取消；上游可能已经开始处理并计费。' };
    }
    if (status === 408 || status === 504 || source.name === 'APIConnectionTimeoutError') {
        return {
            status: 504,
            code: 'timeout',
            error: '请求超时，未自动重试。上游可能已处理请求，请先检查生成记录和用量。'
        };
    }
    if (status === 400 || status === 422) {
        return {
            status: 400,
            code: 'invalid_request',
            error: '生图请求被拒绝，请检查提示词、图片、尺寸与所选模型的参数要求。'
        };
    }
    if (typeof status === 'number' && status >= 500) {
        return { status: 502, code: 'upstream_error', error: 'OpenAI 服务暂时不可用，未自动重试，请稍后手动重试。' };
    }
    return {
        status: 500,
        code: 'generation_failed',
        error: '图片处理失败，未自动重试。请检查网络连接和工作台图片目录权限。'
    };
}
