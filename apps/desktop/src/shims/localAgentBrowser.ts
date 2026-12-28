/**
 * Browser / renderer safe entry for @nexora/local-agent.
 * Avoids pulling Node-only server.ts (node:http / node:crypto) into the Vite bundle.
 */
export { LocalAgentClient } from "../../../../packages/local-agent/src/client.js";
export {
  LocalAgentError,
  type LocalAgentHealthResponse,
  type LocalAgentDevice,
  type LocalAgentDevicesResponse,
  type LocalAgentBuildRequest,
  type LocalAgentBuildResponse,
  type LocalAgentFlashRequest,
  type LocalAgentFlashResponse,
  type LocalAgentDebugSyncRequest,
  type LocalAgentDebugSyncResponse,
  type LocalAgentEvent,
  type LocalAgentEventSubscription,
  type LocalAgentClientOptions,
  type LocalAgentErrorPayload,
} from "../../../../packages/local-agent/src/types.js";
