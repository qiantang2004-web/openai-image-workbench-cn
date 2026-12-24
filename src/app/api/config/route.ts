import { openAIConfigStore } from '@/lib/server/config-store';
import { ImageRequestError, mapImageError } from '@/lib/server/image-errors';
import { getImageStorageMode } from '@/lib/server/image-storage';
import { assertWorkbenchMutation, readLimitedJson } from '@/lib/server/request-security';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

function errorResponse(error: unknown) {
    const mapped = mapImageError(error);
    return NextResponse.json({ error: mapped.error, code: mapped.code }, { status: mapped.status, headers });
}

export async function GET() {
    try {
        return NextResponse.json(
            { ...(await openAIConfigStore.status()), storageMode: getImageStorageMode() },
            { headers }
        );
    } catch (error) {
        return errorResponse(error);
    }
}

export async function PUT(request: Request) {
    try {
        assertWorkbenchMutation(request);
        const body = await readLimitedJson(request);
        if (Object.keys(body).some((key) => key !== 'apiKey')) {
            throw new ImageRequestError(400, 'invalid_config', '配置仅支持 OpenAI 官方 API Key。');
        }
        return NextResponse.json(
            { ...(await openAIConfigStore.save(body.apiKey)), storageMode: getImageStorageMode() },
            { headers }
        );
    } catch (error) {
        return errorResponse(error);
    }
}

export async function DELETE(request: Request) {
    try {
        assertWorkbenchMutation(request);
        const body = await readLimitedJson(request);
        if (Object.keys(body).length !== 0) {
            throw new ImageRequestError(400, 'invalid_config', '清除配置请求包含不支持的字段。');
        }
        return NextResponse.json(
            { ...(await openAIConfigStore.clear()), storageMode: getImageStorageMode() },
            { headers }
        );
    } catch (error) {
        return errorResponse(error);
    }
}
