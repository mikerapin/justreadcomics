import multer from 'multer';

// Uploads stay in memory (S3 is the only destination) and are capped at 5 MB.
export const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 }
});
