// Import first: the simulated core then holds the test build's synthetic histories, as `npm run build:test` does.
(globalThis as { __GANNET_TEST_IDENTITY__?: boolean }).__GANNET_TEST_IDENTITY__ = true;
