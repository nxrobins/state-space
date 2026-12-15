import { collectSolverProfile } from './solver-report.mjs';

collectSolverProfile({
  command: 'collect-cache-solver-profile',
  key: 'cacheSolver',
  kind: 'rigid-stack-cache-solver-profile-v1',
  schema: 'collision-stack-cache-solver-profile-results-v1',
});
