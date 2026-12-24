import { mapImageError } from '@/lib/server/image-errors';
import { isSavedImageFilename } from '@/lib/server/image-storage';
import { deleteImageWithThumbnail } from '@/lib/server/image-thumbnails';
import { assertWorkbenchMutation, readLimitedJson } from '@/lib/server/request-security';
import { NextRequest, NextResponse } from 'next/server';

type FileDeletionResult = {
    filename: string;
    success: boolean;
    error?: string;
};

export async function POST(request: NextRequest) {
    let requestBody: Record<string, unknown>;
    try {
        assertWorkbenchMutation(request);
        requestBody = await readLimitedJson(request, 16384);
    } catch (error) {
        const mapped = mapImageError(error);
        return NextResponse.json(
            { error: mapped.error, code: mapped.code },
            { status: mapped.status, headers: { 'Cache-Control': 'no-store' } }
        );
    }

    const { filenames } = requestBody;

    if (
        Object.keys(requestBody).some((key) => key !== 'filenames') ||
        !Array.isArray(filenames) ||
        filenames.some((fn) => typeof fn !== 'string')
    ) {
        return NextResponse.json(
            { error: '删除请求必须包含文件名列表。' },
            { status: 400, headers: { 'Cache-Control': 'no-store' } }
        );
    }

    if (filenames.length === 0) {
        return NextResponse.json({ message: 'No filenames provided to delete.', results: [] }, { status: 200 });
    }

    const deletionResults: FileDeletionResult[] = [];

    for (const filename of filenames) {
        if (!isSavedImageFilename(filename)) {
            deletionResults.push({ filename, success: false, error: '图片文件名格式无效。' });
            continue;
        }

        try {
            await deleteImageWithThumbnail(filename);
            deletionResults.push({ filename, success: true });
        } catch (error: unknown) {
            if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
                deletionResults.push({ filename, success: true });
            } else {
                deletionResults.push({ filename, success: false, error: '原图或缩略图删除失败，请检查图库目录权限。' });
            }
        }
    }

    const allSucceeded = deletionResults.every((r) => r.success);

    return NextResponse.json(
        {
            message: allSucceeded ? '图片已删除。' : '部分图片未能删除，请保留对应记录后重试。',
            results: deletionResults
        },
        { status: allSucceeded ? 200 : 207, headers: { 'Cache-Control': 'no-store' } }
    );
}
