import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { apiClient } from '../src/api/client';

afterEach(() => {
  cleanup();
  apiClient.resetMockState();
  window.localStorage.clear();
});
