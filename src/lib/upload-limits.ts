/** The gateway and application limit the entire multipart request, including its framing. */
export const MAX_IMAGE_UPLOAD_BYTES = 32 * 1024 * 1024;
export const MAX_IMAGE_FILE_BYTES = MAX_IMAGE_UPLOAD_BYTES;
/** Browser preflight reserves room for the prompt, filenames and multipart boundaries. */
export const MAX_IMAGE_PAYLOAD_BYTES = MAX_IMAGE_UPLOAD_BYTES - 256 * 1024;
export const ALLOWED_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const MAX_IMAGE_PROMPT_LENGTH = 32_000;
/** Decoded input limits, shared by upload validation and filesystem thumbnails. */
export const MAX_IMAGE_INPUT_PIXELS = 16_777_216;
export const MAX_IMAGE_INPUT_DIMENSION = 8192;
export const IMAGE_THUMBNAIL_SIZE = 320;
