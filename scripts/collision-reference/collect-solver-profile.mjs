import { collectSolverProfile } from './solver-report.mjs';

collectSolverProfile({
  command: 'collect-solver-profile',
  key: 'solver',
  kind: 'rigid-stack-solver-profile-v1',
  schema: 'collision-stack-solver-profile-results-v1',
});
