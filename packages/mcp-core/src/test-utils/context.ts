import type { ServerContext } from "../types";
import { ACCESS, type Access } from "../access";

/**
 * Create a test context with default values for testing tools
 */
export function createTestContext(
  overrides: Partial<ServerContext> = {},
): ServerContext {
  // Default to all access for testing
  const allAccess = Object.keys(ACCESS) as Access[];
  return {
    accessToken: "test-access-token",
    constraints: {},
    grantedAccess: new Set<Access>(allAccess),
    ...overrides,
  };
}

/**
 * Create a test context with specific constraints
 */
export function createTestContextWithConstraints(
  constraints: ServerContext["constraints"],
  overrides: Partial<ServerContext> = {},
): ServerContext {
  return createTestContext({
    constraints,
    ...overrides,
  });
}
