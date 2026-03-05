export interface ClaudeAgentClient {
  identifyRepository(
    prefix: string,
    filePaths: string[],
    sampleContent: string,
  ): Promise<{ owner: string; repo: string } | null>;
}

/**
 * Create a Claude agent client for identifying unknown dependency repositories.
 * Uses the @anthropic-ai/claude-code SDK routed through the LLM gateway.
 *
 * Requires LLM_GATEWAY_API_KEY and LLM_GATEWAY_URL to be set in the environment
 * (see .env.example).
 */
export async function createClaudeAgent(): Promise<ClaudeAgentClient> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod = (await import('@anthropic-ai/claude-code' as any)) as {
    query: (args: {
      prompt: string;
      options?: {
        systemPrompt?: string;
        allowedTools?: string[];
        permissionMode?: string;
        maxTurns?: number;
        env?: Record<string, string | undefined>;
      };
    }) => AsyncIterable<{ result?: string }>;
  };
  const { query } = mod;

  const gatewayUrl = process.env.LLM_GATEWAY_URL;
  const gatewayKey = process.env.LLM_GATEWAY_API_KEY;

  if (!gatewayKey) {
    throw new Error(
      'LLM_GATEWAY_API_KEY is required for --use-claude. See .env.example.',
    );
  }

  // Build env for the Claude subprocess, routing through the LLM gateway
  const agentEnv: Record<string, string | undefined> = {
    ...process.env,
    ANTHROPIC_API_KEY: gatewayKey,
    ...(gatewayUrl ? { ANTHROPIC_BASE_URL: gatewayUrl } : {}),
  };

  return {
    async identifyRepository(
      prefix: string,
      filePaths: string[],
      sampleContent: string,
    ): Promise<{ owner: string; repo: string } | null> {
      const systemPrompt = [
        `You are a Solidity dependency identification assistant.`,
        `Given a dependency prefix, file listing, and sample source code,`,
        `identify the GitHub repository (owner/repo) the code comes from.`,
        `You have access to WebSearch to look up repositories.`,
        `Respond with ONLY the owner/repo string (e.g., "OpenZeppelin/openzeppelin-contracts") or "unknown".`,
      ].join(' ');

      const prompt = [
        `Identify the GitHub repository for this Solidity dependency.`,
        ``,
        `Dependency prefix/name: ${prefix}`,
        `File paths in this dependency:`,
        ...filePaths.slice(0, 20).map((p) => `  - ${p}`),
        filePaths.length > 20 ? `  ... and ${filePaths.length - 20} more files` : '',
        ``,
        `Sample file content (first file):`,
        '```solidity',
        sampleContent.slice(0, 3000),
        '```',
      ].join('\n');

      try {
        let resultText = '';

        for await (const message of query({
          prompt,
          options: {
            systemPrompt,
            allowedTools: ['WebSearch'],
            permissionMode: 'dontAsk',
            maxTurns: 3,
            env: agentEnv,
          },
        })) {
          if (message.result) {
            resultText = message.result;
          }
        }

        resultText = resultText.trim();

        // Parse owner/repo from response
        const match = resultText.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/m);
        if (match) {
          return { owner: match[1], repo: match[2] };
        }

        return null;
      } catch {
        return null;
      }
    },
  };
}
