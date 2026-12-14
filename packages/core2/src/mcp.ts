import type { McpRuntime } from "./server/mcp-hook.ts"
import type { IdentityPlugin } from "./server/runtime-config.ts"
import { INSTALL_MCP } from "./server/runtime-config.ts"

const MCP_RUNTIME: McpRuntime = {
  tool(name, config, handler) {
    const path = `/_nifra/tool/${name}`
    return {
      path,
      schema:
        config.output !== undefined
          ? { body: config.input, response: config.output }
          : { body: config.input },
      run: (context) => handler(context.body, context),
      descriptor: {
        name,
        description: config.description,
        ...(config.annotations !== undefined ? { annotations: config.annotations } : undefined),
      },
    }
  },
  resource(uri, config, read) {
    return {
      uri,
      name: config.name,
      ...(config.description !== undefined ? { description: config.description } : undefined),
      ...(config.mimeType !== undefined ? { mimeType: config.mimeType } : undefined),
      read,
    }
  },
  prompt(name, config, handler) {
    return {
      name,
      description: config.description,
      ...(config.arguments !== undefined ? { arguments: config.arguments } : undefined),
      handler,
    }
  },
}

/** The install seam a server exposes so the `mcp()` plugin can hand it the runtime. */
interface McpInstallable {
  [INSTALL_MCP](runtime: McpRuntime): void
}

/**
 * Enable MCP declarations on a server: `.use(mcp())` turns on `.tool()`, `.resource()`, and
 * `.prompt()`. Applying it twice is a no-op (named plugin dedupe).
 */
export function mcp(): IdentityPlugin {
  const apply = <S extends object>(app: S): S => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The plugin receives a Server with this internal Symbol.for installer.
    ;(app as S & McpInstallable)[INSTALL_MCP](MCP_RUNTIME)
    return app
  }
  return Object.assign(apply, { pluginName: "nifra:mcp" })
}
