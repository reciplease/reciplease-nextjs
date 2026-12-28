import { lookup } from 'dns';
import { BlockList, isIP, type LookupFunction } from 'net';
import { Agent, buildConnector, fetch, type RequestInit } from 'undici';

const nonPublicIpv4 = new BlockList();
const nonPublicIpv4Ranges: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
];
nonPublicIpv4Ranges.forEach(([network, prefix]) =>
  nonPublicIpv4.addSubnet(network, prefix, 'ipv4'),
);

const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !nonPublicIpv4.check(address, 'ipv4');
  return family === 6 && globalIpv6.check(address, 'ipv6');
}

function blockedAddress(host: string): Error {
  return new Error(`${host} is not a public address`);
}

const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '');
    if (!addresses.every(({ address }) => isPublicAddress(address))) {
      return callback(blockedAddress(hostname), '');
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

const connect = buildConnector({ lookup: publicOnlyLookup });

// IP literals never reach the DNS lookup, so they are checked here. Both checks
// run for every connection, which covers each redirect hop.
const dispatcher = new Agent({
  connect: (options, callback) => {
    const host = options.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !isPublicAddress(host)) {
      callback(blockedAddress(host), null);
      return;
    }
    connect(options, callback);
  },
});

export function publicAddressFetch(url: string, init: RequestInit = {}) {
  return fetch(url, { ...init, dispatcher });
}
