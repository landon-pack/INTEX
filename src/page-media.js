// Defines the file types, storage names, and URL rules used by the Pages editor.
const crypto = require("crypto");
const { S3Client, PutObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");

const MIME_EXT = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif"
};

const MAX_BLOCKS = 40;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

function isAllowedMime(mime) {
    return Object.prototype.hasOwnProperty.call(MIME_EXT, mime);
}

function storedName(mime) {
    let ext = MIME_EXT[mime];
    if (!ext) return null;
    return crypto.randomBytes(8).toString("hex") + "-" + Date.now() + ext;
}

// Restrict page photo references to the app?s public image and page upload directories.
function isAllowedPhotoKey(key) {
    if (!key) return true;
    return /^\/uploads\/pages\/[A-Za-z0-9._-]+$/.test(key) || /^\/images\/[A-Za-z0-9._-]+$/.test(key);
}

function isAllowedExtraLink(value) {
    if (!value) return true;
    if (value.length > 300) return false;
    if (value.indexOf("\\") !== -1 || /[\u0000-\u001f]/.test(value)) return false;
    if (value.charAt(0) === "/" && value.indexOf("//") !== 0) return true;
    return /^https?:\/\//i.test(value);
}

function isPhotoUrl(key) {
    if (!key) return false;
    return key.indexOf("/uploads/pages/") === 0 || key.indexOf("/images/") === 0;
}

function sharedStorage() {
    const bucket = process.env.FIELD_PHOTO_BUCKET;
    if (!bucket) return null;
    const s3 = new S3Client({ region: process.env.AWS_REGION || "us-east-2" });
    // The instance role already has access to this prefix. Page objects have
    // their own subdirectory and are served only through the page-media route.
    const objectKey = (fileKey) => "uploads/field/page-media/" + fileKey.slice("/uploads/pages/".length);
    return {
        put(fileKey, body, mime) {
            return s3.send(new PutObjectCommand({
                Bucket: bucket, Key: objectKey(fileKey), Body: body, ContentType: mime
            }));
        },
        get(fileKey) {
            return s3.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey(fileKey) }));
        }
    };
}

module.exports = {
    MIME_EXT,
    MAX_BLOCKS,
    MAX_FILE_BYTES,
    isAllowedMime,
    storedName,
    isAllowedPhotoKey,
    isAllowedExtraLink,
    isPhotoUrl,
    sharedStorage
};
