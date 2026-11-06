import { openAIConfigStore } from '@/lib/server/config-store';
import { ImageRequestError, mapImageError } from '@/lib/server/image-errors';
import { assertAppPassword, assertWorkbenchOrigin, readLimitedJson } from '@/lib/server/request-security';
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
        return NextResponse.json(await openAIConfigStore.status(), { headers });
    } catch (error) {
        return errorResponse(error);
    }
}

export async function PUT(request: Request) {
    try {
        assertWorkbenchOrigin(request);
        const body = await readLimitedJson(request);
        assertAppPassword(body.passwordHash);
        if (Object.keys(body).some((key) => !['apiKey', 'passwordHash'].includes(key))) {
            throw new ImageRequestError(400, 'invalid_config', '配置仅支持 OpenAI 官方 API Key。');
        }
        return NextResponse.json(await openAIConfigStore.save(body.apiKey), { headers });
    } catch (error) {
        return errorResponse(error);
    }
}

export async function DELETE(request: Request) {
    try {
        assertWorkbenchOrigin(request);
        const body = await readLimitedJson(request);
        assertAppPassword(body.passwordHash);
        if (Object.keys(body).some((key) => key !== 'passwordHash')) {
            throw new ImageRequestError(400, 'invalid_config', '清除配置请求包含不支持的字段。');
        }
        return NextResponse.json(await openAIConfigStore.clear(), { headers });
    } catch (error) {
        return errorResponse(error);
    }
}
