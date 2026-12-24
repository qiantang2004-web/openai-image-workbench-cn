import { isSavedImageFilename } from '@/lib/server/image-storage';
import fs from 'fs/promises';
import { lookup } from 'mime-types';
import { NextRequest, NextResponse } from 'next/server';
import { Readable } from 'node:stream';
import path from 'path';

// Generated files live in the workbench's dedicated image directory.
const imageBaseDir = path.resolve(process.cwd(), 'generated-images');

export async function GET(request: NextRequest, { params }: { params: Promise<{ filename: string }> }) {
    const { filename } = await params;

    if (!filename) {
        return NextResponse.json({ error: 'Filename is required' }, { status: 400 });
    }

    if (!isSavedImageFilename(filename)) {
        return NextResponse.json({ error: 'Invalid filename' }, { status: 400 });
    }

    const filepath = path.join(imageBaseDir, filename);

    let file;
    try {
        file = await fs.open(filepath, 'r');
        const stat = await file.stat();
        if (!stat.isFile()) {
            await file.close();
            return NextResponse.json({ error: 'Image not found' }, { status: 404 });
        }
        const contentType = lookup(filename) || 'application/octet-stream';
        // The Node stream counts bytes, while the Web queue counts chunks. Bound both for slow downloads.
        const stream = file.createReadStream({ highWaterMark: 64 * 1024, signal: request.signal, autoClose: true });
        const body = Readable.toWeb(stream, { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>;
        return new NextResponse(body, {
            status: 200,
            headers: {
                'Content-Type': contentType,
                'Content-Length': String(stat.size),
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'private, no-cache'
            }
        });
    } catch (error: unknown) {
        await file?.close();
        if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            (error.code === 'ENOENT' || error.code === 'EISDIR')
        ) {
            return NextResponse.json({ error: 'Image not found' }, { status: 404 });
        }
        console.error(`Error serving image ${filename}:`, error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
