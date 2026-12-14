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

Exploration sends the mission and the available choices, which can include on-screen labels or text. A model can nominate a choice provided by the runner. Visual review optionally sends a screenshot and asks the model to check the mission’s `visual` statement. Use `mask` with a list of mission locators to hide selected regions. A visual warning appears alongside the browser result and the submitted screenshot. Jev’s image support is experimental. Use synthetic data with disposable test accounts when sending page content to a provider. [TypeSafe image support](https://typesafe.ai/blog/jev-1-14).

The report records provider calls and the deterministic replay result. Provider availability, charges, and rate limits come from each provider. To use saved checks in CI without a model, use `--program` with the compiled journey or `--replay` with the corresponding compiled case JSON.
