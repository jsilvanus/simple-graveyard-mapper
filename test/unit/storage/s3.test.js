import assert from 'node:assert/strict';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { describe, it } from 'node:test';
import { createS3Storage } from '../../../src/server/storage/s3.js';

/**
 * A fake SDK client: records every command and answers from `replies`, keyed by
 * the command class name. A reply that is an Error is thrown.
 */
function fakeClient(replies = {}) {
  const sent = [];
  return {
    sent,
    async send(command) {
      sent.push(command);
      const reply = replies[command.constructor.name];
      if (reply instanceof Error) throw reply;
      return typeof reply === 'function' ? reply(command) : (reply ?? {});
    },
  };
}

const notFound = Object.assign(new Error('missing'), {
  name: 'NoSuchKey',
  $metadata: { httpStatusCode: 404 },
});

describe('s3 storage driver (mocked client)', () => {
  it('puts with bucket, key, content type and length', async () => {
    const client = fakeClient();
    const storage = createS3Storage({ bucket: 'b', client });
    await storage.put('t/g/abc', Buffer.from('12345'), 'image/png');

    const [cmd] = client.sent;
    assert.ok(cmd instanceof PutObjectCommand);
    assert.equal(cmd.input.Bucket, 'b');
    assert.equal(cmd.input.Key, 't/g/abc');
    assert.equal(cmd.input.ContentType, 'image/png');
    assert.equal(cmd.input.ContentLength, 5);
  });

  it('gets an object and returns body, mime and size', async () => {
    const client = fakeClient({
      GetObjectCommand: () => ({
        Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) },
        ContentType: 'image/jpeg',
      }),
    });
    const storage = createS3Storage({ bucket: 'b', client });
    const got = await storage.get('t/g/abc');
    assert.ok(client.sent[0] instanceof GetObjectCommand);
    assert.deepEqual([...got.body], [1, 2, 3]);
    assert.equal(got.mime, 'image/jpeg');
    assert.equal(got.bytes, 3);
  });

  it('returns null for a missing object on get and head', async () => {
    const storage = createS3Storage({
      bucket: 'b',
      client: fakeClient({ GetObjectCommand: notFound, HeadObjectCommand: notFound }),
    });
    assert.equal(await storage.get('t/g/none'), null);
    assert.equal(await storage.head('t/g/none'), null);
  });

  it('heads an object and deletes it', async () => {
    const client = fakeClient({
      HeadObjectCommand: { ContentType: 'image/webp', ContentLength: 42 },
    });
    const storage = createS3Storage({ bucket: 'b', client });
    assert.deepEqual(await storage.head('t/g/abc'), { mime: 'image/webp', bytes: 42 });
    await storage.delete('t/g/abc');
    assert.ok(client.sent[1] instanceof DeleteObjectCommand);
  });

  it('propagates unexpected errors', async () => {
    const storage = createS3Storage({
      bucket: 'b',
      client: fakeClient({ PutObjectCommand: new Error('boom') }),
    });
    await assert.rejects(storage.put('t/g/x', Buffer.from('x'), 'image/png'), /boom/);
  });

  it('refuses invalid keys before calling the client', async () => {
    const client = fakeClient();
    const storage = createS3Storage({ bucket: 'b', client });
    await assert.rejects(storage.put('../x', Buffer.from('x'), 'image/png'));
    assert.equal(client.sent.length, 0);
  });
});
