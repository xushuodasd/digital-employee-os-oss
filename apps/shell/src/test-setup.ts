import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// The full suite runs many jsdom files in parallel. A loaded machine can delay
// effects and fetch mocks past the 1s query default, so give async queries the
// same headroom as the test timeout instead of failing on scheduler jitter.
configure({ asyncUtilTimeout: 4000 });
