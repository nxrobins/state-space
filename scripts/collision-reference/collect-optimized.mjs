import { collectOptimization } from './optimization-report.mjs';

collectOptimization({
  command: 'collect-optimized',
  key: 'normalCache',
  kind: 'rigid-normal-cache-v1',
  countCase: 'ss-normal-cache-counts',
  before: 122464,
  after: 8544,
});
