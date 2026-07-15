import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl as signS3 } from '@aws-sdk/s3-request-presigner';
import { getSignedUrl as signCloudFront } from '@aws-sdk/cloudfront-signer';
import { env } from '../config.js';

const s3 = new S3Client({ region: env.AWS_REGION });
const allowedMime = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export function assertImage(mimeType: string, sizeBytes: number) {
  if (!allowedMime.has(mimeType)) throw new Error('Tipo de imagen no permitido');
  if (sizeBytes < 1 || sizeBytes > MAX_IMAGE_BYTES) throw new Error('La imagen supera 8 MB');
}

export async function createUploadUrl(objectKey: string, mimeType: string) {
  return signS3(s3, new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: objectKey,
    ContentType: mimeType,
    ServerSideEncryption: 'AES256',
  }), { expiresIn: 300 });
}

export async function verifyUploadedImage(objectKey: string, expectedMime: string, expectedSize: number) {
  const object = await s3.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: objectKey }));
  if (object.ContentType !== expectedMime || object.ContentLength !== expectedSize) throw new Error('Los metadatos del archivo cargado no coinciden');
  assertImage(object.ContentType, object.ContentLength);
}

export function createViewUrl(objectKey: string) {
  if (!env.CLOUDFRONT_DOMAIN || !env.CLOUDFRONT_KEY_PAIR_ID || !env.CLOUDFRONT_PRIVATE_KEY) return null;
  return signCloudFront({
    url: `https://${env.CLOUDFRONT_DOMAIN}/${encodeURI(objectKey)}`,
    keyPairId: env.CLOUDFRONT_KEY_PAIR_ID,
    privateKey: env.CLOUDFRONT_PRIVATE_KEY.replace(/\\n/g, '\n'),
    dateLessThan: new Date(Date.now() + 5 * 60_000).toISOString(),
  });
}
