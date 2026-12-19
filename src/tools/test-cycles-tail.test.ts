/** ORB-3577 - the test cycle and test settings routes are tail endpoints: reached through orboto_api_call and labelled in the metrics, no named tool. */
import { describe, expect, it } from 'vitest';
import { metricsToolName } from '../tail-labels.js';

const P = '6f1c2b1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f';
const C = 'ORB-C3';
const call = (method: string, path: string) => metricsToolName('orboto_api_call', { method, path });

describe('ORB-3577 - test cycle and settings tail labels', () => {
  it('labels the cycle list, read, create, update and delete', () => {
    expect(call('GET', `/projects/${P}/test-cycles?status=done`)).toBe('orboto_test_cycle');
    expect(call('POST', `/projects/${P}/test-cycles`)).toBe('orboto_test_cycle');
    expect(call('GET', `/projects/${P}/test-cycles/${C}`)).toBe('orboto_test_cycle');
    expect(call('patch', `/projects/${P}/test-cycles/${C}`)).toBe('orboto_test_cycle');
    expect(call('DELETE', `/projects/${P}/test-cycles/${C}`)).toBe('orboto_test_cycle');
  });

  it('labels the planning calls and the cycle folders', () => {
    expect(call('POST', `/projects/${P}/test-cycles/${C}/tests`)).toBe('orboto_test_cycle');
    expect(call('GET', `/projects/${P}/test-cycles/${C}/executions?cursor=abc`)).toBe('orboto_test_cycle');
    expect(call('PATCH', `/projects/${P}/test-cycles/${C}/executions`)).toBe('orboto_test_cycle');
    expect(call('DELETE', `/projects/${P}/test-cycles/${C}/executions`)).toBe('orboto_test_cycle');
    expect(call('GET', `/projects/${P}/test-cycles/${C}/folders`)).toBe('orboto_test_cycle');
    expect(call('PUT', `/projects/${P}/test-cycles/${C}/folders`)).toBe('orboto_test_cycle');
  });

  it('labels the status set, environments and folder trees', () => {
    for (const what of ['statuses', 'environments', 'folders']) {
      expect(call('GET', `/projects/${P}/test-${what}`)).toBe('orboto_test_settings');
      expect(call('PUT', `/projects/${P}/test-${what}`)).toBe('orboto_test_settings');
    }
  });

  it('leaves neighbouring calls unlabelled', () => {
    expect(call('PUT', `/projects/${P}/test-cycles/${C}`)).toBe('orboto_api_call');
    expect(call('POST', `/projects/${P}/test-statuses`)).toBe('orboto_api_call');
    expect(call('GET', `/projects/${P}/test-cycles/${C}/tests`)).toBe('orboto_api_call');
    expect(call('DELETE', `/projects/${P}/test-environments`)).toBe('orboto_api_call');
  });
});
