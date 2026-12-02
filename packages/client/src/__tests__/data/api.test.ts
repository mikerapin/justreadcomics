import { afterEach, describe, expect, it, vi } from 'vitest';

import { api, ApiError } from '../../data/api';

const respond = (body: string, status = 200) => vi.fn().mockResolvedValue(new Response(body, { status }));

describe('api', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns parsed JSON on success', async () => {
    vi.stubGlobal('fetch', respond('{"data":[]}'));
    await expect(api('/volumes')).resolves.toEqual({ data: [] });
  });

  it('treats a 2xx page that is not JSON as an error', async () => {
    vi.stubGlobal('fetch', respond('<!doctype html><title>Site</title>'));
    await expect(api('/volumes')).rejects.toThrow('The server sent an unexpected response');
  });

  it("uses the server's message for errors, and a plain one when offline", async () => {
    vi.stubGlobal('fetch', respond('{"msg":"No such series"}', 404));
    await expect(api('/volumes/x')).rejects.toMatchObject({ status: 404, message: 'No such series' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(api('/volumes')).rejects.toBeInstanceOf(ApiError);
    await expect(api('/volumes')).rejects.toThrow(/Can't reach Just Read Comics/);
  });
});
