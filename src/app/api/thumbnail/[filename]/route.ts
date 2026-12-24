import { ImageRequestError } from '@/lib/server/image-errors';
import { getImageThumbnail } from '@/lib/server/image-thumbnails';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, { params }: { params: Promise<{ filename: string }> }) {
    try {
        const { filename } = await params;
        const thumbnail = await getImageThumbnail(filename, request.signal);
        return new NextResponse(thumbnail, {
            headers: {
                'Content-Type': 'image/webp',
                'Content-Length': String(thumbnail.length),
                'Cache-Control': 'private, no-cache',
                'X-Content-Type-Options': 'nosniff'
            }
        });
    } catch (error) {
        const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT';
        const status =
            error instanceof ImageRequestError ? error.status : missing ? 404 : request.signal.aborted ? 499 : 422;
        const message =
            error instanceof ImageRequestError
                ? error.message
                : missing
                  ? '原图不存在。'
                  : '无法生成图片预览，请检查原图。';
        return NextResponse.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
    }
}
