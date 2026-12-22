import { signatureKeyHosts } from './signature-key-hosts.js';

describe('signatureKeyHosts', () => {
  it('reads the key id of a draft-cavage Signature', () =>
    expect(
      signatureKeyHosts({
        signature:
          'keyId="https://A.Some.RU/users/x#main-key",algorithm="rsa-sha256",headers="(request-target) host date",signature="abc="',
      }),
    ).toEqual(['a.some.ru']));

  it('reads every key id of an RFC 9421 Signature-Input', () =>
    expect(
      signatureKeyHosts({
        'signature-input':
          'sig1=("@method" "@target-uri");created=1;keyid="https://a.org/k";alg="rsa-v1_5-sha256", sig2=("@method");keyid="https://b.ru:8443/k"',
      }),
    ).toEqual(['a.org', 'b.ru']));

  it('reads both headers when a request carries both', () =>
    expect(
      signatureKeyHosts({
        signature: 'keyId="https://a.org/k",signature="x"',
        'signature-input': 'sig1=();keyid="https://b.ru/k"',
      }),
    ).toEqual(['a.org', 'b.ru']));

  it('skips a key id that is no URL', () =>
    expect(
      signatureKeyHosts({ signature: 'keyId="not a url",signature="x"' }),
    ).toEqual([]));

  it('names each host once', () =>
    expect(
      signatureKeyHosts({
        signature: 'keyId="https://a.org/k1",signature="x"',
        'signature-input':
          'sig1=();keyid="https://A.org:443/k2", sig2=();keyid="https://b.ru/k"',
      }),
    ).toEqual(['a.org', 'b.ru']));

  it('gives up on a request with more key ids than any signer uses', () => {
    const ids = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => `sig${i}=();keyid="https://h${i}.example/k"`,
      ).join(', ');
    expect(signatureKeyHosts({ 'signature-input': ids(8) })).toHaveLength(8);
    expect(signatureKeyHosts({ 'signature-input': ids(9) })).toBeNull();
  });

  it('finds nothing in an unsigned request', () =>
    expect(signatureKeyHosts({ host: 'example.org' })).toEqual([]));
});
