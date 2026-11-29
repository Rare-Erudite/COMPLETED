# GPT_OSS_120B_INTEGRATION_REPORT

Branch: `feat/central-model-gateway` · Commit: `5536245`

## Model
- Model id: `openai/gpt-oss-120b`
- Provider: Groq (`https://api.groq.com/openai/v1`)
- Open-weight, Apache-2.0, 131,072-token context, tool calling, structured output, reasoning effort.
- Declared as the **primary** model in `adapters/groq.ts` (`GROQ_MODELS[0]`).

## Implementation
- Groq adapter implemented and registered in the gateway factory.
- Streaming, tool calls, structured output and `reasoning_effort` are supported
  through the shared OpenAI-compatible base.
- Free-tier policy: 1,000 req/day, 8k tok/min, 200k tok/day (see `quota.ts`).

## Verification status
- **Implemented:** yes.
- **Connected:** no — `GROQ_API_KEY` is not present in this environment.
- **Successfully tested live:** no. The gateway reports Groq as
  `requires_credentials` with the exact message "Requires GROQ_API_KEY."
- **Owner action:** set `GROQ_API_KEY` to a Groq Free-tier key. No code change or
  APK rebuild is needed; the model becomes eligible on the next request.

## Honest note
A genuine request from the RARE interface to GPT-OSS 120B could not be executed
here because no Groq credential exists in this sandbox. The adapter, routing and
quota path are implemented and unit-tested; the live call awaits the key.
