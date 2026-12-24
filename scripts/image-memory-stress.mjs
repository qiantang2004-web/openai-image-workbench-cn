// Isolated, synthetic fixtures only. Run inside a disposable memory-limited container, never against user images.
import { inspectImage, withImageProcessing } from '../src/lib/server/image-processing.ts';
import { parseImageRequest } from '../src/lib/server/image-request.ts';
import { getImageThumbnail } from '../src/lib/server/image-thumbnails.ts';
import { readLimitedImageForm } from '../src/lib/server/request-security.ts';
import { MAX_IMAGE_INPUT_PIXELS, MAX_IMAGE_INPUT_DIMENSION } from '../src/lib/upload-limits.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const [mode, directory, size = '16'] = process.argv.slice(2);
if (!directory || !['--prepare', '--probe', '--verify'].includes(mode))
    throw new Error('Usage: --prepare|--probe|--verify <isolated fixture directory> [8|12|16|24|32]');
const dimensions = { 8: [4096, 2048], 12: [4096, 3072], 16: [4096, 4096], 24: [6000, 4000], 32: [8000, 4000] };
const [width, height] = dimensions[size] ?? [];
if (!width) throw new Error('Unknown synthetic fixture size');
async function memory() {
    const read = async (name) =>
        fs
            .readFile(`/sys/fs/cgroup/${name}`, 'utf8')
            .then((s) => s.trim())
            .catch(() => 'unavailable');
    return {
        rssMiB: +(process.memoryUsage().rss / 1024 / 1024).toFixed(1),
        cgroupPeak: await read('memory.peak'),
        cgroupEvents: await read('memory.events'),
        memoryStat: (await read('memory.stat')).split('\n').filter((line) => /^(anon|file|kernel) /.test(line))
    };
}
if (mode === '--prepare') {
    await fs.mkdir(directory, { recursive: true });
    const pixels = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 3;
            pixels[i] = (x * 17 + y * 13) & 255;
            pixels[i + 1] = (x * 7 + y * 11) & 255;
            pixels[i + 2] = (x + y) & 255;
        }
    const input = () => sharp(pixels, { raw: { width, height, channels: 3 } });
    await input()
        .png()
        .toFile(path.join(directory, `${size}.png`));
    await input()
        .toColourspace('rgb16')
        .png()
        .toFile(path.join(directory, `${size}-16bit.png`));
    await input()
        .webp({ lossless: true, effort: 0 })
        .toFile(path.join(directory, `${size}.webp`));
    // A progressive, high-entropy JPEG exercises the decoder's full-frame allocation.
    let seed = 7;
    for (let i = 0; i < pixels.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        pixels[i] = seed >>> 24;
    }
    await input()
        .jpeg({ quality: 85, progressive: true })
        .toFile(path.join(directory, `${size}.jpg`));
    await input()
        .toColourspace('cmyk')
        .jpeg({ quality: 50, progressive: true, chromaSubsampling: '4:4:4' })
        .toFile(path.join(directory, `${size}-cmyk.jpg`));
    console.log(
        JSON.stringify({
            prepared: size,
            files: await Promise.all(
                (await fs.readdir(directory))
                    .filter((f) => f.startsWith(size))
                    .map(async (filename) => ({
                        filename,
                        bytes: (await fs.stat(path.join(directory, filename))).size
                    }))
            )
        })
    );
} else {
    if (process.env.OPENIMAGE_MEMORY_STRESS !== '1')
        throw new Error('Run only in an isolated disposable container with OPENIMAGE_MEMORY_STRESS=1');
    await fs.access('/.dockerenv');
    const memoryMiB = Number(process.env.OPENIMAGE_STRESS_MEMORY_MIB ?? 896);
    if (
        ![640, 896, 1024].includes(memoryMiB) ||
        (await fs.readFile('/sys/fs/cgroup/memory.max', 'utf8')).trim() !== String(memoryMiB * 1024 * 1024)
    )
        throw new Error(
            'The isolated stress container memory limit must match OPENIMAGE_STRESS_MEMORY_MIB (640, 896 or 1024)'
        );
    for (let attempt = 0; attempt < 50; attempt++) {
        try {
            await (await fetch('http://127.0.0.1:3100')).arrayBuffer();
            break;
        } catch {
            if (attempt === 49) throw new Error('The production baseline did not start');
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    }
    console.log(
        JSON.stringify({
            phase: 'start',
            mode,
            size,
            limits: { MAX_IMAGE_INPUT_PIXELS, MAX_IMAGE_INPUT_DIMENSION },
            memory: await memory()
        })
    );
    for (const filename of [`${size}.png`, `${size}-16bit.png`, `${size}.jpg`, `${size}-cmyk.jpg`, `${size}.webp`]) {
        const bytes = await fs.readFile(path.join(directory, filename));
        const mime = filename.endsWith('jpg') ? 'image/jpeg' : filename.endsWith('webp') ? 'image/webp' : 'image/png';
        if (mode === '--probe') {
            await withImageProcessing(async () => {
                await sharp(bytes, { limitInputPixels: width * height })
                    .png()
                    .toBuffer();
            });
        } else {
            await inspectImage(bytes, mime);
            const form = new FormData();
            form.set('mode', 'edit');
            form.set('prompt', 'memory regression');
            // Include the real multipart read/copy path close to its 32 MiB limit.
            const padded = Buffer.alloc(Math.max(bytes.length, 31 * 1024 * 1024));
            bytes.copy(padded);
            form.set('image_0', new File([padded], filename, { type: mime }));
            const incoming = new Request('http://127.0.0.1/api/images', { method: 'POST', body: form });
            await parseImageRequest(await readLimitedImageForm(incoming));
        }
        console.log(JSON.stringify({ phase: filename, memory: await memory() }));
    }
    if (mode === '--verify') {
        const bytes = await fs.readFile(path.join(directory, `${size}.webp`));
        const form = new FormData();
        form.set('mode', 'edit');
        form.set('prompt', 'sixteen references');
        for (let i = 0; i < 16; i++) form.set(`image_${i}`, new File([bytes], `${i}.webp`, { type: 'image/webp' }));
        await parseImageRequest(
            await readLimitedImageForm(new Request('http://127.0.0.1/api/images', { method: 'POST', body: form }))
        );
        console.log(JSON.stringify({ phase: 'sixteen references', memory: await memory() }));
        const imageDirectory = path.resolve('generated-images');
        await fs.mkdir(imageDirectory, { recursive: true });
        for (let i = 0; i < 24; i++)
            await fs.copyFile(path.join(directory, `${size}.jpg`), path.join(imageDirectory, `stress-${i}.jpg`));
        await Promise.all(Array.from({ length: 24 }, (_, i) => getImageThumbnail(`stress-${i}.jpg`)));
        console.log(JSON.stringify({ phase: '24 concurrent thumbnail requests', memory: await memory() }));
    }
}
