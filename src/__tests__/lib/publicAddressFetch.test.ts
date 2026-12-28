/** @jest-environment node */
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { isPublicAddress, publicAddressFetch } from '@/lib/publicAddressFetch';

describe('isPublicAddress', () => {
  it.each(['1.1.1.1', '93.184.215.14', '2606:4700:4700::1111'])(
    'allows %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.119.240.121',
    '127.0.0.1',
    '169.254.169.254',
    '172.18.0.4',
    '192.168.10.10',
    '224.0.0.1',
    '::1',
    '::ffff:192.168.10.10',
    'fd7a:115c:a1e0::1',
    'fe80::1',
    'not-an-address',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe('publicAddressFetch', () => {
  let server: Server;
  let port: number;
  const onRequest = jest.fn();

  beforeAll((done) => {
    server = createServer((_, res) => {
      onRequest();
      res.end('private');
    });
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      done();
    });
  });

  afterAll((done) => {
    server.close(done);
  });

  it.each(['127.0.0.1', 'localhost'])(
    'never connects to a private address given as %s',
    async (host) => {
      await expect(publicAddressFetch(`http://${host}:${port}/`)).rejects.toThrow();
      expect(onRequest).not.toHaveBeenCalled();
    },
  );
});
