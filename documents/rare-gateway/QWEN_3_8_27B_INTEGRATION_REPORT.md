# QWEN_3_8_27B_INTEGRATION_REPORT

**Model:** `qwen/qwen3.8-27b` · **Provider:** Groq

## Implementation

- Declared in `adapters/groq.ts` as `groq:qwen/qwen3.8-27b`, `priority: 1`.
- Capabilities: `text`, `reasoning`, `vision`, `tools`, `streaming`.
  Context 131,072. 27B parameters, Apache-2.0.
- `vision: true`, `parallelTools: true`, `structuredOutput: true` on the
  descriptor, so the router sends vision requests here when GPT-OSS (text-only)
  cannot serve them.
- Model id overridable with `GROQ_QWEN_MODEL`.

## Defect fixed

The previous run declared the vendor id as `qwen/qwen3-27b`, which is not the
model the mandate specifies. Corrected to `qwen/qwen3.8-27b` in commit
`6774bc9`. A test asserts the exact id is present in the catalogue.

## Verification status

- **Catalogue + routing:** verified by automated test (`GPT-OSS 120B and Qwen
  3.8 27B are in the Groq catalogue`).
- **Vision routing:** verified — a `task: 'vision'` request skips a text-only
  provider and lands on a vision-capable one.
- **Real inference, tool calling, parallel tool calling, structured output,
  image input:** **not verified.** No Groq credential exists. If the free-tier
  account cannot access this model, the integration stays implemented and the
  restriction will be reported rather than marked connected.
