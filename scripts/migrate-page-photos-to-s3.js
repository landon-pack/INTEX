// Copy older page images to the private S3 bucket while keeping their existing addresses.
const fs = require("node:fs/promises");
const path = require("node:path");
const { getDb, closeDb } = require("../src/db");
const pageMedia = require("../src/page-media");

// Moves legacy page images into the shared S3 location and updates page references.
async function migratePagePhotos() {
    const storage = pageMedia.sharedStorage();
    if (!storage || !process.env.DB_HOST) {
        throw new Error("Set FIELD_PHOTO_BUCKET and the deployed PostgreSQL DB_* settings.");
    }
    const localDirectory = process.argv[2] || path.join(__dirname, "../public/uploads/pages");
    const db = getDb();
    const pending = await db("site_media").where({ stored_in_s3: false })
        .select("site_media_id", "file_key", "mime_type");
    let missing = 0;

    for (const photo of pending) {
        if (!/^\/uploads\/pages\/[a-z0-9][a-z0-9._-]*$/i.test(photo.file_key) ||
            !pageMedia.isAllowedMime(photo.mime_type)) {
            throw new Error("Unexpected page photo record " + photo.site_media_id);
        }
        const where = { site_media_id: photo.site_media_id, stored_in_s3: false };
        const current = await db("site_media").where(where).select("file_data").first();
        if (!current) continue;
        let bytes = current.file_data;
        if (!bytes) {
            try {
                bytes = await fs.readFile(path.join(localDirectory, path.posix.basename(photo.file_key)));
            } catch (err) {
                if (err.code !== "ENOENT") throw err;
                console.error("Missing original for " + photo.file_key);
                missing += 1;
                continue;
            }
        }
        // Keep the original available until S3 confirms it received the copy.
        await storage.put(photo.file_key, bytes, photo.mime_type);
        await db("site_media").where(where).update({ stored_in_s3: true, file_data: null });
        console.log("Copied " + photo.file_key);
    }
    if (missing) process.exitCode = 1;
}

migratePagePhotos().catch(function (err) {
    console.error("Page photo migration failed:", err.message);
    process.exitCode = 1;
}).finally(closeDb);
