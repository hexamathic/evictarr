import { afterAll, afterEach, beforeAll } from 'vitest';
import { server } from './msw/server.js';

// Any request without a handler fails the test: tests can never reach a real service.
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
