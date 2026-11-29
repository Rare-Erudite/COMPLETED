# QWEN_3_8_27B_INTEGRATION_REPORT

Branch: `feat/central-model-gateway` · Commit: `5536245`

## Model
- Model id: `qwen/qwen3.8-27b`
- Provider: Groq
- Declared as the **secondary** model in `adapters/groq.ts` (`GROQ_MODELS[1]`).
- Capabilities declared: tool calling, parallel tool calling, vision, structured
  output, reasoning, 131K context.

## Implementation
- Adapter configuration present; routed for coding, agentic, vision and reasoning tasks.
- Included in the model catalogue and the model-management surface.

## Verification status
- **Implemented:** yes.
- **Connected / live-tested:** no — no `GROQ_API_KEY` in this environment.
- **Owner action:** set `GROQ_API_KEY`. If the account's free tier cannot access
  this model, the gateway will report the exact restriction from Groq's response
  rather than marking it connected.

## Honest note
Vision, parallel tool calling and structured output are declared from the model's
documented capabilities; they were not exercised against a live endpoint here.
