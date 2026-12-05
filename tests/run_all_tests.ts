/**
 * Test runner — boots a real server, runs every suite against it, and fails
 * loudly.
 *
 * Previously the auth suite fetched http://127.0.0.1:3000 assuming a server was
 * already running. From a clean checkout nothing was listening, every request
 * threw, and the runner still exited 0 — so a broken build looked green.
 *
 * Now the runner:
 *   1. picks a free port,
 *   2. starts `server.ts` with local storage fallback enabled,
 *   3. waits for the health endpoint (with a hard timeout),
 *   4. exports RARE_TEST_BASE_URL for the suites,
 *   5. tears the server down and exits non-zero on any failure.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { existsSync } from 'node:fs';

import { runModelProviderTests } from './test_model_providers.js';
import { runToolTests } from './test_tools.js';
import { runMemoryTests } from './test_memory.js';
import { runDevelopmentTests } from './test_development.js';
import { runEvaluationTests } from './test_evaluation.js';
import { runApiConfigurationTests } from './test_api_configuration.js';
import { runRareIntelligenceBridgeTests } from './test_rare_intelligence_bridge.js';
import { runAuthenticationSecurityTests } from './test_authentication_security.js';
import { runPersistentWorkflowTests } from './test_persistent_workflows.js';
import { runOAuthValidationTests } from './test_oauth_validation.js';
import { runStandaloneResearchTests } from './test_standalone_research.js';
import { runToolchainRegistryTests, runToolchainRouteTests, runAssistantCommandTests } from './test_builder_and_assistant.js';
import { runProjectBuildTests } from './test_project_build.js';
import { runMediaBinaryTests } from './test_media_binaries.js';
import { runUpdateStoreTests } from './test_update_store.js';
import { runToolchainProvisioningTests } from './test_toolchain_provisioning.js';
import { runPublishedReleaseTests } from './test_published_release.js';
import { runApkEntryTests } from './test_apk_entry.js';
import { runBlankScreenGuardTests } from './test_blank_screen_guard.js';
import { runKeepAliveTests } from './test_keepalive.js';
import { runServerlessFrontendAvailabilityTests } from './test_serverless_frontend.js';
import { runContentEngineTests } from './test_content_engine.js';
import { runChatPipelineTests } from './test_chat_pipeline.js';
import { runDeviceActionTests } from './test_device_actions.js';
import { runOrchestratorTests } from './test_orchestrator.js';
import { runDiarizationTests } from './test_diarization.js';
import { runDocumentsIncrementTests } from './test_documents_increment.js';
import { runResearchIncrementTests } from './test_research_increment.js';
import { runRepoHygieneTests } from './test_repo_hygiene.js';
import { runBm25Tests } from './test_bm25.js';
import { runMcpTests } from './test_mcp_client.js';
import { runConnectorStatusTests } from './test_connector_status.js';
import { runWebSearchProviderTests } from './test_web_search_providers.js';
import { runOrchestrationAcceptanceTests } from './test_orchestration_acceptance.js';
import { runNavigationTests } from './test_navigation.js';
import { runSessionBootstrapTests } from './test_session_bootstrap.js';
import { runSelfBuildTests } from './test_self_build_real.js';
import { runIntentRouterTests } from './test_intent_router.js';
import { runPersonaModeTests } from './test_persona_modes.js';
import { runAuthInterfaceTests } from './test_auth_interface.js';
import { runPersonaPropagationTests } from './test_persona_propagation.js';
import { runGeminiModelSelectionTests } from './test_gemini_model_selection.js';
import { runSchedulerCapabilityTests } from './test_scheduler_capability.js';
import { runCompletionPhaseTests } from './test_completion_phase.js';
import { runNaturalLanguageTests } from './test_natural_language_e2e.js';
import { runGatewayTests } from './test_gateway.js';
import { runModelIntelligenceTests } from './test_model_intelligence.js';

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate a test port.'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(baseUrl: string, child: ChildProcess, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });

  while (Date.now() < deadline) {
    if (exited) throw new Error('The test server exited before it became reachable.');
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        const health = await response.json() as Record<string, unknown>;
        assert.equal(health.ok, true, 'Health endpoint should identify a live server.');
        assert.equal(health.commit_sha, 'rare-test-build-sha', 'Health endpoint should expose the Vercel build commit for release attestation.');
        return;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The test server did not become reachable at ${baseUrl} within ${timeoutMs}ms.`);
}

async function main() {
  console.log('=====================================================');
  console.log('  RARE CORE INTELLIGENCE — AUTOMATED VERIFICATION SUITE');
  console.log('=====================================================\n');

  // The suites run in THIS process, and the self-development suite calls the
  // RUN_TEST tool from here. Mark the runner itself, not only the server child,
  // so that call cannot spawn `npm test` recursively.
  process.env.RARE_TEST_RUNNING = 'true';

  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`[runner] Starting test server on ${baseUrl}`);

  // Resolve tsx from this checkout and launch it with the current Node runtime.
  // Spawning `npx` is not portable on Windows: npm exposes npx.ps1 to PowerShell,
  // while child_process.spawn (without a shell) cannot execute that shim.
  const tsxCli = path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (!existsSync(tsxCli)) {
    throw new Error(`The local tsx runner is missing at ${tsxCli}. Install the locked dependencies first.`);
  }

  const child = spawn(process.execPath, [tsxCli, 'server.ts'], {
    env: {
      ...process.env,
      // Cap the server's V8 heap. The container gives this sandbox ~200 MB of
      // free RAM, and an uncapped heap meant V8 let the RSS grow until the
      // cgroup killed the process (exit 137) part-way through the suite, which
      // surfaced as a bare "fetch failed". A cap makes V8 collect instead of
      // being killed. It is a test-harness accommodation, not a product limit.
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--max-old-space-size=384'].filter(Boolean).join(' '),
      PORT: String(port),
      NODE_ENV: process.env.NODE_ENV || 'test',
      // Tests must run from a clean checkout with no database configured.
      RARE_ALLOW_LOCAL_STORAGE_FALLBACK: 'true',
      // The server pins allowed origins; register the ephemeral test origin
      // through the existing configuration rather than weakening the check.
      RARE_ALLOWED_ORIGINS: [process.env.RARE_ALLOWED_ORIGINS, baseUrl].filter(Boolean).join(','),
      // The suite exercises the API and the built SPA, never the dev bundler.
      // Starting Vite's optimizer inside the test process can exceed a small
      // container's memory budget and kill the server out from under the run,
      // which shows up as a spurious connection failure rather than a real bug.
      RARE_SKIP_DEV_BUNDLER: 'true',
      // Marks this process tree as already running the suite. The RUN_TEST tool
      // checks it so a self-development cycle cannot spawn `npm test` from
      // inside `npm test` and recurse until the process is killed.
      RARE_TEST_RUNNING: 'true',
      VERCEL_GIT_COMMIT_SHA: 'rare-test-build-sha',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const serverLog: string[] = [];
  child.stdout?.on('data', (chunk) => serverLog.push(String(chunk)));
  child.stderr?.on('data', (chunk) => serverLog.push(String(chunk)));
  // Record how the server died. Without this, a mid-suite crash surfaced only as
  // "fetch failed / ECONNREFUSED" with no cause, which is indistinguishable from
  // a flaky socket and hides a real defect.
  let serverExit: { code: number | null; signal: string | null } | null = null;
  child.once('exit', (code, signal) => {
    serverExit = { code, signal };
    serverLog.push(`\n[runner] SERVER EXITED code=${code} signal=${signal}\n`);
  });

  let exitCode = 0;
  try {
    await waitForServer(baseUrl, child);
    console.log('[runner] Server is reachable.\n');
    process.env.RARE_TEST_BASE_URL = baseUrl;

    await runApiConfigurationTests();
    console.log();
    await runStandaloneResearchTests();
    console.log();
    await runAuthenticationSecurityTests();
    console.log();
    await runPersistentWorkflowTests();
    console.log();
    await runOAuthValidationTests();
    console.log();
    await runModelProviderTests();
    console.log();
    await runRareIntelligenceBridgeTests();
    console.log();
    await runToolTests();
    console.log();
    await runMemoryTests();
    console.log();
    await runDevelopmentTests();
    console.log();
    await runEvaluationTests();
    console.log();
    await runToolchainRegistryTests();
    await runToolchainRouteTests();
    console.log();
    await runAssistantCommandTests();
    console.log();
    await runProjectBuildTests();
    console.log();
    await runMediaBinaryTests();
    console.log();
    await runUpdateStoreTests();
    console.log();
    const provisioning = await runToolchainProvisioningTests();
    if (provisioning.failed > 0) {
      throw new Error(`Toolchain provisioning: ${provisioning.failed} assertion(s) failed.`);
    }
    console.log();
    await runPublishedReleaseTests();
    console.log();
    await runApkEntryTests();
    console.log();
    await runBlankScreenGuardTests();
    console.log();
    await runRepoHygieneTests();
    console.log();
    await runBm25Tests();
    await runMcpTests();
    await runConnectorStatusTests();
    await runWebSearchProviderTests();
    await runOrchestrationAcceptanceTests();
    await runNavigationTests();
    await runSessionBootstrapTests();
    await runSelfBuildTests();
    runIntentRouterTests();
    console.log();
    const persona = await runPersonaModeTests();
    if (persona.failed > 0) {
      throw new Error(`Conversation modes: ${persona.failed} assertion(s) failed.`);
    }
    console.log();
    await runPersonaPropagationTests();
    console.log();
    const modelSelection = await runGeminiModelSelectionTests();
    if (modelSelection.failed > 0) {
      throw new Error(`Gemini model selection: ${modelSelection.failed} assertion(s) failed.`);
    }
    console.log();
    const authInterface = await runAuthInterfaceTests();
    if (authInterface.failed > 0) {
      throw new Error(`Authentication interface: ${authInterface.failed} assertion(s) failed.`);
    }
    console.log();
    await runKeepAliveTests();
    console.log();
    // The frontend availability suite asserts that a built SPA shell is served
    // when the API fails to boot. That requires build output to exist, which a
    // clean checkout does not have. Running it without one produces failures
    // that describe a missing build, not a code defect — so the precondition is
    // stated instead of being allowed to masquerade as a regression.
    const hasBuiltSpa = existsSync(path.join(process.cwd(), 'dist', 'index.html'))
      || existsSync(path.join(process.cwd(), 'public', 'index.html'));
    if (hasBuiltSpa) {
      await runServerlessFrontendAvailabilityTests();
    } else {
      console.log('[Test Group] Vercel serverless: frontend availability when API init fails');
      console.log('  SKIP — no built SPA (run `npm run build` first). Not a code defect.');
    }
    console.log();
    await runContentEngineTests();
    console.log();
    await runGatewayTests();
    console.log();
    {
      console.log('[Test Group] Model intelligence ecosystem (task routing, specialists, handover)');
      const mi = await runModelIntelligenceTests();
      console.log(`  ${mi.passed} passed, ${mi.failed} failed`);
      if (mi.failed > 0) {
        for (const f of mi.failures) console.log(`  FAIL: ${f}`);
        throw new Error(`Model intelligence: ${mi.failed} assertion(s) failed.`);
      }
    }
    console.log();
    await runChatPipelineTests();
    await runDeviceActionTests();
    console.log();
    await runOrchestratorTests();
    console.log();
    await runDiarizationTests();
    console.log();
    const documents = await runDocumentsIncrementTests();
    if (documents.failed > 0) {
      throw new Error(`Documents increment: ${documents.failed} assertion(s) failed.`);
    }
    console.log();
    const research = await runResearchIncrementTests();
    if (research.failed > 0) {
      throw new Error(`Research increment: ${research.failed} assertion(s) failed.`);
    }
    console.log();
    const schedulerCapability = await runSchedulerCapabilityTests();
    if (schedulerCapability.failed > 0) {
      throw new Error(`Scheduler capability: ${schedulerCapability.failed} assertion(s) failed.`);
    }
    console.log();
    const completionPhase = await runCompletionPhaseTests();
    if (completionPhase.failed > 0) {
      throw new Error(`Completion phase: ${completionPhase.failed} assertion(s) failed.`);
    }
    console.log();
    const naturalLanguage = await runNaturalLanguageTests();
    if (naturalLanguage.failed > 0) {
      throw new Error(`Natural language: ${naturalLanguage.failed} assertion(s) failed.`);
    }
    console.log();
    console.log('=====================================================');
    console.log('  ALL AUTOMATED VERIFICATION TESTS PASSED SUCCESSFULLY');
    console.log('=====================================================');
  } catch (err: any) {
    exitCode = 1;
    console.error('\n❌ Test suite failed with error:', err);
    if (serverLog.length > 0) {
      console.error('\n--- server output (last 40 lines) ---');
      console.error(serverLog.join('').split('\n').slice(-40).join('\n'));
    }
  } finally {
    child.kill('SIGTERM');
    // Give the server a moment to release the port, then force it.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (!child.killed) child.kill('SIGKILL');
  }

  process.exit(exitCode);
}

main();

// NOTE (memory): the full suite spawns a real server plus several tsx workers.
// On a 2 GB sandbox the kernel OOM-killer can SIGKILL the server mid-run
// (exit 137), which surfaces as a bare "fetch failed" and looks like a test
// failure. Run with a capped heap when memory is tight:
//   NODE_OPTIONS="--max-old-space-size=320" npm test
