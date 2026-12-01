import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { assertKey } from './keys.js';

/** @param {any} err */
function isNotFound(err) {
  return (
    err?.name === 'NoSuchKey' || err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404
  );
}

/**
 * S3-compatible driver. The bucket stays private; the app serves objects itself.
 *
 * @param {{
 *   bucket: string,
 *   region?: string,
 *   endpoint?: string,
 *   forcePathStyle?: boolean,
 *   accessKeyId?: string,
 *   secretAccessKey?: string,
 *   client?: { send: (command: unknown) => Promise<any> },
 * }} options `client` replaces the SDK client (tests).
 */
export function createS3Storage({
  bucket,
  region,
  endpoint,
  forcePathStyle = false,
  accessKeyId,
  secretAccessKey,
  client,
}) {
  const s3 =
    client ??
    new S3Client({
      region,
      endpoint,
      forcePathStyle,
      credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
    });

  return {
    /**
     * @param {string} key
     * @param {Buffer} buffer
     * @param {string} mime
     */
    async put(key, buffer, mime) {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: assertKey(key),
          Body: buffer,
          ContentType: mime,
          ContentLength: buffer.byteLength,
        }),
      );
    },

    /**
     * @param {string} key
     * @returns {Promise<{ body: Buffer, mime: string, bytes: number } | null>}
     */
    async get(key) {
      try {
        const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: assertKey(key) }));
        const body = Buffer.from(await out.Body.transformToByteArray());
        return { body, mime: out.ContentType ?? 'application/octet-stream', bytes: body.length };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    /**
     * @param {string} key
     * @returns {Promise<{ mime: string, bytes: number } | null>}
     */
    async head(key) {
      try {
        const out = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: assertKey(key) }));
        return {
          mime: out.ContentType ?? 'application/octet-stream',
          bytes: out.ContentLength ?? 0,
        };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    /** @param {string} key */
    async delete(key) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: assertKey(key) }));
    },
  };
}
