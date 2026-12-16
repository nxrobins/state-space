import { collectOptimization } from './optimization-report.mjs';

collectOptimization({
  command: 'collect-offset-cache',
  key: 'offsetCache',
  kind: 'rigid-offset-cache-v1',
  countCase: 'ss-offset-cache-counts',
  before: 491280,
  after: 17088,
});
