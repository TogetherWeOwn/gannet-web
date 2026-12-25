// Import first: the owner page then sells nothing new, as `npm run build:paused` does.
(globalThis as { __GANNET_PURCHASES_PAUSED__?: boolean }).__GANNET_PURCHASES_PAUSED__ = true;
