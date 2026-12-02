import { keyChecker } from '@justreadcomics/shared-node/dist/middleware/auth';

const run = (headers: Record<string, string>) => {
  const json = jest.fn();
  const res: any = { status: jest.fn().mockReturnValue({ json }) };
  const next = jest.fn();
  keyChecker({ headers } as any, res, next);
  return { res, next };
};

describe('keyChecker', () => {
  const original = process.env.MASS_IMPORT_KEY;
  afterEach(() => {
    if (original === undefined) delete process.env.MASS_IMPORT_KEY;
    else process.env.MASS_IMPORT_KEY = original;
  });

  it('rejects when the env key is unset and no header is sent', () => {
    delete process.env.MASS_IMPORT_KEY;
    const { res, next } = run({});
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a wrong header', () => {
    process.env.MASS_IMPORT_KEY = 'secret';
    const { res, next } = run({ 'x-api-key': 'nope' });
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next on the right header', () => {
    process.env.MASS_IMPORT_KEY = 'secret';
    const { next } = run({ 'x-api-key': 'secret' });
    expect(next).toHaveBeenCalled();
  });
});
