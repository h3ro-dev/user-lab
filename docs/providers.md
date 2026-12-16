# Exploration and visual review providers

The default is `--provider offline --reviewer off`. Playwright performs the actions and verifies the mission checks in every mode. The console reads provider credentials from the environment it was started in.

| Selection | Environment variable | Model | Documentation |
| --- | --- | --- | --- |
| `gemini` | `GEMINI_API_KEY` | Gemini Decision 2 | [Gemini Decisions API](https://aistudio.google.com/docs/decisions-api) |
| `openrouter` | `OPENROUTER_API_KEY` | `google/gemini-decision-2` by default | [OpenRouter Decisions](https://openrouter.ai/docs/guides/features/decisions) |
| `openai` | `OPENAI_API_KEY` | GPT-6 Luna | [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions) |
| `jev` | `TYPESAFE_API_KEY` | Jev 1.14 | [System One API](https://docs.typesafe.ai/api/system-one) |

Set the key in your shell or CI secret store. OpenAI credentials need access to the Decisions endpoint. Run this command for Gemini exploration and Jev visual review.

```sh
npm run lab -- --app examples/learning.json --suite learn --provider gemini --reviewer jev
```

For Luna action selection and a Jev visual question, run the following command.

```sh
npm run lab -- --app examples/learning.json --suite learn --provider openai --reviewer jev
```

Select **Consult** in the desk or use it from the CLI.

```sh
npm run lab -- --app examples/discovery.json --suite learn --provider consult
```

Consult asks Gemini and Jev the same question in parallel. If they disagree, OpenAI receives the original question and proposes a choice. If both primary providers fail, exploration stops. If one primary provider fails, the other supplies the choice. Gemini supplies the choice if OpenAI is unavailable after a disagreement. A transient HTTP 502, 503, 504, or 529 can trigger one additional request per provider. Consult uses the same environment variables as the individual providers.

Exploration sends the mission goal, completed action labels, current choices, and pending check labels and reasons. These can contain text from the app and the profile. Visual review is independently selected and sends a screenshot plus the mission’s `visual` statement. Use `mask` with a list of mission locators to hide selected regions. A visual warning appears alongside the browser result and the submitted screenshot. Jev’s image support is experimental. Use synthetic data with disposable test accounts. [TypeSafe image support](https://typesafe.ai/blog/jev-1-14).

The report records request counts, Consult proposals and choices, provider failures or retries, and the deterministic replay result. Provider availability, charges, and rate limits come from each provider. To use saved checks in CI without a model, use `--program` with the compiled journey or `--replay` with the corresponding compiled case JSON.

## Routing new missions

Use `gemini` for actions and `jev` for an explicit visual question. For example, ask whether the visible receipt shows the whole code. A general question like “does anything look wrong?” can miss a clipped identifier. Set `wholeWords: true` alongside an exact text expectation when the text itself must be readable. When success is already present before the first action, a mission can set `allowInitial: true` and include `expectAfterReload` to verify it survives a return visit.

Google uses `gemini-decision-2`. Set `USER_LAB_GOOGLE_MODEL=gemini-decision-1` to use the prior model and input format. Use `--provider openrouter` to send decisions through [OpenRouter](https://openrouter.ai/docs/guides/features/decisions). The local console displays a separate menu to select a routed model. For a single run, the CLI accepts `--routerModel nace-ai/drex-max`. Choose an explicit ID from its [Decisions catalog](https://openrouter.ai/api/v1/models?output_modalities=decisions). Different endpoints support different question types and media. A given model may be unavailable at request time.

```sh
USER_LAB_OPENROUTER_MODEL=nace-ai/drex-max \
  node cli.mjs --app examples/learning.json --suite learn --provider openrouter --reviewer jev
```

OpenRouter uses the `OPENROUTER_API_KEY` environment variable. It reports the served model ID, upstream provider, and cost where available. Setting `USER_LAB_OPENAI_ROUTE=openrouter` routes a requested Luna vote through `openai/gpt-6-luna-decisions`. The default is `direct`. No failed direct call silently changes transport. Replaying a compiled path requires no provider.

## One observation, multiple decisions

For independent checks on the same evidence, `decideTogether` sends the observation once. It accepts a text string or an array of text strings and media objects. Specify each file with a `mimeType` and a `Uint8Array` or Node `Buffer` in `data`. Both Google and OpenRouter can evaluate the same supplied content. The provider and model determine which formats and question counts are supported. See [Google’s API](https://aistudio.google.com/docs/decisions-api) and [OpenRouter’s media reference](https://openrouter.ai/docs/guides/community/multimodal-decisions).

```js
import {decideTogether} from './lib/learning/providers.mjs';
const result = await decideTogether({
  provider: 'gemini',
  input: 'The confirmation was lost. Current receipt lists one saved booking for Friday.',
  questions: {
    count: {instructions:'How many bookings were recorded?', criteria:{one:'One',none:'Zero',unknown:'Unknown'}},
    day: {instructions:'Which day is on the receipt?', criteria:{fri:'Friday',sat:'Saturday',unknown:'Not visible'}}
  }
});
console.log(result.answers.count.choice, result.answers.day.choice);
```

Keep sequential actions separate. After clicking or typing, observe the new screen before asking what to do next. A model proposes an offered action. Playwright verifies the outcome.

## Reproduce a visual check

```sh
node scripts/visual-decisions.mjs --out runs/visual-offline
node scripts/visual-decisions.mjs --out runs/visual-google --provider gemini
node scripts/visual-decisions.mjs --out runs/visual-router --provider openrouter
```

The first command renders 15 fictional screens locally with Chromium. Each other command sends the same 15 rendered PNGs and their questions to the selected service, which may incur charges. Use a fresh output folder. The scorer checks the source and image hashes, matches each answer to its case, and counts correct decisions for clear, faulty, and inconclusive screens separately.
