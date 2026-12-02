import { afterEach, describe, expect, it } from 'vitest';
import { imageUrl, sniffImageType, uploadCover } from '../s3/s3';

describe('sniffImageType', () => {
  it('reads JPEG, PNG, and WebP signatures', () => {
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg');
    expect(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('png');
    expect(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('webp');
  });

  it('rejects anything else, whatever its name or declared type', async () => {
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined();
    await expect(uploadCover('saga', Buffer.from('<html>'))).rejects.toMatchObject({ status: 415 });
  });
});

describe('imageUrl', () => {
  afterEach(() => {
    delete process.env.IMAGE_BASE_URL;
  });

  it('encodes each path segment under the base URL', () => {
    process.env.IMAGE_BASE_URL = 'https://justreadcomics.s3.amazonaws.com/';
    expect(imageUrl('series/bishop war college(2023).jpg')).toBe(
      'https://justreadcomics.s3.amazonaws.com/series/bishop%20war%20college(2023).jpg'
    );
  });

  it('gives nothing without a key or a base URL', () => {
    expect(imageUrl('series/x.jpg')).toBeUndefined();
    process.env.IMAGE_BASE_URL = 'https://x.example/';
    expect(imageUrl(undefined)).toBeUndefined();
  });
});
