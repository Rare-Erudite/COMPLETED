# RARE_FEATURE_COMPLETION_MATRIX

Branch: `feat/central-model-gateway` · Commit: `5536245`

| Area | Gateway wired | Verified |
|---|---|---|
| Chat | Yes — `generateOnline` → gateway | Yes (test_chat_pipeline passes) |
| Conversation follow-ups / context | Yes — history passed to gateway | Yes (unit) |
| Assistant / NLU / planning | Yes — same `generateOnline` path | Yes (unit) |
| Research | Yes — research engine uses `generateOnline` | Yes (test_standalone_research) |
| Documents | Yes — document engine uses `generateOnline` | Yes (test_documents_increment) |
| Project Builder | Yes — builder uses `generateOnline` | Yes (test_project_build) |
| Agents / orchestration | Yes — orchestrator uses `generateOnline` | Yes (test_orchestrator) |
| Tool calling | Yes — normalised tool calls returned | Yes (gateway test) |
| Streaming | Yes — adapter `stream()` + SSE path | Yes (gateway test) |
| Model management UI | Yes — ProviderHubView gateway section | Yes (endpoint live) |
| Local inference | Yes — bridged | Yes (suite) |
| Android device actions | Uses backend gateway | Not physically tested |

## Legend
Implemented = code present. Verified = exercised by a passing test or a live
endpoint call in this run. Physical-device items are listed in
`ANDROID_COMPATIBILITY_REPORT.md`.
