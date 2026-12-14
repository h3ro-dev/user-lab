# Exploration and visual review providers

The default is `--provider offline --reviewer off`. Playwright performs the actions and verifies the mission checks in every mode. The console reads provider credentials from the environment it was started in.

| Selection | Environment variable | Model | Documentation |
| --- | --- | --- | --- |
| `gemini` | `GEMINI_API_KEY` | Gemini Decision 1 | [Gemini Decisions API](https://aistudio.google.com/docs/decisions-api) |
| `openai` | `OPENAI_API_KEY` | GPT-6 Luna | [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions) |
| `jev` | `TYPESAFE_API_KEY` | Jev 1.14 | [System One API](https://docs.typesafe.ai/api/system-one) |

Set the key in your shell or CI secret store. OpenAI credentials need access to the Decisions endpoint. Run this command for Gemini exploration and Jev visual review.

```sh
npm run lab -- --app examples/learning.json --suite learn --provider gemini --reviewer jev
```

Choose OpenAI for both roles with the following command.

```sh
npm run lab -- --app examples/learning.json --suite learn --provider openai --reviewer openai
```

Select **Consult** in the desk or use it from the CLI.

```sh
npm run lab -- --app examples/discovery.json --suite learn --provider consult
```

Consult asks Gemini and Jev the same question in parallel. If they disagree, OpenAI receives the original question and proposes a choice. If both primary providers fail, exploration stops. If one primary provider fails, the other supplies the choice. Gemini supplies the choice if OpenAI is unavailable after a disagreement. A transient HTTP 502, 503, 504, or 529 can trigger one additional request per provider. Consult uses the same environment variables as the individual providers.

Exploration sends the mission goal, completed action labels, current choices, and pending check labels and reasons. These can contain text from the app and the profile. Visual review is independently selected and sends a screenshot plus the mission’s `visual` statement. Use `mask` with a list of mission locators to hide selected regions. A visual warning appears alongside the browser result and the submitted screenshot. Jev’s image support is experimental. Use synthetic data with disposable test accounts. [TypeSafe image support](https://typesafe.ai/blog/jev-1-14).

The report records request counts, Consult proposals and choices, provider failures or retries, and the deterministic replay result. Provider availability, charges, and rate limits come from each provider. To use saved checks in CI without a model, use `--program` with the compiled journey or `--replay` with the corresponding compiled case JSON.
