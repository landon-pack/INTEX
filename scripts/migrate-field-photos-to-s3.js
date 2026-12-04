// Moves legacy field photos to the configured S3 bucket and updates their stored references.
// Move existing local field photos into the shared bucket and update their database keys.
let fs = require("fs");
let path = require("path");
let { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
let { getDb, closeDb } = require("../src/db");

// Moves legacy field photos into the shared S3 location and updates their stored references.
async function migratePhotos() {
    let bucket = process.env.FIELD_PHOTO_BUCKET;
    let dbValues = ["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD"];
    if (!bucket || dbValues.some(function (name) { return !process.env[name]; })) {
        throw new Error("Set FIELD_PHOTO_BUCKET and all shared PostgreSQL DB_* values first.");
    }

    let s3 = new S3Client({ region: process.env.AWS_REGION || "us-east-2" });
    let db = getDb();
    let photos = await db("entry_photo").where("photo_file_key", "like", "/uploads/field/%");
    let moved = 0;
    let skipped = 0;

    for (let photo of photos) {
        let fileName = path.basename(photo.photo_file_key);
        if (!/^\d+-\d+\.jpg$/i.test(fileName)) {
            console.log("Skipped photo record " + photo.photo_id + ": unexpected file name.");
            skipped += 1;
            continue;
        }

        let localFile = path.join(__dirname, "..", "public", "uploads", "field", fileName);
        if (!fs.existsSync(localFile)) {
            console.log("Skipped photo record " + photo.photo_id + ": local image file was not found.");
            skipped += 1;
            continue;
        }

        let objectKey = "uploads/field/" + fileName;
        await s3.send(new PutObjectCommand({
            Bucket: bucket,
            Key: objectKey,
            Body: fs.createReadStream(localFile),
            ContentType: "image/jpeg"
        }));
        await db("entry_photo").where({ photo_id: photo.photo_id }).update({
            photo_file_key: "s3://" + bucket + "/" + objectKey
        });
        moved += 1;
        console.log("Moved photo record " + photo.photo_id + " to shared storage.");
    }

    console.log("Finished: " + moved + " moved, " + skipped + " skipped.");
}

migratePhotos()
    .catch(function (err) {
        console.error("Photo migration failed:", err.message);
        process.exitCode = 1;
    })
    .finally(closeDb);
