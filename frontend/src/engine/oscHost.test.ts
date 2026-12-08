import { describe, expect, it } from 'vitest';
import { hostProblem, isSendableHost } from './oscHost';

describe('OSC destination hosts', () => {
  it('accepts complete IPv4 addresses, IPv6 literals and host names', () => {
    for (const h of ['127.0.0.1', ' 192.168.1.50 ', '10.0.0.255', '::1', 'fe80::1%12', 'lightact-pc', 'td.local', 'a', 'my-host.example.com']) {
      expect(isSendableHost(h), h).toBe(true);
    }
  });
  it('holds back a host that is still being typed', () => {
    expect(hostProblem('')).toMatch(/no host/);
    expect(hostProblem('192')).toMatch(/incomplete/);
    expect(hostProblem('192.168.1')).toMatch(/incomplete/);
    expect(hostProblem('192.168.1.')).toMatch(/incomplete/);
    expect(hostProblem('192.168.1.256')).toMatch(/incomplete/);
    expect(hostProblem('lightact-')).toMatch(/host name/);
    expect(hostProblem('td.')).toMatch(/host name/);
    expect(hostProblem('bad host')).toMatch(/host name/);
    expect(hostProblem(':')).toMatch(/IPv6/);
    expect(isSendableHost('192.168.1')).toBe(false);
  });
});
