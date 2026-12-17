# Contributing

Install Node.js 22 or newer, then run `npm ci` and `npm run browsers` to install Chromium, Firefox and WebKit. Run `npm test` before opening a pull request. The tests use fictional applications and do not require a model provider account.

A bug report should include the browser and viewport, the expected user-visible outcome, and a minimal profile or local reproduction. If you attach a replay or trace, check it for credentials or private application data first.

User Lab keeps the browser actions, conditions, and expected outcomes explicit. When changing discovery, include a deterministic reproduction so the same behavior can be verified without a hosted model.
