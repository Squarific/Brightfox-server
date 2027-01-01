const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IMAGE_DIR = path.join(__dirname, 'plugin-images');
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_DATA_URL_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 128;
const MAX_IMAGE_DIMENSION = 4096;

function hasValidPngEnding(buffer) {
    let offset = 8;
    let sawIhdr = false;
    let sawIend = false;
    while (offset + 12 <= buffer.length) {
        const length = buffer.readUInt32BE(offset);
        if (length > buffer.length - offset - 12) return false;
        const type = buffer.toString('ascii', offset + 4, offset + 8);
        if (!sawIhdr) {
            if (type !== 'IHDR' || length !== 13) return false;
            sawIhdr = true;
        }
        offset += 12 + length;
        if (type === 'IEND') {
            if (length !== 0) return false;
            sawIend = true;
            break;
        }
    }
    return sawIhdr && sawIend && offset === buffer.length;
}

function hasValidImageEnding(buffer, extension) {
    if (extension === 'png') return hasValidPngEnding(buffer);
    if (extension === 'jpg') {
        return buffer.length >= 4 && buffer[0] === 0xFF && buffer[1] === 0xD8 &&
            buffer[buffer.length - 2] === 0xFF && buffer[buffer.length - 1] === 0xD9;
    }
    if (extension === 'gif') return buffer.length >= 13 && buffer[buffer.length - 1] === 0x3B;
    return false;
}

function parsePng(buffer) {
    if (buffer.length < 33) return null;
    if (buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4E || buffer[3] !== 0x47 ||
        buffer[4] !== 0x0D || buffer[5] !== 0x0A || buffer[6] !== 0x1A || buffer[7] !== 0x0A) return null;
    if (!hasValidPngEnding(buffer)) return null;
    return {
        extension: 'png',
        mediaType: 'image/png',
        width: buffer.readUInt32BE(16),
        height: buffer.readUInt32BE(20)
    };
}

function parseGif(buffer) {
    if (buffer.length < 13) return null;
    const signature = buffer.toString('ascii', 0, 6);
    if (signature !== 'GIF87a' && signature !== 'GIF89a') return null;
    if (!hasValidImageEnding(buffer, 'gif')) return null;
    return {
        extension: 'gif',
        mediaType: 'image/gif',
        width: buffer.readUInt16LE(6),
        height: buffer.readUInt16LE(8)
    };
}

function parseJpeg(buffer) {
    if (buffer.length < 4 || buffer[0] !== 0xFF || buffer[1] !== 0xD8) return null;
    if (!hasValidImageEnding(buffer, 'jpg')) return null;
    let offset = 2;
    while (offset + 4 <= buffer.length) {
        while (offset < buffer.length && buffer[offset] === 0xFF) offset++;
        if (offset >= buffer.length) return null;
        const marker = buffer[offset++];
        if (marker === 0xD8 || marker === 0xD9) continue;
        if (offset + 2 > buffer.length) return null;
        const segmentLength = buffer.readUInt16BE(offset);
        if (segmentLength < 2 || offset + segmentLength > buffer.length) return null;
        const isSof = (marker >= 0xC0 && marker <= 0xC3) ||
            (marker >= 0xC5 && marker <= 0xC7) ||
            (marker >= 0xC9 && marker <= 0xCB) ||
            (marker >= 0xCD && marker <= 0xCF);
        if (isSof) {
            if (segmentLength < 7) return null;
            return {
                extension: 'jpg',
                mediaType: 'image/jpeg',
                height: buffer.readUInt16BE(offset + 3),
                width: buffer.readUInt16BE(offset + 5)
            };
        }
        offset += segmentLength;
    }
    return null;
}

function sniffImage(buffer) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
    return parsePng(buffer) || parseJpeg(buffer) || parseGif(buffer);
}

function normalizeImageValue(value) {
    if (value === null || value === '') return { remove: true };
    if (typeof value !== 'string') return { error: 'Invalid image data.' };
    if (value.length > MAX_IMAGE_DATA_URL_LENGTH) return { error: 'Image is too large (max 4 MB).' };

    const match = /^data:image\/(png|jpeg|jpg|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(value);
    if (!match) return { error: 'Only PNG, JPEG or GIF images are supported.' };

    let buffer;
    try {
        buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    } catch (err) {
        return { error: 'Invalid image data.' };
    }
    if (!buffer.length) return { error: 'Image is empty.' };
    if (buffer.length > MAX_IMAGE_BYTES) return { error: 'Image is too large (max 4 MB).' };

    const declared = match[1].toLowerCase() === 'jpg' ? 'jpeg' : match[1].toLowerCase();
    const info = sniffImage(buffer);
    if (!info) return { error: 'Invalid image data.' };
    if (info.mediaType !== 'image/' + declared) {
        return { error: 'Image file does not match its declared type.' };
    }
    if (!info.width || !info.height) return { error: 'Invalid image dimensions.' };
    if (info.width > MAX_IMAGE_DIMENSION || info.height > MAX_IMAGE_DIMENSION) {
        return { error: 'Image dimensions must be at most ' + MAX_IMAGE_DIMENSION + 'x' + MAX_IMAGE_DIMENSION + ' pixels.' };
    }

    return {
        remove: false,
        buffer: buffer,
        extension: info.extension,
        mediaType: info.mediaType
    };
}

function publicImageUrl(filename) {
    if (!filename) return null;
    return '/plugin-images/' + path.basename(String(filename));
}

function saveImage(pluginUuid, parsedImage, callback) {
    const filename = String(pluginUuid) + '-' + Date.now().toString(36) + '-' +
        crypto.randomBytes(4).toString('hex') + '.' + parsedImage.extension;
    fs.mkdir(IMAGE_DIR, { recursive: true }, function (mkdirErr) {
        if (mkdirErr) {
            callback(mkdirErr);
            return;
        }
        fs.writeFile(path.join(IMAGE_DIR, filename), parsedImage.buffer, function (writeErr) {
            if (writeErr) callback(writeErr);
            else callback(null, filename);
        });
    });
}

function deleteImage(filename) {
    if (!filename) return;
    fs.unlink(path.join(IMAGE_DIR, path.basename(String(filename))), function () {});
}

module.exports = {
    IMAGE_DIR: IMAGE_DIR,
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    MAX_IMAGE_DIMENSION: MAX_IMAGE_DIMENSION,
    sniffImage: sniffImage,
    normalizeImageValue: normalizeImageValue,
    publicImageUrl: publicImageUrl,
    saveImage: saveImage,
    deleteImage: deleteImage
};
