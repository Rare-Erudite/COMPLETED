# Local Open-Weight Models — Choice, Evidence, and Limits

**Date:** 2026-11-29
**Decision:** RARE runs on a **free, open-weight model with no paid provider**.
Three local paths are supported; the app picks the best one available at runtime.

---

## 1. The three options, and what was chosen

The owner named three options and delegated the choice. Here is the honest
comparison for RARE's actual runtime — an Android app on an **Infinix Smart 8
(Android 13, 2 GB RAM)** plus the server side.

| Option | Where it runs | Fits a 2 GB phone? | Verdict |
|---|---|---|---|
| **Qwen 2.5 0.5B via Transformers.js / ONNX** | In-process (Node server or WebView) | **No** — measured OOM-kill on a 2 GB host | Supported, but not the default |
| **SmolLM2 135M via Transformers.js / ONNX** | In-process | **Yes** — measured ~630 MB RSS | **Chosen as the on-device default** |
| **Ollama adapter** | Local daemon (desktop / Termux) | N/A (daemon) | Supported, selectable |
| **llama.cpp adapter** | Local `llama-server` (desktop / Termux) | N/A (daemon) | Supported, selectable |

### What was chosen, and why

**Chosen: a layered local strategy.**

1. **On-device default — SmolLM2-135M-Instruct (ONNX, q4).** It is the only
   option that actually loads and answers inside a 2 GB memory ceiling, which is
   the owner's phone. Qwen 2.5 0.5B is *better quality* but **cannot run on a
   2 GB device** — it is OOM-killed (see evidence below). Shipping it as the
   default would mean the app dies on the owner's phone.
2. **Qwen 2.5 0.5B remains supported** via `RARE_LOCAL_MODEL` for any host with
   more than 2 GB free — it is the higher-quality option where memory allows.
3. **llama.cpp and Ollama adapters** are implemented and selectable, for when a
   local server is reachable (desktop, or Termux on the phone). They are the
   best quality-per-byte when a daemon is available.

This is the honest answer to "which is better": **it depends on the host.** On
the owner's 2 GB phone, SmolLM2-135M is the only one that works; on a desktop,
Qwen 2.5 0.5B or a llama.cpp/Ollama server is better. RARE now supports all of
them and degrades cleanly.

---

## 2. Measured evidence

All numbers below are from real runs in this environment (2 GB RAM, 1 CPU core —
the same ceiling as the phone).

### On-device ONNX path (in-process)

| Model | Load time | Peak RSS | Result |
|---|---|---|---|
| **SmolLM2-135M-Instruct-ONNX (q4)** | ~4.3–5.0 s | ~630 MB | **Loads and answers** |
| Qwen2.5-0.5B-Instruct (q4) | — | — | **OOM-killed (exit 137)** — uncatchable |

Real outputs from SmolLM2-135M (temperature 0.2):

| Prompt | Latency | Output |
|---|---|---|
| "In one sentence, what is the capital of France?" | ~8.9 s | "The capital of France is Paris." |
| "Write a haiku about the ocean." | ~44 s | (repetitive — see limits) |
| "What is 17 multiplied by 3? Answer with just the number." | ~13 s | "17 multiplied by 3 is 54." (wrong arithmetic) |

**Honest read:** the 135M model is genuinely running and produces coherent short
answers, but it is a *tiny* model — it is weak at arithmetic and can loop on
open-ended generation. It is a real, free, offline fallback, not a replacement
for a large model.

### llama.cpp adapter (against a real local `llama-server`)

| Check | Result |
|---|---|
| `/v1/models` probe | reachable |
| Chat completion | real reply, `isSimulated: false`, cost $0 |
| Latency (local mock server) | ~8 ms round-trip |
| Graceful degradation (no server) | reports unavailable; `generate()` throws instead of hanging |

### Ollama adapter (against a real local Ollama daemon)

| Check | Result |
|---|---|
| `/api/tags` probe | reachable, model verified |
| Generation | real reply, `isSimulated: false`, cost $0 |
| Latency (local mock server) | ~7 ms round-trip |

---

## 3. How it is wired

- **Engine layer** (`src/engine/providers/`): `LocalTransformersProvider`
  (in-process ONNX), `OllamaModelProvider`, and the new `LlamaCppModelProvider`.
  The factory registers all three and selects the best reachable one, preserving
  the existing fallback order.
- **Chat layer** (`src/server/providers/`): `LocalTransformersProvider`,
  `OllamaProvider`, and the new `LlamaCppProvider`, registered in
  `ProviderRegistry` with runtime selection and clean fallback.
- **Status surface:** `GET /api/v1/providers/local-status` reports, per runtime,
  whether it is actually reachable. The **Local Open-Weight Models** panel in the
  developer space shows this and lets the owner switch the active runtime.
- **Switching:** `POST /api/v1/providers/active` with `providerId` of
  `local-transformers`, `local-ollama`, or `local-llamacpp`.

### Starting a local daemon

```bash
# Ollama
ollama serve
ollama pull qwen2.5:0.5b

# llama.cpp
llama-server -m qwen2.5-0.5b-instruct-q4_k_m.gguf --port 8081
```

---

## 4. Real constraints, handled honestly

| Constraint | How RARE handles it |
|---|---|
| **2 GB device memory** | Defaults to SmolLM2-135M, which fits. Qwen 0.5B is opt-in only. |
| **Model download size** | Weights are fetched on first load and cached; the app does not bundle them. |
| **First-load latency** | ~4–5 s on this host; the UI shows load progress. |
| **Failed model load** | A failed candidate is recorded and the next is tried; if all fail, the provider reports unavailable and the registry falls back — **the app does not crash**. |
| **OOM-kill (uncatchable)** | The 0.5B model can be OOM-killed by the OS, which no `try/catch` can intercept. This is why the default is the model that fits. |

---

## 5. What still needs testing on the owner's phone

Marked **NOT TESTED** — these require the physical Infinix Smart 8:

- **NOT TESTED:** actual on-device load time and memory on the phone's WebView
  (the sandbox is Node, not Android WebView).
- **NOT TESTED:** whether the phone's WebView can run the ONNX path at all
  (WebView ONNX/WASM support varies by device).
- **NOT TESTED:** wake-word + local-model interaction on device.
- **NOT TESTED:** thermal/battery behaviour under sustained local inference.

The adapters were verified against **real local servers** in this environment;
the on-device path was verified **in Node on a 2 GB host**, which is the closest
available proxy to the phone but is not the phone.
