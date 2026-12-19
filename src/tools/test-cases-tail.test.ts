/** ORB-3576 - the test case and coverage routes are tail endpoints: reached through orboto_api_call and labelled in the metrics, no named tool. */
import { describe, expect, it } from 'vitest';
import { metricsToolName } from '../tail-labels.js';

const P = '6f1c2b1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f';
const T = '0a1b2c3d-4e5f-4b5c-8d9e-6f1c2b1e3d4a';
const call = (method: string, path: string) => metricsToolName('orboto_api_call', { method, path });

describe('ORB-3576 - test case and coverage tail labels', () => {
  it('labels the test case read and write', () => {
    expect(call('GET', `/projects/${P}/tickets/${T}/test`)).toBe('orboto_test_case');
    expect(call('put', `/projects/${P}/tickets/${T}/test`)).toBe('orboto_test_case');
  });

  it('labels the coverage list, link and removal', () => {
    expect(call('GET', `/projects/${P}/tickets/${T}/coverage?cursor=abc`)).toBe('orboto_test_coverage');
    expect(call('POST', `/projects/${P}/tickets/${T}/coverage`)).toBe('orboto_test_coverage');
    expect(call('DELETE', `/projects/${P}/tickets/${T}/coverage/${T}`)).toBe('orboto_test_coverage');
  });

  it('leaves neighbouring calls unlabelled', () => {
    expect(call('POST', `/projects/${P}/tickets/${T}/test`)).toBe('orboto_api_call');
    expect(call('DELETE', `/projects/${P}/tickets/${T}/coverage`)).toBe('orboto_api_call');
    expect(call('GET', `/projects/${P}/tickets/${T}/tests`)).toBe('orboto_api_call');
  });
});
